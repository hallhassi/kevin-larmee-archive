import { unzipSync } from 'fflate';
import {
  putLocalOriginalBlob,
  putPreview500Blob,
  putThumbnailBlob,
} from './idbCache';
import { buildSafeR2Key, uploadBlobToR2Worker } from './r2Urls';
import { runImageWorker } from './workerClient';
import { createDrawingDoc, createTagDoc, makeId, sanitizeDocId, updateDrawingTags } from './archiveService';
import { hammingDistanceHex, splitArchivePath } from './formatters';
import type { ArchiveMeta, ArchiveTag, Drawing } from '../types/archive';

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;

export interface IngestProgress {
  phase: 'extracting' | 'processing' | 'uploading' | 'done';
  processed: number;
  total: number;
  currentName: string;
  duplicatesFound: number;
  skipped: number;
}

export interface RawIngestFile {
  originalPath: string;
  blob: Blob;
  sizeBytes: number;
  mimeType: string;
}

function guessMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

export async function collectRawFiles(fileList: FileList | File[]): Promise<RawIngestFile[]> {
  const files = Array.from(fileList);
  const collected: RawIngestFile[] = [];

  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.zip')) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const entries = unzipSync(buf, {
        filter(entry) {
          const clean = entry.name;
          if (clean.endsWith('/')) return false;
          if (clean.includes('__MACOSX/') || clean.split('/').pop()?.startsWith('._')) return false;
          return IMAGE_EXT_RE.test(clean);
        },
      });
      for (const [entryPath, data] of Object.entries(entries)) {
        const mimeType = guessMime(entryPath);
        const blob = new Blob([data], { type: mimeType });
        collected.push({
          originalPath: entryPath,
          blob,
          sizeBytes: data.byteLength,
          mimeType,
        });
      }
    } else if (IMAGE_EXT_RE.test(file.name) || file.type.startsWith('image/')) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      const originalPath = rel && rel.length > 0 ? rel : file.name;
      collected.push({
        originalPath,
        blob: file,
        sizeBytes: file.size,
        mimeType: file.type || guessMime(file.name),
      });
    }
  }

  // Sort deterministically by originalPath to preserve directory order
  collected.sort((a, b) => a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }));
  return collected;
}

export async function ensureDuplicateTag(
  uid: string,
  existingTags: ArchiveTag[],
): Promise<{ tag: ArchiveTag; created: boolean }> {
  const found = existingTags.find((t) => !t.trashed && t.name.toLowerCase() === 'duplicate');
  if (found) return { tag: found, created: false };

  const now = Date.now();
  const id = makeId('tag');
  const newTag: ArchiveTag = {
    id,
    ownerId: uid,
    name: 'duplicate',
    trashed: false,
    trashedAt: 0,
    lastViewedAt: now,
    createdAtMs: now,
    updatedAtMs: now,
  };
  await createTagDoc(newTag);
  return { tag: newTag, created: true };
}

export async function runLocalDuplicateScan(
  uid: string,
  drawings: Drawing[],
  tags: ArchiveTag[],
): Promise<{
  duplicateTag: ArchiveTag;
  createdTag: boolean;
  taggedDrawingIds: string[];
}> {
  const active = drawings.filter((d) => !d.trashed && d.dHash.length > 0);
  const duplicateIds = new Set<string>();

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const dist = hammingDistanceHex(active[i].dHash, active[j].dHash);
      if (dist <= 6) {
        duplicateIds.add(active[i].id);
        duplicateIds.add(active[j].id);
      }
    }
  }

  const { tag: duplicateTag, created: createdTag } = await ensureDuplicateTag(uid, tags);
  const newlyTagged: string[] = [];

  for (const id of duplicateIds) {
    const drawing = active.find((d) => d.id === id);
    if (!drawing) continue;
    if (!drawing.tagIds.includes(duplicateTag.id)) {
      const updatedTags = [...drawing.tagIds, duplicateTag.id];
      await updateDrawingTags(drawing.id, updatedTags);
      newlyTagged.push(drawing.id);
    }
  }

  return { duplicateTag, createdTag, taggedDrawingIds: newlyTagged };
}

