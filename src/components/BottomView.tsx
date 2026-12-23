import { useEffect, useRef, useState } from 'react';
import { getLocalOriginalBlob } from '../lib/idbCache';
import { getOriginalR2Url, getPreview500Url } from '../lib/r2Urls';
import {
  cacheMemoryPreview500Blob,
  getMemoryPreview500Url,
  resolvePreview500Blob,
} from '../lib/workerClient';
import { formatBytes, formatDateShort } from '../lib/formatters';
import type { ArchiveMeta, ArchiveTag, Drawing } from '../types/archive';

interface BottomViewProps {
  drawing: Drawing | null;
  index: number;
  total: number;
  tags: ArchiveTag[];
  meta: ArchiveMeta | null;
  isOversize?: boolean;
  canEdit?: boolean;
  header?: React.ReactNode;
  onNavigate: (delta: -1 | 1) => void;
  onRemoveTag: (drawingId: string, tagId: string) => void;
}

export function BottomView({
  drawing,
  index,
  total,
  tags,
  meta,
  isOversize = false,
  canEdit = false,
  header,
  onNavigate,
  onRemoveTag,
}: BottomViewProps) {
  const [previewSrc, setPreviewSrc] = useState<string | null>(() =>
    drawing && !isOversize ? getMemoryPreview500Url(drawing.id) : null,
  );
  const [originalHref, setOriginalHref] = useState<string | null>(() =>
    drawing ? getOriginalR2Url(drawing, meta) : null,
  );
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Instant scroll back to top of image stage when changing drawing
  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [drawing?.id]);

  // Load 1280px preview from memory LRU -> IndexedDB -> Worker-cached fetch (never showing 150px thumb first)
  useEffect(() => {
    let active = true;
    let origObjectUrl: string | null = null;
    const controller = new AbortController();

    if (!drawing) {
      setPreviewSrc(null);
      setOriginalHref(null);
      return;
    }

    const r2Preview = getPreview500Url(drawing, meta);
    const r2Original = getOriginalR2Url(drawing, meta);
    if (r2Original) {
      setOriginalHref(r2Original);
    } else {
      setOriginalHref(null);
    }

    if (isOversize) {
      setPreviewSrc(null);
      return;
    }

    const memPreview = getMemoryPreview500Url(drawing.id);
    setPreviewSrc(memPreview);

    const load = async () => {
      if (!memPreview) {
        const blob = await resolvePreview500Blob(drawing.id, r2Preview, controller.signal);
        if (!active || controller.signal.aborted) return;
        if (blob) {
          const url = cacheMemoryPreview500Blob(drawing.id, blob);
          setPreviewSrc(url);
        } else if (r2Preview) {
          setPreviewSrc(r2Preview);
        }
      }

      if (!r2Original) {
        const localOrig = await getLocalOriginalBlob(drawing.id).catch(() => undefined);
        if (!active) return;
        if (localOrig?.blob) {
          origObjectUrl = URL.createObjectURL(localOrig.blob);
          setOriginalHref(origObjectUrl);
        }
      }
    };

    void load();

    return () => {
      active = false;
      controller.abort();
      if (origObjectUrl) URL.revokeObjectURL(origObjectUrl);
    };
  }, [drawing?.id, drawing?.r2Key, meta?.r2PublicBaseUrl, meta?.useCfTransform, isOversize]);

  if (!drawing) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-[var(--muted)]">
        no image selected
      </div>
    );
  }

  const appliedTags = drawing.tagIds
    .map((tid) => tags.find((t) => t.id === tid && !t.trashed))
    .filter((t): t is ArchiveTag => Boolean(t));

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) {
      touchStart.current = null;
      return;
    }
    touchStart.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now(),
    };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStart.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStart.current.x;
    const dy = e.changedTouches[0].clientY - touchStart.current.y;
    const elapsed = Date.now() - touchStart.current.time;
    touchStart.current = null;

    if (elapsed < 600 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      onNavigate(dx < 0 ? 1 : -1);
    }
  };

  return (
    <div
      ref={scrollContainerRef}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="flex-1 overflow-y-auto bg-[var(--bg)] text-[var(--fg)]"
    >
      {/* Full-viewport centered image stage (exact 100vh with floating controls; zero loading placeholder) */}
      <div className="min-h-screen w-full flex items-center justify-center p-6">
        {isOversize ? (
          <div className="w-[60vw] h-[60vh] invisible" aria-hidden="true" />
        ) : (
          previewSrc && (
            <div className="outline-current inline-flex items-center justify-center max-w-full">
              <img
                src={previewSrc}
                alt={drawing.originalFilename}
                draggable={false}
                referrerPolicy="no-referrer"
                className="max-w-[92vw] max-h-[86vh] w-auto h-auto object-contain block"
              />
            </div>
          )
        )}
      </div>

      {/* Below-the-fold compact archival metadata */}
      <section className="max-w-xl mx-auto px-6 pt-6 pb-28 border-t border-[var(--border)] text-xs space-y-3 text-[var(--muted)]">
        <div className="flex items-baseline justify-between gap-4">
          <span className="font-mono text-[var(--fg)] break-all">
            {drawing.originalPath || drawing.originalFilename}
          </span>
          <span className="font-mono tabular-nums shrink-0">
            {index + 1} / {total}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
          <span>
            {drawing.width && drawing.height ? `${drawing.width}×${drawing.height}` : '—'}
          </span>
          <span>{formatBytes(drawing.sizeBytes)}</span>
          <span>added {formatDateShort(drawing.createdAtMs)}</span>
          {originalHref && (
            <a
              href={originalHref}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--fg)] underline underline-offset-4 hover:opacity-75"
            >
              original image
            </a>
          )}
        </div>

        {/* Applied tags: clickable to delete when user can edit */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
          <span className="text-[11px]">tags:</span>
          {appliedTags.length === 0 ? (
            <span className="text-[11px]">{canEdit ? 'none (press t to tag)' : 'none'}</span>
          ) : canEdit ? (
            appliedTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                onClick={() => onRemoveTag(drawing.id, tag.id)}
                className="text-[var(--fg)] hover:line-through cursor-pointer"
              >
                {tag.name} ×
              </button>
            ))
          ) : (
            appliedTags.map((tag) => (
              <span key={tag.id} className="text-[var(--fg)]">
                {tag.name}
              </span>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
