import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, X } from 'lucide-react';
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
  prevDrawing?: Drawing | null;
  nextDrawing?: Drawing | null;
  index: number;
  total: number;
  tags: ArchiveTag[];
  meta: ArchiveMeta | null;
  isOversize?: boolean;
  canEdit?: boolean;
  onNavigate: (delta: -1 | 1) => void;
  onClose: () => void;
  onDownload: () => void;
  onRemoveTag: (drawingId: string, tagId: string) => void;
}

const MOBILE_CORNER_BTN =
  'w-11 h-11 aspect-square flex items-center justify-center bg-transparent text-[var(--fg)] hover:opacity-60 active:opacity-40 disabled:opacity-25 cursor-pointer disabled:cursor-default select-none outline-none focus:outline-none focus-visible:outline-none';

export function BottomView({
  drawing,
  prevDrawing = null,
  nextDrawing = null,
  index,
  total,
  tags,
  meta,
  isOversize = false,
  canEdit = false,
  onNavigate,
  onClose,
  onDownload,
  onRemoveTag,
}: BottomViewProps) {
  const [localPreview, setLocalPreview] = useState<{ id: string; url: string } | null>(null);
  const [localOriginal, setLocalOriginal] = useState<{ id: string; url: string } | null>(null);
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Instant scroll back to top of image stage when changing drawing
  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [drawing?.id]);

  // Derive remote URLs synchronously so navigating left/right NEVER flashes the previous drawing's src
  const directPreviewUrl = !drawing || isOversize ? null : getPreview500Url(drawing, meta);
  const directOriginalUrl = drawing ? getOriginalR2Url(drawing, meta) : null;
  const cachedMemPreviewUrl =
    !drawing || isOversize || directPreviewUrl ? null : getMemoryPreview500Url(drawing.id);

  // Fall back to IndexedDB only for local-only drawings not yet uploaded to R2
  useEffect(() => {
    let active = true;
    let origObjectUrl: string | null = null;
    const controller = new AbortController();

    if (!drawing || isOversize || directPreviewUrl) {
      return;
    }

    const drawingId = drawing.id;
    const loadLocal = async () => {
      if (!cachedMemPreviewUrl) {
        const blob = await resolvePreview500Blob(drawingId, null, controller.signal);
        if (!active || controller.signal.aborted) return;
        if (blob) {
          const url = cacheMemoryPreview500Blob(drawingId, blob);
          setLocalPreview({ id: drawingId, url });
        }
      }

      if (!directOriginalUrl) {
        const localOrig = await getLocalOriginalBlob(drawingId).catch(() => undefined);
        if (!active) return;
        if (localOrig?.blob) {
          origObjectUrl = URL.createObjectURL(localOrig.blob);
          setLocalOriginal({ id: drawingId, url: origObjectUrl });
        }
      }
    };

    void loadLocal();

    return () => {
      active = false;
      controller.abort();
      if (origObjectUrl) URL.revokeObjectURL(origObjectUrl);
    };
  }, [drawing?.id, isOversize, directPreviewUrl, directOriginalUrl, cachedMemPreviewUrl]);

  // Silently preload adjacent drawings into the browser cache for instant left/right stepping
  useEffect(() => {
    const urls: string[] = [];
    if (nextDrawing) {
      const u = getPreview500Url(nextDrawing, meta);
      if (u) urls.push(u);
    }
    if (prevDrawing) {
      const u = getPreview500Url(prevDrawing, meta);
      if (u) urls.push(u);
    }
    for (const u of urls) {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.src = u;
    }
  }, [prevDrawing?.id, prevDrawing?.r2Key, nextDrawing?.id, nextDrawing?.r2Key, meta?.r2PublicBaseUrl, meta?.useCfTransform]);

  if (!drawing) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-[var(--muted)]">
        no image selected
      </div>
    );
  }

  const previewSrc =
    directPreviewUrl ||
    cachedMemPreviewUrl ||
    (localPreview?.id === drawing.id ? localPreview.url : null);
  const originalHref =
    directOriginalUrl || (localOriginal?.id === drawing.id ? localOriginal.url : null);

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
      {/* Mobile Bottom View corner controls: X (top-left), Download (top-right), Right Arrow (bottom-right); Keyboard (bottom-left) is rendered by MobileHud */}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.currentTarget.blur();
          onClose();
        }}
        aria-label="Back to grid"
        className={`fixed top-0 left-0 z-30 md:hidden ${MOBILE_CORNER_BTN}`}
      >
        <X size={18} />
      </button>

      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.currentTarget.blur();
          onDownload();
        }}
        aria-label="Download image"
        className={`fixed top-0 right-0 z-30 md:hidden ${MOBILE_CORNER_BTN}`}
      >
        <Download size={18} />
      </button>

      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.currentTarget.blur();
          onNavigate(1);
        }}
        disabled={index >= total - 1}
        aria-label="Next image"
        className={`fixed bottom-0 right-0 z-30 md:hidden ${MOBILE_CORNER_BTN}`}
      >
        <ArrowRight size={18} />
      </button>

      {/* Exact 100dvh vertically centered image stage with zero extra top margin and instant img remount on nav */}
      <div className="min-h-dvh w-full flex items-center justify-center px-2 py-2 md:p-6">
        {isOversize ? (
          <div className="w-[60vw] h-[60dvh] invisible" aria-hidden="true" />
        ) : (
          previewSrc && (
            <img
              key={drawing.id}
              src={previewSrc}
              alt={drawing.originalFilename}
              draggable={false}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[calc(100dvh-16px)] md:max-w-[92vw] md:max-h-[88dvh] w-auto h-auto object-contain block"
            />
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
