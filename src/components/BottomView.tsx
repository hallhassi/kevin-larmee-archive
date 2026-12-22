import { useEffect, useRef, useState } from 'react';
import { getLocalOriginalBlob, getPreview500Blob } from '../lib/idbCache';
import { getOriginalR2Url, getPreview500Url } from '../lib/r2Urls';
import { formatBytes, formatDateShort } from '../lib/formatters';
import type { ArchiveMeta, ArchiveTag, Drawing } from '../types/archive';

interface BottomViewProps {
  drawing: Drawing | null;
  index: number;
  total: number;
  tags: ArchiveTag[];
  meta: ArchiveMeta | null;
  onNavigate: (delta: -1 | 1) => void;
  onRemoveTag: (drawingId: string, tagId: string) => void;
}

export function BottomView({
  drawing,
  index,
  total,
  tags,
  meta,
  onNavigate,
  onRemoveTag,
}: BottomViewProps) {
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [originalHref, setOriginalHref] = useState<string | null>(null);
  const touchStart = useRef<{ x: number; y: number; time: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Scroll back to top of image stage when changing drawing
  useEffect(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [drawing?.id]);

  // Load format=auto,width=500 preview (or cached local 500px blob) + original link with strict URL.revokeObjectURL
  useEffect(() => {
    let active = true;
    let previewObjectUrl: string | null = null;
    let origObjectUrl: string | null = null;

    setPreviewSrc(null);
    setOriginalHref(null);

    if (!drawing) return;

    const load = async () => {
      const r2Preview = getPreview500Url(drawing, meta);
      const r2Original = getOriginalR2Url(drawing, meta);

      const local500 = await getPreview500Blob(drawing.id);
      if (!active) return;
      if (local500?.blob) {
        previewObjectUrl = URL.createObjectURL(local500.blob);
        setPreviewSrc(previewObjectUrl);
      } else if (r2Preview) {
        setPreviewSrc(r2Preview);
      }

      if (r2Original) {
        setOriginalHref(r2Original);
      } else {
        const localOrig = await getLocalOriginalBlob(drawing.id);
        if (!active) return;
        if (localOrig?.blob) {
          origObjectUrl = URL.createObjectURL(localOrig.blob);
          setOriginalHref(origObjectUrl);
        } else if (previewObjectUrl) {
          setOriginalHref(previewObjectUrl);
        }
      }
    };

    void load();

    return () => {
      active = false;
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      if (origObjectUrl) URL.revokeObjectURL(origObjectUrl);
    };
  }, [drawing, meta]);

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
      {/* Full-viewport centered image stage: never shrunk to accommodate metadata */}
      <div className="min-h-[calc(100vh-44px)] w-full flex items-center justify-center p-6">
        <div className="outline-current inline-flex items-center justify-center max-w-full">
          {previewSrc ? (
            <img
              src={previewSrc}
              alt={drawing.originalFilename}
              draggable={false}
              referrerPolicy="no-referrer"
              className="max-w-[92vw] max-h-[84vh] w-auto h-auto object-contain block"
            />
          ) : (
            <div className="w-[320px] h-[320px] bg-[var(--surface)] flex items-center justify-center text-xs text-[var(--muted)]">
              loading preview…
            </div>
          )}
        </div>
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

        {/* Applied tags: clickable to delete */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
          <span className="text-[11px]">tags:</span>
          {appliedTags.length === 0 ? (
            <span className="text-[11px]">none (press t to tag)</span>
          ) : (
            appliedTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                onClick={() => onRemoveTag(drawing.id, tag.id)}
                title={`Remove tag "${tag.name}"`}
                className="text-[var(--fg)] hover:line-through cursor-pointer transition-opacity"
              >
                {tag.name} ×
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