export async function ingestRawFiles(params: {
  uid: string;
  rawFiles: RawIngestFile[];
  existingDrawings: Drawing[];
  existingTags: ArchiveTag[];
  meta: ArchiveMeta;
  uploadToR2: boolean;
  onProgress: (p: IngestProgress) => void;
}): Promise<{
  addedDrawings: Drawing[];
  createdDuplicateTag: ArchiveTag | null;
  updatedExistingDuplicateIds: string[];
  uploadErrors: string[];
}> {
  const { uid, rawFiles, existingDrawings, existingTags, meta, uploadToR2, onProgress } = params;

  const addedDrawings: Drawing[] = [];
  const uploadErrors: string[] = [];
  const updatedExistingDuplicateIds: string[] = [];
  let createdDuplicateTag: ArchiveTag | null = null;
  let duplicateTagId: string | null =
    existingTags.find((t) => !t.trashed && t.name.toLowerCase() === 'duplicate')?.id ?? null;

  const knownHashes: Array<{ id: string; dHash: string; tagIds: string[] }> = existingDrawings
    .filter((d) => !d.trashed)
    .map((d) => ({ id: d.id, dHash: d.dHash, tagIds: d.tagIds }));
  const existingIdSet = new Set(existingDrawings.map((d) => d.id));

  let duplicatesFound = 0;
  let skipped = 0;

  for (let i = 0; i < rawFiles.length; i++) {
    const item = rawFiles[i];
    const { directoryPath, originalFilename } = splitArchivePath(item.originalPath);

    onProgress({
      phase: 'processing',
      processed: i,
      total: rawFiles.length,
      currentName: item.originalPath,
      duplicatesFound,
      skipped,
    });

    try {
      const processed = await runImageWorker(item.blob, 'ingest', 150, 1280);
      const shaPrefix = processed.sha256Prefix || makeId('img').slice(0, 20);
      const dHash = processed.dHash || '';
      const width = processed.width || 0;
      const height = processed.height || 0;

      // Exact same content hash already in archive -> still preserve distinct path entry as duplicate!
      let docId = sanitizeDocId(`drw_${shaPrefix}`);
      let isExactDup = false;
      if (existingIdSet.has(docId)) {
        isExactDup = true;
        let suffix = 2;
        while (existingIdSet.has(sanitizeDocId(`drw_${shaPrefix}_${suffix}`))) {
          suffix++;
        }
        docId = sanitizeDocId(`drw_${shaPrefix}_${suffix}`);
      }
      existingIdSet.add(docId);

      // Check perceptual near-duplicates against existing + newly added
      let isNearDup = isExactDup;
      const matchedExistingIds: string[] = [];
      if (dHash) {
        for (const known of knownHashes) {
          if (known.dHash && hammingDistanceHex(known.dHash, dHash) <= 6) {
            isNearDup = true;
            matchedExistingIds.push(known.id);
          }
        }
      }

      const tagIds: string[] = [];
      if (isNearDup) {
        duplicatesFound++;
        if (!duplicateTagId) {
          const ensured = await ensureDuplicateTag(uid, existingTags);
          duplicateTagId = ensured.tag.id;
          if (ensured.created) createdDuplicateTag = ensured.tag;
        }
        tagIds.push(duplicateTagId);

        // Also tag previously existing counterpart(s) with 'duplicate'
        for (const matchId of matchedExistingIds) {
          const known = knownHashes.find((k) => k.id === matchId);
          if (known && !known.tagIds.includes(duplicateTagId)) {
            known.tagIds = [...known.tagIds, duplicateTagId];
            await updateDrawingTags(matchId, known.tagIds);
            updatedExistingDuplicateIds.push(matchId);
          }
        }
      }

      const r2Key = buildSafeR2Key(shaPrefix, originalFilename);

      // Cache 150px thumb, 1280px preview, and local original in IndexedDB
      if (processed.thumbBlob) {
        await putThumbnailBlob({
          id: docId,
          blob: processed.thumbBlob,
          width,
          height,
          dHash,
          cachedAt: Date.now(),
        });
      }
      if (processed.preview500Blob) {
        await putPreview500Blob({
          id: docId,
          blob: processed.preview500Blob,
          width,
          height,
          targetWidth: 1280,
          dHash,
          cachedAt: Date.now(),
        });
      }
      await putLocalOriginalBlob({
        id: docId,
        blob: item.blob,
        width,
        height,
        dHash,
        cachedAt: Date.now(),
      });

      if (uploadToR2 && meta.workerUploadUrl) {
        onProgress({
          phase: 'uploading',
          processed: i,
          total: rawFiles.length,
          currentName: item.originalPath,
          duplicatesFound,
          skipped,
        });
        try {
          await uploadBlobToR2Worker(
            meta.workerUploadUrl,
            r2Key,
            item.blob,
            item.originalPath,
            originalFilename,
          );
        } catch (upErr) {
          uploadErrors.push(
            `${originalFilename}: ${upErr instanceof Error ? upErr.message : String(upErr)}`,
          );
        }
      }

      const now = Date.now();
      const newDrawing: Drawing = {
        id: docId,
        ownerId: uid,
        r2Key,
        originalPath: item.originalPath,
        originalFilename,
        directoryPath,
        sizeBytes: item.sizeBytes,
        width,
        height,
        mimeType: item.mimeType,
        dHash,
        tagIds,
        trashed: false,
        trashedAt: 0,
        aiAnalyzed: false,
        createdAtMs: now,
        updatedAtMs: now,
      };

      await createDrawingDoc(newDrawing);
      addedDrawings.push(newDrawing);
      knownHashes.push({ id: docId, dHash, tagIds });
    } catch {
      skipped++;
    }
  }

  onProgress({
    phase: 'done',
    processed: rawFiles.length,
    total: rawFiles.length,
    currentName: '',
    duplicatesFound,
    skipped,
  });

  return {
    addedDrawings,
    createdDuplicateTag,
    updatedExistingDuplicateIds,
    uploadErrors,
  };
}
