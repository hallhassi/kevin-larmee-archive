import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  collectRawFiles,
  ingestRawFiles,
  runLocalDuplicateScan,
  type IngestProgress,
} from '../lib/ingestPipeline';
import { blobToBase64, resolveThumbnailBlob } from '../lib/workerClient';
import { getOriginalR2Url, getThumbUrl } from '../lib/r2Urls';
import {
  CLOUDFLARE_MAX_PIXEL_AREA,
  probeRemoteImageDimensions,
} from '../lib/imageDimensions';
import {
  createDrawingDocsBatch,
  createTagDoc,
  makeId,
  sanitizeDocId,
  updateArchiveMetaDoc,
  updateDrawingDimensionsBatch,
  updateDrawingTags,
} from '../lib/archiveService';
import { formatBytes } from '../lib/formatters';
import type {
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  Drawing,
  ProposedSequence,
} from '../types/archive';

interface IngestDrawerProps {
  open: boolean;
  uid: string;
  drawings: Drawing[];
  collections: ArchiveCollection[];
  tags: ArchiveTag[];
  meta: ArchiveMeta;
  onClose: () => void;
  onDataUpdated: () => Promise<void>;
  onAcceptSequence: (name: string, drawingIds: string[]) => Promise<void>;
}

export function IngestDrawer({
  open,
  uid,
  drawings,
  tags,
  meta,
  onClose,
  onDataUpdated,
  onAcceptSequence,
}: IngestDrawerProps) {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const manifestInputRef = useRef<HTMLInputElement | null>(null);

  const [uploadToR2, setUploadToR2] = useState(Boolean(meta.workerUploadUrl));
  const [ingestProgress, setIngestProgress] = useState<IngestProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const [aiStatus, setAiStatus] = useState<string>('');
  const [proposedSequences, setProposedSequences] = useState<ProposedSequence[]>([]);
  const [acceptedSeqNames, setAcceptedSeqNames] = useState<Set<string>>(new Set());

  if (!open) return null;

  const activeDrawings = drawings.filter((d) => !d.trashed);
  const oversizeTagId =
    tags.find((t) => !t.trashed && t.name.toLowerCase() === 'oversize')?.id ?? null;
  const visibleActiveDrawings = activeDrawings.filter(
    (d) =>
      !(oversizeTagId !== null && d.tagIds.includes(oversizeTagId)) &&
      !(d.width > 0 && d.height > 0 && d.width * d.height > CLOUDFLARE_MAX_PIXEL_AREA),
  );
  const untaggedCount = visibleActiveDrawings.filter((d) => !d.aiAnalyzed).length;

  const handleFileSelection = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('Reading files / extracting archive…');
    try {
      const rawFiles = await collectRawFiles(fileList);
      if (rawFiles.length === 0) {
        setErrorMessage('No supported image files found in selection.');
        return;
      }

      const result = await ingestRawFiles({
        uid,
        rawFiles,
        existingDrawings: drawings,
        existingTags: tags,
        meta,
        uploadToR2: uploadToR2 && Boolean(meta.workerUploadUrl),
        onProgress: (p) => setIngestProgress(p),
      });

      const nextTotalImages = activeDrawings.length + result.addedDrawings.length;
      const nextTotalBytes =
        drawings.reduce((s, d) => s + d.sizeBytes, 0) +
        result.addedDrawings.reduce((s, d) => s + d.sizeBytes, 0);
      await updateArchiveMetaDoc({
        totalImages: nextTotalImages,
        totalBytes: nextTotalBytes,
      });

      await onDataUpdated();

      const msgParts = [
        `Imported ${result.addedDrawings.length} drawing(s).`,
        result.updatedExistingDuplicateIds.length > 0 || result.createdDuplicateTag
          ? 'Duplicates automatically tagged "duplicate".'
          : '',
        result.uploadErrors.length > 0
          ? `R2 upload issues: ${result.uploadErrors.slice(0, 3).join('; ')}`
          : '',
      ].filter(Boolean);
      setStatusMessage(msgParts.join(' '));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleManifestImport = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('Importing CLI manifest into Firestore…');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      if (items.length === 0) {
        setErrorMessage('Manifest contains no items.');
        return;
      }

      const existingIds = new Set(drawings.map((d) => d.id));
      const docsToCreate: Array<Omit<Drawing, 'createdAtMs' | 'updatedAtMs'>> = [];
      let addedBytes = 0;

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const sha = String(it.sha256Prefix || makeId('cli')).slice(0, 20);
        let docId = sanitizeDocId(`drw_${sha}`);
        if (existingIds.has(docId)) {
          let suffix = 2;
          while (existingIds.has(sanitizeDocId(`drw_${sha}_${suffix}`))) suffix++;
          docId = sanitizeDocId(`drw_${sha}_${suffix}`);
        }
        existingIds.add(docId);

        const sizeBytes = Number(it.sizeBytes || 0);
        docsToCreate.push({
          id: docId,
          ownerId: uid,
          r2Key: String(it.r2Key || ''),
          originalPath: String(it.originalPath || it.originalFilename || ''),
          originalFilename: String(it.originalFilename || ''),
          directoryPath: String(it.directoryPath || ''),
          sizeBytes,
          width: Number(it.width || 0),
          height: Number(it.height || 0),
          mimeType: String(it.mimeType || 'image/jpeg'),
          dHash: String(it.dHash || ''),
          tagIds: [],
          trashed: false,
          trashedAt: 0,
          aiAnalyzed: false,
        });
        addedBytes += sizeBytes;
      }

      setStatusMessage(`Writing ${docsToCreate.length} records in batches…`);
      await createDrawingDocsBatch(docsToCreate, (written, total) => {
        setStatusMessage(`Imported ${written}/${total} manifest records…`);
      });
      const added = docsToCreate.length;

      await updateArchiveMetaDoc({
        totalImages: activeDrawings.length + added,
        totalBytes: drawings.reduce((s, d) => s + d.sizeBytes, 0) + addedBytes,
      });
      await onDataUpdated();
      setStatusMessage(
        `Imported ${added} drawings (${formatBytes(addedBytes)}) from R2 CLI manifest.`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicateScan = async () => {
    setBusy(true);
    setErrorMessage('');
    setAiStatus('Scanning perceptual hashes for duplicates…');
    try {
      const res = await runLocalDuplicateScan(uid, drawings, tags);
      await onDataUpdated();
      setAiStatus(
        res.taggedDrawingIds.length > 0
          ? `Tagged ${res.taggedDrawingIds.length} duplicate drawing(s) with "duplicate".`
          : 'No new duplicates detected (Hamming distance ≤ 6).',
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGeminiAutoTag = async (onlyUntagged: boolean) => {
    const targets = onlyUntagged
      ? visibleActiveDrawings.filter((d) => !d.aiAnalyzed)
      : visibleActiveDrawings;
    if (targets.length === 0) {
      setAiStatus('All active drawings have already been analyzed.');
      return;
    }

    setBusy(true);
    setErrorMessage('');
    setAiStatus(`Preparing ${targets.length} drawing(s) for Gemini vision tagging…`);

    try {
      const tagMapByName = new Map(
        tags.filter((t) => !t.trashed).map((t) => [t.name.toLowerCase(), t]),
      );

      let completed = 0;
      const BATCH_SIZE = 8;

      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        const chunk = targets.slice(i, i + BATCH_SIZE);
        setAiStatus(`Tagging ${i + 1}–${Math.min(targets.length, i + BATCH_SIZE)} of ${targets.length}…`);

        const payloadItems = [];
        for (const d of chunk) {
          let thumbBlob: Blob | null = null;
          try {
            thumbBlob = await resolveThumbnailBlob(d.id, getThumbUrl(d, meta));
          } catch {
            thumbBlob = null;
          }
          const base64 = thumbBlob ? await blobToBase64(thumbBlob) : '';
          payloadItems.push({
            id: d.id,
            originalPath: d.originalPath,
            mimeType: thumbBlob?.type || 'image/jpeg',
            base64,
          });
        }

        let res: Response;
        try {
          res = await fetch('/api/ai/tag-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              items: payloadItems,
              existingTags: Array.from(tagMapByName.keys()),
            }),
          });
        } catch {
          throw new Error(
            'Could not reach /api/ai/tag-batch. Gemini AI tagging requires the active server on the AI Studio preview URL (static GitHub Pages has no backend).',
          );
        }

        if (!res.ok) {
          if (res.status === 404 || res.status === 405) {
            throw new Error(
              'Gemini AI tagging requires the active server on the AI Studio preview URL (static GitHub Pages cannot run /api/ai routes).',
            );
          }
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody?.error || `Auto-tag API returned ${res.status}`);
        }

        const data = await res.json();
        const results: Array<{ id: string; tags: string[] }> = Array.isArray(data?.results)
          ? data.results
          : [];

        for (const entry of results) {
          const drawing = chunk.find((d) => d.id === entry.id);
          if (!drawing) continue;
          const nextTagIds = new Set(drawing.tagIds);

          for (const rawName of entry.tags || []) {
            const cleanName = String(rawName).trim().toLowerCase().slice(0, 80);
            if (!cleanName) continue;
            let tagObj = tagMapByName.get(cleanName);
            if (!tagObj) {
              const now = Date.now();
              const newTag: ArchiveTag = {
                id: makeId('tag'),
                ownerId: uid,
                name: cleanName,
                trashed: false,
                trashedAt: 0,
                lastViewedAt: now,
                createdAtMs: now,
                updatedAtMs: now,
              };
              await createTagDoc(newTag);
              tagMapByName.set(cleanName, newTag);
              tagObj = newTag;
            }
            nextTagIds.add(tagObj.id);
          }

          await updateDrawingTags(drawing.id, Array.from(nextTagIds), true);
          completed++;
        }
      }

      await onDataUpdated();
      setAiStatus(`Finished Gemini vision tagging on ${completed} drawing(s).`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Gemini tagging unavailable (requires active server backend).',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleProposeSequences = async () => {
    if (visibleActiveDrawings.length < 2) {
      setErrorMessage('Import at least 2 drawings before generating sequences.');
      return;
    }

    setBusy(true);
    setErrorMessage('');
    setAiStatus('Analyzing drawings to propose ordered sequences…');

    try {
      const tagNameById = new Map(tags.map((t) => [t.id, t.name]));
      const sample = visibleActiveDrawings.slice(0, 48);
      const payload = [];

      for (let idx = 0; idx < sample.length; idx++) {
        const d = sample[idx];
        setAiStatus(`Preparing 300w thumbnails (${idx + 1}/${sample.length})…`);
        let thumbBlob: Blob | null = null;
        try {
          thumbBlob = await resolveThumbnailBlob(d.id, getThumbUrl(d, meta));
        } catch {
          thumbBlob = null;
        }
        const base64 = thumbBlob ? await blobToBase64(thumbBlob) : '';
        payload.push({
          id: d.id,
          originalPath: d.originalPath,
          tagNames: d.tagIds.map((id) => tagNameById.get(id)).filter(Boolean),
          mimeType: thumbBlob?.type || 'image/jpeg',
          base64,
        });
      }

      setAiStatus('Sending 300w thumbnails to Gemini to propose sequences…');

      let res: Response;
      try {
        res = await fetch('/api/ai/sequences', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drawings: payload }),
        });
      } catch {
        throw new Error(
          'Could not reach /api/ai/sequences. Propose Sequences requires the active server on the AI Studio preview URL (static GitHub Pages has no backend).',
        );
      }

      if (!res.ok) {
        if (res.status === 404 || res.status === 405) {
          throw new Error(
            'Propose Sequences requires the active server on the AI Studio preview URL (static GitHub Pages cannot run /api/ai routes).',
          );
        }
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || `Sequence API returned ${res.status}`);
      }

      const data = await res.json();
      const validIds = new Set(activeDrawings.map((d) => d.id));
      const seqs: ProposedSequence[] = (Array.isArray(data?.sequences) ? data.sequences : [])
        .map((s: ProposedSequence) => ({
          name: String(s.name || 'untitled sequence').trim(),
          rationale: String(s.rationale || ''),
          drawingIds: (Array.isArray(s.drawingIds) ? s.drawingIds : []).filter((id) =>
            validIds.has(id),
          ),
        }))
        .filter((s: ProposedSequence) => s.drawingIds.length > 0);

      setProposedSequences(seqs);
      setAcceptedSeqNames(new Set());
      setAiStatus(`Proposed ${seqs.length} candidate sequence(s).`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // Scan all active drawings via 64 KB header Range requests (0 Cloudflare transforms)
  // to backfill missing pixel dimensions and tag anything >100 MP as 'oversize'
  const handleTagOversize = async () => {
    if (activeDrawings.length === 0) return;
    setBusy(true);
    setErrorMessage('');
    setAiStatus(`Scanning ${activeDrawings.length} drawing headers for >100 MP images…`);

    try {
      const oversizeDrawings: Drawing[] = [];
      const dimUpdates: Array<{ id: string; width: number; height: number }> = [];
      let scanned = 0;
      const CONCURRENCY = 10;

      for (let i = 0; i < activeDrawings.length; i += CONCURRENCY) {
        const batch = activeDrawings.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (d) => {
            let w = d.width;
            let h = d.height;
            if (!w || !h) {
              const origUrl = getOriginalR2Url(d, meta);
              if (origUrl) {
                const dims = await probeRemoteImageDimensions(origUrl);
                if (dims) {
                  w = dims.width;
                  h = dims.height;
                  dimUpdates.push({ id: d.id, width: w, height: h });
                }
              }
            }
            if (w > 0 && h > 0 && w * h > CLOUDFLARE_MAX_PIXEL_AREA) {
              oversizeDrawings.push(d);
            }
          }),
        );
        scanned += batch.length;
        setAiStatus(
          `Scanned ${scanned}/${activeDrawings.length} headers (${oversizeDrawings.length} oversize >100 MP found)…`,
        );
      }

      if (dimUpdates.length > 0) {
        setAiStatus(`Saving dimensions for ${dimUpdates.length} drawing(s)…`);
        await updateDrawingDimensionsBatch(dimUpdates);
      }

      let taggedCount = 0;
      if (oversizeDrawings.length > 0) {
        let oversizeTag = tags.find(
          (t) => !t.trashed && t.name.toLowerCase() === 'oversize',
        );
        if (!oversizeTag) {
          const now = Date.now();
          oversizeTag = {
            id: makeId('tag'),
            ownerId: uid,
            name: 'oversize',
            trashed: false,
            trashedAt: 0,
            lastViewedAt: now,
            createdAtMs: now,
            updatedAtMs: now,
          };
          await createTagDoc(oversizeTag);
        }

        for (const d of oversizeDrawings) {
          if (!d.tagIds.includes(oversizeTag.id)) {
            await updateDrawingTags(d.id, [...d.tagIds, oversizeTag.id]);
            taggedCount++;
          }
        }
      }

      await onDataUpdated();
      setAiStatus(
        oversizeDrawings.length > 0
          ? `Found ${oversizeDrawings.length} oversize drawing(s) (>100 MP); tagged ${taggedCount} new with "oversize".`
          : `Scanned ${activeDrawings.length} drawings — none exceed Cloudflare's 100 MP limit.`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)] border-l border-[var(--border)] p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-bold">Import, Deduplicate &amp; Auto-Organize</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="p-1 hover:bg-[var(--surface)] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Section 1: Ingest local folder, zip, files, or R2 CLI manifest */}
        <section className="space-y-3">
          <div className="text-xs font-bold text-[var(--muted)]">Add drawings</div>
          <p className="text-xs text-[var(--muted)] leading-relaxed">
            Import a nested folder, `.zip` archive, individual drawings, or an `archive-manifest.json`
            from the 9 GB bulk CLI script. Original nested paths and special characters (like `?`)
            are preserved in Firestore and R2 custom metadata, and thumbnails are built off the main
            thread in a Web Worker into persistent IndexedDB.
          </p>

          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={uploadToR2}
              disabled={!meta.workerUploadUrl}
              onChange={(e) => setUploadToR2(e.target.checked)}
            />
            <span>
              Also upload to Cloudflare R2 Worker{' '}
              {!meta.workerUploadUrl && (
                <span className="text-[var(--muted)]">(configure in Cloudflare R2 panel first)</span>
              )}
            </span>
          </label>

          <div className="flex flex-wrap gap-2">
            <input
              ref={folderInputRef}
              type="file"
              multiple
              webkitdirectory=""
              className="hidden"
              onChange={(e) => {
                void handleFileSelection(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={filesInputRef}
              type="file"
              multiple
              accept="image/*,.zip"
              className="hidden"
              onChange={(e) => {
                void handleFileSelection(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={manifestInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleManifestImport(e.target.files);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              disabled={busy}
              onClick={() => folderInputRef.current?.click()}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Import Folder
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => filesInputRef.current?.click()}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Import Images / .ZIP
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => manifestInputRef.current?.click()}
              className="px-3 py-2 text-xs border border-[var(--border)] hover:border-[var(--fg)] disabled:opacity-40 cursor-pointer"
            >
              Import CLI Manifest (.json)
            </button>
          </div>

          {ingestProgress && ingestProgress.phase !== 'done' && (
            <div className="text-xs font-mono bg-[var(--surface)] p-3 space-y-1">
              <div>
                {ingestProgress.phase}: {ingestProgress.processed}/{ingestProgress.total} (
                {ingestProgress.duplicatesFound} duplicates)
              </div>
              <div className="text-[var(--muted)] truncate">{ingestProgress.currentName}</div>
            </div>
          )}

          {statusMessage && (
            <div className="text-xs font-mono bg-[var(--surface)] p-3">{statusMessage}</div>
          )}
        </section>

        {/* Section 2: Perceptual duplicates + Gemini Vision Auto-Tagging & Sequence Discovery */}
        <section className="space-y-3 pt-4 border-t border-[var(--border)]">
          <div className="text-xs font-bold text-[var(--muted)]">
            Automated tagging, duplicates &amp; sequences
          </div>
          <p className="text-xs text-[var(--muted)] leading-relaxed">
            Perceptual hashing runs 100% locally in-browser at $0. Gemini vision analyzes compact
            thumbnails server-side to apply archival tags and propose ordered sequences.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || activeDrawings.length === 0}
              onClick={handleDuplicateScan}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Scan Duplicates (Local)
            </button>
            <button
              type="button"
              disabled={busy || activeDrawings.length === 0}
              onClick={() => void handleTagOversize()}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Tag Oversize (&gt;100 MP)
            </button>
            <button
              type="button"
              disabled={busy || untaggedCount === 0}
              onClick={() => void handleGeminiAutoTag(true)}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Auto-Tag New ({untaggedCount})
            </button>
            <button
              type="button"
              disabled={busy || activeDrawings.length === 0}
              onClick={() => void handleGeminiAutoTag(false)}
              className="px-3 py-2 text-xs border border-[var(--border)] hover:border-[var(--fg)] disabled:opacity-40 cursor-pointer"
            >
              Re-Tag All ({activeDrawings.length})
            </button>
            <button
              type="button"
              disabled={busy || activeDrawings.length < 2}
              onClick={handleProposeSequences}
              className="px-3 py-2 text-xs border border-[var(--fg)] hover:bg-[var(--surface)] disabled:opacity-40 cursor-pointer"
            >
              Propose Sequences
            </button>
          </div>

          {aiStatus && <div className="text-xs font-mono bg-[var(--surface)] p-3">{aiStatus}</div>}

          {proposedSequences.length > 0 && (
            <div className="space-y-2 pt-2">
              <div className="text-xs font-bold">Proposed sequences</div>
              {proposedSequences.map((seq) => {
                const accepted = acceptedSeqNames.has(seq.name);
                return (
                  <div
                    key={seq.name}
                    className="border border-[var(--border)] p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        {seq.name}{' '}
                        <span className="font-mono text-[var(--muted)]">
                          ({seq.drawingIds.length})
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={accepted}
                        onClick={async () => {
                          await onAcceptSequence(seq.name, seq.drawingIds);
                          setAcceptedSeqNames((prev) => new Set(prev).add(seq.name));
                        }}
                        className="underline cursor-pointer disabled:opacity-40 disabled:no-underline"
                      >
                        {accepted ? 'added' : 'save collection'}
                      </button>
                    </div>
                    {seq.rationale && <p className="text-[var(--muted)]">{seq.rationale}</p>}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {errorMessage && (
          <div className="text-xs font-mono border border-[var(--fg)] p-3 break-words">
            Error: {errorMessage}
          </div>
        )}
      </div>
    </div>
  );
}
