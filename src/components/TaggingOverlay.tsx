import { useRef } from 'react';
import type { ArchiveTag } from '../types/archive';

interface TaggingOverlayProps {
  open: boolean;
  tags: ArchiveTag[];
  activeIndex: number;
  appliedTagIds: Set<string>;
  onStep: (delta: -1 | 1) => void;
  onToggleTag: (tagId: string) => void;
  onClose: () => void;
}

/**
 * Overlaid 3-tag mode ('t' in Middle & Bottom views):
 * Shows a maximum of 3 tags at once (previous neighbor, active centered tag, next neighbor).
 * Supports wheel/touch vertical scrolling and direct click-to-toggle.
 */
export function TaggingOverlay({
  open,
  tags,
  activeIndex,
  appliedTagIds,
  onStep,
  onToggleTag,
  onClose,
}: TaggingOverlayProps) {
  const touchYRef = useRef<number | null>(null);
  const wheelAccumRef = useRef<number>(0);

  if (!open) return null;

  const total = tags.length;
  const safeIndex = total > 0 ? ((activeIndex % total) + total) % total : 0;

  const visibleSlots: Array<{ tag: ArchiveTag; slot: 'prev' | 'active' | 'next' }> = [];
  if (total === 1) {
    visibleSlots.push({ tag: tags[0], slot: 'active' });
  } else if (total === 2) {
    const other = (safeIndex + 1) % 2;
    visibleSlots.push({ tag: tags[safeIndex], slot: 'active' });
    visibleSlots.push({ tag: tags[other], slot: 'next' });
  } else if (total >= 3) {
    const prevIdx = (safeIndex - 1 + total) % total;
    const nextIdx = (safeIndex + 1) % total;
    visibleSlots.push({ tag: tags[prevIdx], slot: 'prev' });
    visibleSlots.push({ tag: tags[safeIndex], slot: 'active' });
    visibleSlots.push({ tag: tags[nextIdx], slot: 'next' });
  }

  return (
    <div
      className="fixed inset-x-0 bottom-24 md:bottom-10 z-40 flex justify-center pointer-events-none px-4"
      aria-label="Tagging mode overlay"
    >
      <div
        onWheel={(e) => {
          e.preventDefault();
          e.stopPropagation();
          wheelAccumRef.current += e.deltaY;
          if (Math.abs(wheelAccumRef.current) >= 24) {
            onStep(wheelAccumRef.current > 0 ? 1 : -1);
            wheelAccumRef.current = 0;
          }
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            touchYRef.current = e.touches[0].clientY;
          }
        }}
        onTouchMove={(e) => {
          if (touchYRef.current === null || e.touches.length !== 1) return;
          const dy = e.touches[0].clientY - touchYRef.current;
          if (Math.abs(dy) >= 28) {
            onStep(dy < 0 ? 1 : -1);
            touchYRef.current = e.touches[0].clientY;
          }
        }}
        onTouchEnd={() => {
          touchYRef.current = null;
        }}
        className="pointer-events-auto min-w-[220px] max-w-[300px] bg-[var(--bg)] border border-[var(--fg)] px-4 py-3 select-none"
      >
        <div className="flex items-center justify-between text-[10px] font-mono text-[var(--muted)] mb-2">
          <span>tag mode</span>
          <button
            type="button"
            onClick={onClose}
            className="hover:text-[var(--fg)] cursor-pointer"
          >
            esc
          </button>
        </div>

        {total === 0 ? (
          <div className="text-xs text-[var(--muted)] py-2">no tags yet</div>
        ) : (
          <div className="flex flex-col gap-1">
            {visibleSlots.map(({ tag, slot }) => {
              const applied = appliedTagIds.has(tag.id);
              const isActive = slot === 'active';
              return (
                <button
                  key={`${slot}_${tag.id}`}
                  type="button"
                  onClick={() => onToggleTag(tag.id)}
                  className={`flex items-center justify-between gap-3 px-2 py-1.5 text-left cursor-pointer transition-colors ${
                    isActive
                      ? 'text-sm font-semibold text-[var(--fg)] bg-[var(--surface)] outline-current'
                      : 'text-xs text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <span className="truncate">{tag.name}</span>
                  <span className="font-mono text-[11px] shrink-0">
                    {applied ? '✓' : '+'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
