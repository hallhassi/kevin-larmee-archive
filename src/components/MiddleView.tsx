import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Cloud, Trash2, Upload, Users } from 'lucide-react';
import { ThumbTile } from './ThumbTile';
import { getThumbUrl } from '../lib/r2Urls';
import { pickRandomCoverId } from '../lib/formatters';
import type {
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  CategoryRef,
  Drawing,
  PermanentlyDeletedRecord,
  TrashEntry,
} from '../types/archive';

export interface MiddleRenderItem {
  key: string;
  itemType:
    | 'drawing'
    | 'collection'
    | 'tag'
    | 'create-collection'
    | 'create-tag'
    | 'trash-link'
    | 'tool-ingest'
    | 'tool-cloudflare'
    | 'tool-users';
  id: string;
  drawing?: Drawing;
  collection?: ArchiveCollection;
  tag?: ArchiveTag;
  directoryPath?: string;
  coverDrawingId?: string | null;
  label?: string;
  count?: number;
  hiddenOversize?: boolean;
}

interface MiddleViewProps {
  isTopLevel?: boolean;
  activeCategory: CategoryRef;
  isLockedOriginal: boolean;
  items: MiddleRenderItem[];
  allDrawings: Drawing[];
  meta: ArchiveMeta | null;
  coverSeed: number;
  currentIndex: number; // -1 means 'before' first item sentinel
  selectedKeys: Set<string>;
  permanentlyDeleted: PermanentlyDeletedRecord[];
  showCreateModal: boolean;
  initialCreateKind: 'collection' | 'tag';
  renameTarget: { kind: 'collection' | 'tag'; id: string; name: string } | null;
  onScrollCurrentIndex: (index: number) => void;
  onClickItem: (index: number, e: React.MouseEvent) => void;
  onDoubleClickItem: (index: number, e: React.MouseEvent) => void;
  onLongHoldItem: (index: number) => void;
  onClearSelection: () => void;
  onEmptyTrash?: () => void;
  onPrunePermanentlyDeleted: (id: string) => void;
  onCommitMiddleCreate: (kind: 'collection' | 'tag', name: string) => void;
  onCancelMiddleCreate: () => void;
  onCommitRename: (kind: 'collection' | 'tag', id: string, newName: string) => void;
  onCancelRename: () => void;
  registerScrollToIndex: (fn: (index: number) => void) => void;
  registerMeasureCols: (fn: () => number) => void;
  registerStepRow: (
    fn: (
      fromIndex: number,
      delta: -1 | 1,
      desiredColX: number | null,
    ) => { nextIndex: number; colX: number | null },
  ) => void;
}

const INITIAL_VISIBLE = 200;
const VISIBLE_CHUNK = 200;

