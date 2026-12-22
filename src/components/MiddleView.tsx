import { useEffect, useMemo, useRef, useState } from 'react';
import { ThumbTile } from './ThumbTile';
import { getPreview500Url } from '../lib/r2Urls';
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
  itemType: 'drawing' | 'collection' | 'tag';
  id: string;
  drawing?: Drawing;
  collection?: ArchiveCollection;
  tag?: ArchiveTag;
  directoryPath?: string;
  coverDrawingId?: string | null;
  label?: string;
}

interface MiddleViewProps {
  activeCategory: CategoryRef;
  categoryTitle: string;
  isLockedOriginal: boolean;
  items: MiddleRenderItem[];
  allDrawings: Drawing[];
  meta: ArchiveMeta | null;
  coverSeed: number;
  pageIndex: number;
  pageSize: number;
  currentIndex: number; // -1 means 'before' first item sentinel
  selectedKeys: Set<string>;
  permanentlyDeleted: PermanentlyDeletedRecord[];
  showCreateModal: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onScrollCurrentIndex: (index: number) => void;
  onClickItem: (index: number, e: React.MouseEvent) => void;
  onLongHoldItem: (index: number) => void;
  onReshuffleAll?: () => void;
  onEmptyTrash?: () => void;
  onPrunePermanentlyDeleted: (id: string) => void;
  onCommitMiddleCreate: (kind: 'collection' | 'tag', name: string) => void;
  onCancelMiddleCreate: () => void;
  registerScrollToIndex: (fn: (index: number) => void) => void;
  registerMeasureCols: (fn: () => number) => void;
}