export function MiddleView({
  isTopLevel = false,
  activeCategory,
  isLockedOriginal,
  items,
  allDrawings,
  meta,
  coverSeed,
  currentIndex,
  selectedKeys,
  permanentlyDeleted,
  showCreateModal,
  initialCreateKind,
  renameTarget,
  onScrollCurrentIndex,
  onClickItem,
  onDoubleClickItem,
  onLongHoldItem,
  onClearSelection,
  onEmptyTrash,
  onPrunePermanentlyDeleted,
  onCommitMiddleCreate,
  onCancelMiddleCreate,
  onCommitRename,
  onCancelRename,
  registerScrollToIndex,
  registerMeasureCols,
  registerStepRow,
}: MiddleViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const suppressScrollUntil = useRef<number>(0);
  const mountedAtRef = useRef<number>(Date.now());

  // Only unlocked Middle View collections and tags allow scrolling slightly above row 0 to paste at index 0
  const canPrepend =
    !isTopLevel && !isLockedOriginal && activeCategory.kind !== 'trash';

  // Progressive infinite scroll window (pairs with ThumbTile bidirectional IO unmounting so RAM stays flat)
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    Math.max(INITIAL_VISIBLE, currentIndex + 80),
  );

  // Middle view create & rename popup state
  const [createKind, setCreateKind] = useState<'collection' | 'tag'>(initialCreateKind);
  const createInputRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  useEffect(() => {
    if (renameTarget) {
      setRenameDraft(renameTarget.name);
      window.requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renameTarget]);

  // Confirm empty trash inline (no window.confirm)
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  // Long hold tracking
  const holdTimerRef = useRef<number | null>(null);
  const holdStartPos = useRef<{ x: number; y: number } | null>(null);
  const didLongHold = useRef(false);

  const drawingById = useMemo(() => new Map(allDrawings.map((d) => [d.id, d])), [allDrawings]);

  // Reset visible window when switching categories or top/middle view, keeping currentIndex always mounted
  useEffect(() => {
    setVisibleCount(Math.max(INITIAL_VISIBLE, currentIndex + 80));
    setConfirmEmpty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTopLevel, activeCategory.kind, activeCategory.id]);

  // Ensure keyboard navigation or returning from Bottom View always has the target item rendered
  useEffect(() => {
    if (currentIndex + 60 > visibleCount) {
      setVisibleCount(Math.min(items.length, currentIndex + VISIBLE_CHUNK));
    }
  }, [currentIndex, visibleCount, items.length]);

  // Infinite scroll IntersectionObserver at bottom of rendered window
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || visibleCount >= items.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisibleCount((prev) => Math.min(items.length, prev + VISIBLE_CHUNK));
            break;
          }
        }
      },
      { root, rootMargin: '1600px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, items.length]);

  const visibleItems = useMemo(
    () => items.slice(0, visibleCount),
    [items, visibleCount],
  );

  // Sync modal kind & autofocus contenteditable when create modal opens
  useEffect(() => {
    if (showCreateModal) {
      setCreateKind(initialCreateKind);
      if (createInputRef.current) {
        createInputRef.current.textContent = '';
        createInputRef.current.focus();
      }
    }
  }, [showCreateModal, initialCreateKind]);

  // Measure columns per row dynamically for fallback
  useEffect(() => {
    registerMeasureCols(() => {
      const container = gridRef.current;
      if (!container) return 4;
      const w = container.clientWidth;
      return Math.max(1, Math.floor((w + 16) / 166));
    });
  }, [registerMeasureCols]);

  // Visual DOM-aware row stepping for u/i so column alignment is strictly maintained across uneven/grouped rows
  useEffect(() => {
    registerStepRow((fromIndex, delta, desiredColX) => {
      const rows: Array<{ midY: number; tiles: Array<{ idx: number; midX: number }> }> = [];
      const entries = Array.from(tileRefs.current.entries()).sort((a, b) => a[0] - b[0]);

      for (const [idx, el] of entries) {
        const r = el.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        const midX = r.left + r.width / 2;
        const existingRow = rows.find((row) => Math.abs(row.midY - midY) < 40);
        if (existingRow) {
          existingRow.tiles.push({ idx, midX });
        } else {
          rows.push({ midY, tiles: [{ idx, midX }] });
        }
      }

      rows.sort((a, b) => a.midY - b.midY);
      for (const row of rows) {
        row.tiles.sort((a, b) => a.midX - b.midX);
      }

      if (rows.length === 0) {
        return { nextIndex: fromIndex, colX: desiredColX };
      }

      if (fromIndex === -1) {
        if (delta < 0) return { nextIndex: -1, colX: desiredColX };
        const firstRow = rows[0];
        if (desiredColX !== null) {
          const best = firstRow.tiles.reduce((b, cand) =>
            Math.abs(cand.midX - desiredColX) < Math.abs(b.midX - desiredColX) ? cand : b,
          );
          return { nextIndex: best.idx, colX: desiredColX };
        }
        return { nextIndex: firstRow.tiles[0].idx, colX: firstRow.tiles[0].midX };
      }

      let curRowIdx = -1;
      let curTile: { idx: number; midX: number } | null = null;
      for (let r = 0; r < rows.length; r++) {
        const hit = rows[r].tiles.find((t) => t.idx === fromIndex);
        if (hit) {
          curRowIdx = r;
          curTile = hit;
          break;
        }
      }

      if (curRowIdx === -1 || !curTile) {
        const container = gridRef.current;
        const fallbackCols = container ? Math.max(1, Math.floor((container.clientWidth + 16) / 166)) : 4;
        return { nextIndex: fromIndex + delta * fallbackCols, colX: desiredColX };
      }

      const targetX = desiredColX ?? curTile.midX;
      const nextRowIdx = curRowIdx + delta;

      if (nextRowIdx < 0) {
        return { nextIndex: canPrepend ? -1 : fromIndex, colX: targetX };
      }

      if (nextRowIdx >= rows.length) {
        // Expand infinite scroll if more items exist below
        if (visibleCount < items.length) {
          return { nextIndex: Math.min(items.length - 1, visibleCount), colX: targetX };
        }
        return { nextIndex: fromIndex, colX: targetX };
      }

      const targetRow = rows[nextRowIdx];
      const best = targetRow.tiles.reduce((b, cand) =>
        Math.abs(cand.midX - targetX) < Math.abs(b.midX - targetX) ? cand : b,
      );
      return { nextIndex: best.idx, colX: targetX };
    });
  }, [registerStepRow, canPrepend, visibleCount, items.length]);

  // Tracks the visual row currently locked for horizontal (j/k) navigation without vertical scroll
  const activeRowIndicesRef = useRef<number[] | null>(null);

  const scrollToIndexInstant = useCallback(
    (globalIndex: number, mode: 'return' | 'navigate' = 'navigate') => {
      const container = scrollRef.current;
      if (!container) return;
      const cRect = container.getBoundingClientRect();

      if (globalIndex === -1) {
        activeRowIndicesRef.current = null;
        suppressScrollUntil.current = Date.now() + 160;
        container.scrollTop = 0;
        return;
      }

      const targetEl = tileRefs.current.get(globalIndex);
      if (!targetEl) return;

      const tRect = targetEl.getBoundingClientRect();
      const tMidY = tRect.top + tRect.height / 2;

      const rowIndices: number[] = [];
      let rowTop = tRect.top;
      let rowBottom = tRect.bottom;
      const entries = Array.from(tileRefs.current.entries()).sort((a, b) => a[0] - b[0]);
      for (const [idx, el] of entries) {
        const r = el.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        if (Math.abs(midY - tMidY) < 40) {
          rowIndices.push(idx);
          rowTop = Math.min(rowTop, r.top);
          rowBottom = Math.max(rowBottom, r.bottom);
        }
      }

      // Staying within the same row during j/k navigation: keep vertical scroll constant
      if (mode === 'navigate' && activeRowIndicesRef.current?.includes(globalIndex)) {
        return;
      }

      activeRowIndicesRef.current = rowIndices;
      suppressScrollUntil.current = Date.now() + 160;

      if (mode === 'return') {
        const colPos = Math.max(0, rowIndices.indexOf(globalIndex));
        const rowLen = Math.max(1, rowIndices.length);
        const rowHeight = Math.max(1, rowBottom - rowTop);
        const targetFrac = (colPos + 0.5) / rowLen;
        const targetTop =
          container.scrollTop + (rowTop - cRect.top) + targetFrac * rowHeight - cRect.height / 2;
        container.scrollTop = Math.max(0, targetTop);
      } else {
        const rowMidY = (rowTop + rowBottom) / 2;
        const targetTop = container.scrollTop + (rowMidY - cRect.top) - cRect.height / 2;
        container.scrollTop = Math.max(0, targetTop);
      }
    },
    [isTopLevel],
  );

  // Register programmatic scroll-to-index (including -1 sentinel in Middle View)
  useEffect(() => {
    registerScrollToIndex((idx: number) => scrollToIndexInstant(idx, 'navigate'));
  }, [registerScrollToIndex, scrollToIndexInstant, visibleItems.length]);

  // Synchronously position scroll on mount to exact current item
  const initialMountIndexRef = useRef(currentIndex);
  useLayoutEffect(() => {
    scrollToIndexInstant(initialMountIndexRef.current, 'return');
  }, [scrollToIndexInstant]);

  // Scroll-driven current detection
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    let rafId = 0;

    const handleScroll = () => {
      if (Date.now() < suppressScrollUntil.current) return;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const cRect = container.getBoundingClientRect();
        const centerY = cRect.top + cRect.height / 2;

        const rows: Array<{ top: number; bottom: number; midY: number; indices: number[] }> = [];
        const entries = Array.from(tileRefs.current.entries()).sort((a, b) => a[0] - b[0]);

        for (const [idx, el] of entries) {
          const r = el.getBoundingClientRect();
          const midY = r.top + r.height / 2;
          const existingRow = rows.find((row) => Math.abs(row.midY - midY) < 40);
          if (existingRow) {
            existingRow.indices.push(idx);
            existingRow.top = Math.min(existingRow.top, r.top);
            existingRow.bottom = Math.max(existingRow.bottom, r.bottom);
          } else {
            rows.push({ top: r.top, bottom: r.bottom, midY, indices: [idx] });
          }
        }

        if (rows.length === 0) return;

        // In unlocked Middle View collections/tags, scrolling slightly above row 0 enters index -1 (paste at beginning)
        if (canPrepend && centerY < rows[0].top) {
          activeRowIndicesRef.current = null;
          if (currentIndex !== -1) onScrollCurrentIndex(-1);
          return;
        }

        let closestRow = rows[0];
        let bestRowDist = Math.abs(rows[0].midY - centerY);
        for (const row of rows) {
          const d = Math.abs(row.midY - centerY);
          if (d < bestRowDist) {
            bestRowDist = d;
            closestRow = row;
          }
        }

        activeRowIndicesRef.current = closestRow.indices;

        const rowHeight = Math.max(1, closestRow.bottom - closestRow.top);
        const progress = Math.min(0.999, Math.max(0, (centerY - closestRow.top) / rowHeight));
        const colIdx = Math.floor(progress * closestRow.indices.length);
        const targetIndex = closestRow.indices[colIdx] ?? closestRow.indices[0];

        if (targetIndex !== currentIndex) {
          onScrollCurrentIndex(targetIndex);
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [canPrepend, currentIndex, onScrollCurrentIndex]);

  const setTileEl = (globalIdx: number) => (el: HTMLDivElement | null) => {
    if (el) tileRefs.current.set(globalIdx, el);
    else tileRefs.current.delete(globalIdx);
  };

  const startLongHold = (globalIdx: number, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    didLongHold.current = false;
    holdStartPos.current = { x: e.clientX, y: e.clientY };
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => {
      didLongHold.current = true;
      onLongHoldItem(globalIdx);
    }, 450);
  };

  const moveLongHold = (e: React.PointerEvent) => {
    if (!holdStartPos.current || holdTimerRef.current === null) return;
    const dist = Math.hypot(
      e.clientX - holdStartPos.current.x,
      e.clientY - holdStartPos.current.y,
    );
    if (dist > 8) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const endLongHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdStartPos.current = null;
  };

  const renderTile = (item: MiddleRenderItem, globalIdx: number) => {
    const isCurrent = currentIndex === globalIdx;
    const isSelected = selectedKeys.has(item.key);
    const outlineClass =
      isCurrent && isSelected && selectedKeys.size > 1
        ? 'outline-current-selected'
        : isCurrent
          ? 'outline-current'
          : isSelected
            ? 'outline-selected'
            : '';

    // 'new' tile styled identically to an empty collection (e.g., 'liked')
    if (item.itemType === 'create-collection' || item.itemType === 'create-tag') {
      const labelText = item.label || 'new';
      return (
        <div
          key={item.key}
          ref={setTileEl(globalIdx)}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail >= 2) return;
            onClickItem(globalIdx, e);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
          }}
          className={`w-[150px] flex flex-col items-center cursor-pointer select-none ${outlineClass}`}
        >
          <div className="w-[150px] h-[150px] flex items-center justify-center bg-[var(--surface)] text-[var(--muted)] text-xs select-none overflow-hidden">
            <span className="truncate px-2">{labelText}</span>
          </div>
          <div className="mt-1 w-full text-center text-xs truncate">
            {labelText}
          </div>
        </div>
      );
    }

    // Owner-only Top View tiles: Trash, Import & AI, Cloudflare R2, Approved Users
    if (
      item.itemType === 'trash-link' ||
      item.itemType === 'tool-ingest' ||
      item.itemType === 'tool-cloudflare' ||
      item.itemType === 'tool-users'
    ) {
      const Icon =
        item.itemType === 'trash-link'
          ? Trash2
          : item.itemType === 'tool-ingest'
            ? Upload
            : item.itemType === 'tool-cloudflare'
              ? Cloud
              : Users;
      return (
        <div
          key={item.key}
          ref={setTileEl(globalIdx)}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail >= 2) return;
            onClickItem(globalIdx, e);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
          }}
          className={`w-[150px] flex flex-col items-center cursor-pointer select-none ${outlineClass}`}
        >
          <div className="w-[150px] h-[150px] border border-[var(--border)] bg-[var(--surface)]/45 hover:bg-[var(--surface)] flex items-center justify-center text-[var(--muted)]">
            <Icon size={24} strokeWidth={1.5} />
          </div>
          <div className="mt-1 w-full text-center text-xs truncate">
            {item.label}
            {typeof item.count === 'number' && (
              <span className="ml-1 font-mono text-[10px] text-[var(--muted)]">
                {item.count}
              </span>
            )}
          </div>
        </div>
      );
    }

    const thumbDrawingId =
      item.itemType === 'drawing' ? item.id : item.coverDrawingId ?? null;
    const thumbDrawing = thumbDrawingId ? drawingById.get(thumbDrawingId) : undefined;
    const thumbUrl = thumbDrawing ? getThumbUrl(thumbDrawing, meta) : null;

    return (
      <div
        key={item.key}
        ref={setTileEl(globalIdx)}
        data-zoom-target="true"
        data-zoom-kind={item.itemType}
        data-zoom-id={item.id}
        data-zoom-index={globalIdx}
        onPointerDown={(e) => startLongHold(globalIdx, e)}
        onPointerMove={moveLongHold}
        onPointerUp={endLongHold}
        onPointerCancel={endLongHold}
        onClick={(e) => {
          e.stopPropagation();
          if (e.detail >= 2) return;
          if (didLongHold.current) {
            didLongHold.current = false;
            return;
          }
          onClickItem(globalIdx, e);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          endLongHold();
          if (Date.now() - mountedAtRef.current < 250) return;
          if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
          if (item.itemType === 'drawing') {
            onDoubleClickItem(globalIdx, e);
          }
        }}
        className={`w-[150px] flex flex-col items-center cursor-pointer select-none ${outlineClass}`}
      >
        {item.hiddenOversize ? (
          <div className="w-[150px] h-[150px] invisible" aria-hidden="true" />
        ) : (
          <ThumbTile
            drawingId={thumbDrawingId}
            preview500Url={thumbUrl}
            alt={item.label || item.drawing?.originalFilename || item.id}
            fit={item.itemType === 'drawing' ? 'contain' : 'cover'}
            emptyLabel={item.label || item.drawing?.originalFilename || ''}
            className="w-[150px] h-[150px]"
          />
        )}
        {item.itemType !== 'drawing' && (
          <div className="mt-1 w-full text-center text-xs truncate">
            {item.label}
            {typeof item.count === 'number' && (
              <span className="ml-1 font-mono text-[10px] text-[var(--muted)]">
                {item.count}
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const isTrash = !isTopLevel && activeCategory.kind === 'trash';

  const renderedContent = useMemo(() => {
    if (isTopLevel) {
      const collectionEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const tagEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const trashEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const toolEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];

      visibleItems.forEach((item, idx) => {
        if (item.itemType === 'collection' || item.itemType === 'create-collection') {
          collectionEntries.push({ item, globalIdx: idx });
        } else if (item.itemType === 'tag' || item.itemType === 'create-tag') {
          tagEntries.push({ item, globalIdx: idx });
        } else if (item.itemType === 'trash-link') {
          trashEntries.push({ item, globalIdx: idx });
        } else if (
          item.itemType === 'tool-ingest' ||
          item.itemType === 'tool-cloudflare' ||
          item.itemType === 'tool-users'
        ) {
          toolEntries.push({ item, globalIdx: idx });
        }
      });

      return (
        <div className="space-y-8">
          {collectionEntries.length > 0 && (
            <section className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left">
                collections
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4">
                {collectionEntries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </section>
          )}

          {tagEntries.length > 0 && (
            <section className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left">
                tags
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4">
                {tagEntries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </section>
          )}

          {trashEntries.length > 0 && (
            <section className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left">
                trash
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4">
                {trashEntries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </section>
          )}

          {toolEntries.length > 0 && (
            <section className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left">
                archive
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4">
                {toolEntries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </section>
          )}
        </div>
      );
    }

    if (isTrash) {
      const groups: Array<{ title: string; entries: Array<{ item: MiddleRenderItem; globalIdx: number }> }> = [
        { title: 'collections', entries: [] },
        { title: 'tags', entries: [] },
        { title: 'images', entries: [] },
      ];
      visibleItems.forEach((item, idx) => {
        if (item.itemType === 'collection') groups[0].entries.push({ item, globalIdx: idx });
        else if (item.itemType === 'tag') groups[1].entries.push({ item, globalIdx: idx });
        else groups[2].entries.push({ item, globalIdx: idx });
      });

      return (
        <div className="space-y-8">
          {items.length > 0 && onEmptyTrash && (
            <div className="flex justify-center md:justify-end text-xs">
              {confirmEmpty ? (
                <span className="flex items-center gap-3 text-[var(--fg)]">
                  <span>permanently delete all?</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmEmpty(false);
                      onEmptyTrash();
                    }}
                    className="underline font-semibold cursor-pointer"
                  >
                    confirm
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmEmpty(false);
                    }}
                    className="text-[var(--muted)] hover:underline cursor-pointer"
                  >
                    cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmEmpty(true);
                  }}
                  className="text-[var(--muted)] hover:text-[var(--fg)] hover:underline cursor-pointer"
                >
                  empty trash
                </button>
              )}
            </div>
          )}

          {groups.map(
            (g) =>
              g.entries.length > 0 && (
                <section key={g.title} className="space-y-3">
                  <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left">
                    {g.title} ({g.entries.length})
                  </div>
                  <div className="flex flex-wrap justify-center md:justify-start gap-4">
                    {g.entries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
                  </div>
                </section>
              ),
          )}
        </div>
      );
    }

    if (isLockedOriginal) {
      const dirGroups: Array<{ dir: string; entries: Array<{ item: MiddleRenderItem; globalIdx: number }> }> = [];

      visibleItems.forEach((item, idx) => {
        const dir = item.directoryPath || '/';
        const last = dirGroups[dirGroups.length - 1];
        if (last && last.dir === dir) {
          last.entries.push({ item, globalIdx: idx });
        } else {
          dirGroups.push({ dir, entries: [{ item, globalIdx: idx }] });
        }
      });

      return (
        <div className="space-y-6">
          {dirGroups.map((group, gIdx) => (
            <div key={`${group.dir}_${gIdx}`} className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 break-all text-center md:text-left">
                {group.dir}
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4">
                {group.entries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className="flex flex-wrap justify-center md:justify-start gap-4">
        {visibleItems.map((item, idx) => renderTile(item, idx))}
      </div>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTopLevel, visibleItems, items.length, isTrash, isLockedOriginal, currentIndex, selectedKeys, meta, coverSeed, confirmEmpty]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg)] text-[var(--fg)]">
      {/* Main infinite-scroll grid (above-first-item scroll buffer only in Middle View, not Top View) */}
      <div
        ref={scrollRef}
        onClick={(e) => {
          if (e.detail >= 2) return;
          onClearSelection();
        }}
        className="flex-1 overflow-y-auto px-2 md:px-6"
      >
        <div
          ref={gridRef}
          className={`max-w-[1400px] mx-auto pb-[50vh] ${
            isTopLevel
              ? 'pt-[calc(50vh-57px)]'
              : canPrepend
                ? 'pt-[calc(50vh+14px)]'
                : 'pt-[calc(50vh-35px)]'
          }`}
        >

          {items.length === 0 ? (
            <div className="py-16 text-center text-sm text-[var(--muted)]">
              empty
            </div>
          ) : (
            renderedContent
          )}

          {/* Infinite scroll sentinel */}
          {visibleCount < items.length && <div ref={loadMoreRef} className="h-8 w-full" />}

          {/* Permanently Deleted residual cache section at bottom of Trash */}
          {isTrash && permanentlyDeleted.length > 0 && (
            <section className="mt-16 pt-6 border-t border-[var(--border)] space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] text-center md:text-left">
                permanently deleted (cached locally — removed automatically on 404)
              </div>
              <div className="flex flex-wrap justify-center md:justify-start gap-4 opacity-65">
                {permanentlyDeleted.map((rec) => (
                  <div key={rec.id} className="w-[150px] flex flex-col items-center">
                    <ThumbTile
                      drawingId={rec.id}
                      preview500Url={rec.r2PreviewUrl || null}
                      alt={rec.originalFilename}
                      fit="contain"
                      pruneOn404
                      on404={() => onPrunePermanentlyDeleted(rec.id)}
                      className="w-[150px] h-[150px]"
                    />
                    <span className="mt-1 text-[10px] font-mono text-[var(--muted)] truncate w-full text-center">
                      {rec.originalFilename}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Create Collection/Tag modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCancelMiddleCreate}
        >
          <div
            className="w-full max-w-sm bg-[var(--bg)] border border-[var(--fg)] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setCreateKind('collection');
                    createInputRef.current?.focus();
                  }}
                  className={`cursor-pointer ${
                    createKind === 'collection' ? 'underline font-bold' : 'text-[var(--muted)]'
                  }`}
                >
                  new collection
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreateKind('tag');
                    createInputRef.current?.focus();
                  }}
                  className={`cursor-pointer ${
                    createKind === 'tag' ? 'underline font-bold' : 'text-[var(--muted)]'
                  }`}
                >
                  new tag
                </button>
              </div>
              {selectedKeys.size > 0 && (
                <span className="font-mono text-[var(--muted)]">
                  {selectedKeys.size} selected
                </span>
              )}
            </div>

            <div
              ref={createInputRef}
              contentEditable
              suppressContentEditableWarning
              role="textbox"
              aria-label="New collection or tag title"
              className="w-full min-h-[2rem] border-b border-[var(--fg)] py-1 text-base"
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  const title = (e.currentTarget.textContent || '').trim();
                  if (title) onCommitMiddleCreate(createKind, title);
                  else onCancelMiddleCreate();
                } else if (e.key === 'Escape' && !e.shiftKey) {
                  e.preventDefault();
                  onCancelMiddleCreate();
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  setCreateKind((k) => (k === 'collection' ? 'tag' : 'collection'));
                }
              }}
            />

            <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Enter to create · Tab to switch · Esc to cancel</span>
            </div>
          </div>
        </div>
      )}

      {/* Rename Collection/Tag modal */}
      {renameTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCancelRename}
        >
          <form
            className="w-full max-w-sm bg-[var(--bg)] border border-[var(--fg)] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const nextName = renameDraft.trim();
              if (nextName && nextName !== renameTarget.name) {
                onCommitRename(renameTarget.kind, renameTarget.id, nextName);
              } else {
                onCancelRename();
              }
            }}
          >
            <div className="text-xs font-bold">
              rename {renameTarget.kind}
            </div>
            <input
              ref={renameInputRef}
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelRename();
                }
              }}
              maxLength={renameTarget.kind === 'collection' ? 160 : 120}
              className="w-full border-b border-[var(--fg)] bg-transparent py-1 text-base outline-none"
            />
            <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Enter to save · Esc to cancel</span>
              <button
                type="submit"
                className="text-[var(--fg)] underline cursor-pointer"
              >
                save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export function buildTrashEntries(
  drawings: Drawing[],
  collections: ArchiveCollection[],
  tags: ArchiveTag[],
  coverSeed: number,
): MiddleRenderItem[] {
  const entries: TrashEntry[] = [];

  for (const col of collections) {
    if (col.trashed) {
      entries.push({ entryType: 'collection', id: col.id, trashedAt: col.trashedAt, collection: col });
    }
  }
  for (const tag of tags) {
    if (tag.trashed) {
      entries.push({ entryType: 'tag', id: tag.id, trashedAt: tag.trashedAt, tag });
    }
  }
  for (const d of drawings) {
    if (d.trashed) {
      entries.push({ entryType: 'drawing', id: d.id, trashedAt: d.trashedAt, drawing: d });
    }
  }

  entries.sort((a, b) => b.trashedAt - a.trashedAt);

  return entries.map((entry) => {
    if (entry.entryType === 'collection') {
      const col = entry.collection;
      return {
        key: `collection:${col.id}`,
        itemType: 'collection',
        id: col.id,
        collection: col,
        label: col.name,
        coverDrawingId: pickRandomCoverId(col.drawingIds, `trash_col_${col.id}_${coverSeed}`),
      };
    }
    if (entry.entryType === 'tag') {
      const tag = entry.tag;
      const memberIds = drawings.filter((d) => d.tagIds.includes(tag.id)).map((d) => d.id);
      return {
        key: `tag:${tag.id}`,
        itemType: 'tag',
        id: tag.id,
        tag,
        label: tag.name,
        coverDrawingId: pickRandomCoverId(memberIds, `trash_tag_${tag.id}_${coverSeed}`),
      };
    }
    return {
      key: `drawing:${entry.drawing.id}`,
      itemType: 'drawing',
      id: entry.drawing.id,
      drawing: entry.drawing,
      directoryPath: entry.drawing.directoryPath,
    };
  });
}