export function MiddleView({
  activeCategory,
  categoryTitle,
  isLockedOriginal,
  items,
  allDrawings,
  meta,
  coverSeed,
  pageIndex,
  pageSize,
  currentIndex,
  selectedKeys,
  permanentlyDeleted,
  showCreateModal,
  onPageChange,
  onPageSizeChange,
  onScrollCurrentIndex,
  onClickItem,
  onLongHoldItem,
  onReshuffleAll,
  onEmptyTrash,
  onPrunePermanentlyDeleted,
  onCommitMiddleCreate,
  onCancelMiddleCreate,
  registerScrollToIndex,
  registerMeasureCols,
}: MiddleViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const suppressScrollUntil = useRef<number>(0);

  // Middle view 'n' create popup state
  const [createKind, setCreateKind] = useState<'collection' | 'tag'>('collection');
  const createInputRef = useRef<HTMLDivElement | null>(null);

  // Confirm empty trash inline (no window.confirm)
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  // Long hold tracking
  const holdTimerRef = useRef<number | null>(null);
  const holdStartPos = useRef<{ x: number; y: number } | null>(null);
  const didLongHold = useRef(false);

  const drawingById = useMemo(() => new Map(allDrawings.map((d) => [d.id, d])), [allDrawings]);

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(pageIndex, totalPages - 1);
  const pageStart = safePage * pageSize;
  const pageItems = useMemo(
    () => items.slice(pageStart, pageStart + pageSize),
    [items, pageStart, pageSize],
  );

  // Autofocus contenteditable in Middle View 'n' popup
  useEffect(() => {
    if (showCreateModal && createInputRef.current) {
      createInputRef.current.textContent = '';
      createInputRef.current.focus();
    }
  }, [showCreateModal]);

  // Reset confirmEmpty when leaving trash
  useEffect(() => {
    setConfirmEmpty(false);
  }, [activeCategory]);

  // Measure columns per row dynamically for u/i row nav
  useEffect(() => {
    registerMeasureCols(() => {
      const container = gridRef.current;
      if (!container) return 4;
      const w = container.clientWidth;
      // 150px thumb + 16px gap = 166px
      return Math.max(1, Math.floor((w + 16) / 166));
    });
  }, [registerMeasureCols]);

  // Register programmatic scroll-to-index (including -1 sentinel)
  useEffect(() => {
    registerScrollToIndex((globalIndex: number) => {
      const container = scrollRef.current;
      if (!container) return;
      const targetEl =
        globalIndex === -1 ? sentinelRef.current : tileRefs.current.get(globalIndex);
      if (!targetEl) return;
      suppressScrollUntil.current = Date.now() + 260;
      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const targetTop =
        container.scrollTop + (tRect.top - cRect.top) - cRect.height / 2 + tRect.height / 2;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    });
  }, [registerScrollToIndex, pageStart, pageItems.length]);

  // Scroll-driven current detection:
  // Vertical center determines which row is centered; fine scroll progress within the row
  // modulates which column in that row is current, and scrolling above row 0 lands on -1 sentinel.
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

        // Check pre-first sentinel first (only on page 0)
        if (safePage === 0 && sentinelRef.current) {
          const sRect = sentinelRef.current.getBoundingClientRect();
          const sMid = sRect.top + sRect.height / 2;
          if (centerY <= sMid + 28) {
            if (currentIndex !== -1) onScrollCurrentIndex(-1);
            return;
          }
        }

        // Group mounted tiles on this page into visual rows by their Y center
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

        // Find the row closest to vertical center
        let closestRow = rows[0];
        let bestRowDist = Math.abs(rows[0].midY - centerY);
        for (const row of rows) {
          const d = Math.abs(row.midY - centerY);
          if (d < bestRowDist) {
            bestRowDist = d;
            closestRow = row;
          }
        }

        // Scroll position within that row's vertical band selects the column within the row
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
  }, [currentIndex, safePage, onScrollCurrentIndex]);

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

    const thumbDrawingId =
      item.itemType === 'drawing' ? item.id : item.coverDrawingId ?? null;
    const thumbDrawing = thumbDrawingId ? drawingById.get(thumbDrawingId) : undefined;
    const previewUrl = thumbDrawing ? getPreview500Url(thumbDrawing, meta) : null;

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
          if (didLongHold.current) {
            didLongHold.current = false;
            return;
          }
          onClickItem(globalIdx, e);
        }}
        className={`w-[150px] flex flex-col items-center cursor-pointer select-none ${outlineClass}`}
      >
        <ThumbTile
          drawingId={thumbDrawingId}
          preview500Url={previewUrl}
          alt={item.label || item.drawing?.originalFilename || item.id}
          fit="contain"
          emptyLabel={item.label || item.drawing?.originalFilename || ''}
          className="w-[150px] h-[150px]"
        />
        {item.itemType !== 'drawing' && (
          <div className="mt-1 w-full text-center text-xs truncate">
            {item.label}
            <span className="ml-1 text-[var(--muted)]">({item.itemType})</span>
          </div>
        )}
      </div>
    );
  };

  // Partition items for Trash or Original directory grouping while preserving exact global indices
  const isTrash = activeCategory.kind === 'trash';

  const renderedContent = useMemo(() => {
    if (isTrash) {
      const groups: Array<{ title: string; entries: Array<{ item: MiddleRenderItem; globalIdx: number }> }> = [
        { title: 'collections', entries: [] },
        { title: 'tags', entries: [] },
        { title: 'images', entries: [] },
      ];
      pageItems.forEach((item, localIdx) => {
        const globalIdx = pageStart + localIdx;
        if (item.itemType === 'collection') groups[0].entries.push({ item, globalIdx });
        else if (item.itemType === 'tag') groups[1].entries.push({ item, globalIdx });
        else groups[2].entries.push({ item, globalIdx });
      });

      return (
        <div className="space-y-8">
          {groups.map(
            (g) =>
              g.entries.length > 0 && (
                <section key={g.title} className="space-y-3">
                  <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1">
                    {g.title} ({g.entries.length})
                  </div>
                  <div className="flex flex-wrap gap-4">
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
      pageItems.forEach((item, localIdx) => {
        const globalIdx = pageStart + localIdx;
        const dir = item.directoryPath || '/';
        const last = dirGroups[dirGroups.length - 1];
        if (last && last.dir === dir) {
          last.entries.push({ item, globalIdx });
        } else {
          dirGroups.push({ dir, entries: [{ item, globalIdx }] });
        }
      });

      return (
        <div className="space-y-6">
          {dirGroups.map((group, gIdx) => (
            <div key={`${group.dir}_${gIdx}`} className="space-y-3">
              <div className="text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 break-all">
                {group.dir}
              </div>
              <div className="flex flex-wrap gap-4">
                {group.entries.map(({ item, globalIdx }) => renderTile(item, globalIdx))}
              </div>
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className="flex flex-wrap gap-4">
        {pageItems.map((item, localIdx) => renderTile(item, pageStart + localIdx))}
      </div>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageItems, pageStart, isTrash, isLockedOriginal, currentIndex, selectedKeys, meta, coverSeed]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg)] text-[var(--fg)]">
      {/* Compact minimal context strip */}
      <div className="shrink-0 px-4 py-1.5 flex items-center justify-between gap-4 border-b border-[var(--border)] text-xs text-[var(--muted)]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[var(--fg)] font-medium truncate">{categoryTitle}</span>
          <span className="font-mono tabular-nums">{items.length}</span>
          {isLockedOriginal && <span className="font-mono">locked</span>}
          {selectedKeys.size > 1 && (
            <span className="font-mono tabular-nums text-[var(--fg)]">
              {selectedKeys.size} selected
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {activeCategory.kind === 'all' && onReshuffleAll && (
            <button
              type="button"
              onClick={onReshuffleAll}
              className="hover:text-[var(--fg)] hover:underline cursor-pointer"
            >
              reshuffle
            </button>
          )}
          {isTrash && onEmptyTrash && items.length > 0 && (
            confirmEmpty ? (
              <span className="flex items-center gap-2 text-[var(--fg)]">
                <span>permanently delete all?</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmEmpty(false);
                    onEmptyTrash();
                  }}
                  className="underline font-semibold cursor-pointer"
                >
                  confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEmpty(false)}
                  className="text-[var(--muted)] hover:underline cursor-pointer"
                >
                  cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEmpty(true)}
                className="hover:text-[var(--fg)] hover:underline cursor-pointer"
              >
                empty trash
              </button>
            )
          )}
          {items.length > 50 && (
            <div className="flex items-center gap-2 font-mono tabular-nums">
              <select
                aria-label="Items per page"
                value={pageSize}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
                className="bg-transparent border border-[var(--border)] px-1 py-0.5 text-xs text-[var(--fg)] cursor-pointer"
              >
                <option value={150}>150/pg</option>
                <option value={200}>200/pg</option>
                <option value={250}>250/pg</option>
              </select>
              {totalPages > 1 && (
                <>
                  <button
                    type="button"
                    disabled={safePage === 0}
                    onClick={() => onPageChange(safePage - 1)}
                    className="disabled:opacity-30 hover:underline cursor-pointer"
                  >
                    prev
                  </button>
                  <span>
                    {safePage + 1}/{totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages - 1}
                    onClick={() => onPageChange(safePage + 1)}
                    className="disabled:opacity-30 hover:underline cursor-pointer"
                  >
                    next
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main scrollable Middle View grid with generous top/bottom vertical centering margins */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6">
        <div ref={gridRef} className="max-w-[1400px] mx-auto pt-[44vh] pb-[48vh]">
          {/* Pre-first ('before' item 0) sentinel reachable via scroll and keyboard nav */}
          {safePage === 0 && (
            <div
              ref={sentinelRef}
              onClick={() => onScrollCurrentIndex(-1)}
              className={`mb-5 h-7 flex items-center justify-center text-[11px] font-mono text-[var(--muted)] cursor-pointer transition-opacity ${
                currentIndex === -1
                  ? 'outline-current opacity-100 text-[var(--fg)]'
                  : 'opacity-40 hover:opacity-80 border-b border-dashed border-[var(--border)]'
              }`}
            >
              before first item
            </div>
          )}

          {items.length === 0 ? (
            <div className="py-12 text-center text-sm text-[var(--muted)]">
              empty
            </div>
          ) : (
            renderedContent
          )}

          {/* Permanently Deleted residual cache section at bottom of Trash */}
          {isTrash && permanentlyDeleted.length > 0 && (
            <section className="mt-16 pt-6 border-t border-[var(--border)] space-y-3">
              <div className="text-xs font-mono text-[var(--muted)]">
                permanently deleted (cached locally — removed automatically on 404)
              </div>
              <div className="flex flex-wrap gap-4 opacity-65">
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

      {/* Middle View 'n' Create Collection/Tag from selection popup */}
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
              <span className="font-mono text-[var(--muted)]">
                {Math.max(1, selectedKeys.size)} item(s)
              </span>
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
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const title = (e.currentTarget.textContent || '').trim();
                  if (title) onCommitMiddleCreate(createKind, title);
                  else onCancelMiddleCreate();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelMiddleCreate();
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  setCreateKind((k) => (k === 'collection' ? 'tag' : 'collection'));
                }
              }}
            />

            <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Enter to create &amp; open · Tab to switch · Esc to cancel</span>
            </div>
          </div>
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

  // Group by type (collections -> tags -> images), within type by last added (trashedAt desc)
  const typeRank = { collection: 0, tag: 1, drawing: 2 };
  entries.sort((a, b) => {
    if (typeRank[a.entryType] !== typeRank[b.entryType]) {
      return typeRank[a.entryType] - typeRank[b.entryType];
    }
    return b.trashedAt - a.trashedAt;
  });

  const allDrawingIds = drawings.map((d) => d.id);

  return entries.map((entry) => {
    if (entry.entryType === 'collection') {
      return {
        key: `collection:${entry.id}`,
        itemType: 'collection',
        id: entry.id,
        collection: entry.collection,
        label: entry.collection.name,
        coverDrawingId: pickRandomCoverId(
          entry.collection.drawingIds,
          `trash_col_${entry.id}_${coverSeed}`,
        ),
      };
    }
    if (entry.entryType === 'tag') {
      const taggedIds = drawings
        .filter((d) => d.tagIds.includes(entry.id))
        .map((d) => d.id);
      return {
        key: `tag:${entry.id}`,
        itemType: 'tag',
        id: entry.id,
        tag: entry.tag,
        label: entry.tag.name,
        coverDrawingId: pickRandomCoverId(
          taggedIds.length ? taggedIds : allDrawingIds,
          `trash_tag_${entry.id}_${coverSeed}`,
        ),
      };
    }
    return {
      key: `drawing:${entry.id}`,
      itemType: 'drawing',
      id: entry.id,
      drawing: entry.drawing,
      directoryPath: entry.drawing.directoryPath,
    };
  });
}
