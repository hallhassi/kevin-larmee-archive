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

const TILE_W = 150;
const TILE_H = 150;
const TILE_GAP = 16;
const TILE_STRIDE = TILE_W + TILE_GAP; // 166
const DIR_HEADER_H = 28;
const DIR_HEADER_GAP = 12; // space-y-3
const DIR_GROUP_GAP = 24; // space-y-6
const VIRTUAL_OVERSCAN_PX = 1600;
const SCROLL_BUCKET_PX = 200;

type VirtualHeaderRow = {
  kind: 'header';
  key: string;
  label: string;
  top: number;
  height: number;
};

type VirtualTileRow = {
  kind: 'tiles';
  key: string;
  top: number;
  height: number;
  indices: number[];
};

type VirtualRow = VirtualHeaderRow | VirtualTileRow;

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
  const virtualContainerRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const suppressScrollUntil = useRef<number>(0);
  const mountedAtRef = useRef<number>(Date.now());

  const isTrash = !isTopLevel && activeCategory.kind === 'trash';
  const isVirtualized = !isTopLevel && !isTrash;

  // Only unlocked Middle View collections and tags allow scrolling slightly above row 0 to paste at index 0
  const canPrepend =
    !isTopLevel && !isLockedOriginal && activeCategory.kind !== 'trash';

  // Measured grid width & viewport height for exact full-height row virtualization
  const [gridWidth, setGridWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 1024;
    const pad = window.innerWidth >= 768 ? 48 : 16;
    return Math.min(1400, Math.max(150, window.innerWidth - pad));
  });
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window === 'undefined' ? 900 : window.innerHeight,
  );
  const [windowScrollTop, setWindowScrollTop] = useState<number>(0);

  // Measure gridRef & scrollRef synchronously on mount and keep updated on resize
  useLayoutEffect(() => {
    const g = gridRef.current;
    const s = scrollRef.current;
    if (g && g.clientWidth > 0) setGridWidth(g.clientWidth);
    if (s && s.clientHeight > 0) setViewportHeight(s.clientHeight);
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const g = gridRef.current;
    const s = scrollRef.current;
    const ro = new ResizeObserver(() => {
      if (g && g.clientWidth > 0) {
        setGridWidth((prev) => (Math.abs(prev - g.clientWidth) >= 2 ? g.clientWidth : prev));
      }
      if (s && s.clientHeight > 0) {
        setViewportHeight((prev) => (Math.abs(prev - s.clientHeight) >= 2 ? s.clientHeight : prev));
      }
    });
    if (g) ro.observe(g);
    if (s) ro.observe(s);
    return () => ro.disconnect();
  }, []);

  const cols = Math.max(1, Math.floor((gridWidth + TILE_GAP) / TILE_STRIDE));

  // Precompute exact full-height virtual rows for Middle View (collections, original, tags)
  const virtualLayout = useMemo(() => {
    if (!isVirtualized || items.length === 0) {
      return {
        allRows: [] as VirtualRow[],
        tileRows: [] as VirtualTileRow[],
        itemToTileRowIdx: new Map<number, number>(),
        totalHeight: 0,
      };
    }

    const allRows: VirtualRow[] = [];
    const tileRows: VirtualTileRow[] = [];
    const itemToTileRowIdx = new Map<number, number>();
    let y = 0;

    if (isLockedOriginal) {
      const dirGroups: Array<{ dir: string; indices: number[] }> = [];
      for (let i = 0; i < items.length; i++) {
        const dir = items[i].directoryPath || '/';
        const last = dirGroups[dirGroups.length - 1];
        if (last && last.dir === dir) {
          last.indices.push(i);
        } else {
          dirGroups.push({ dir, indices: [i] });
        }
      }

      for (let gIdx = 0; gIdx < dirGroups.length; gIdx++) {
        const group = dirGroups[gIdx];
        if (gIdx > 0) y += DIR_GROUP_GAP;
        allRows.push({
          kind: 'header',
          key: `hdr_${gIdx}_${group.dir}`,
          label: group.dir,
          top: y,
          height: DIR_HEADER_H,
        });
        y += DIR_HEADER_H + DIR_HEADER_GAP;

        for (let start = 0; start < group.indices.length; start += cols) {
          if (start > 0) y += TILE_GAP;
          const chunk = group.indices.slice(start, start + cols);
          const tileRowIdx = tileRows.length;
          const row: VirtualTileRow = {
            kind: 'tiles',
            key: `t_${gIdx}_${start}`,
            top: y,
            height: TILE_H,
            indices: chunk,
          };
          allRows.push(row);
          tileRows.push(row);
          for (const idx of chunk) itemToTileRowIdx.set(idx, tileRowIdx);
          y += TILE_H;
        }
      }
    } else {
      for (let start = 0; start < items.length; start += cols) {
        if (start > 0) y += TILE_GAP;
        const chunk: number[] = [];
        const end = Math.min(items.length, start + cols);
        for (let i = start; i < end; i++) chunk.push(i);
        const tileRowIdx = tileRows.length;
        const row: VirtualTileRow = {
          kind: 'tiles',
          key: `t_${start}`,
          top: y,
          height: TILE_H,
          indices: chunk,
        };
        allRows.push(row);
        tileRows.push(row);
        for (const idx of chunk) itemToTileRowIdx.set(idx, tileRowIdx);
        y += TILE_H;
      }
    }

    return { allRows, tileRows, itemToTileRowIdx, totalHeight: y };
  }, [isVirtualized, items, isLockedOriginal, cols]);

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

  useEffect(() => {
    setConfirmEmpty(false);
  }, [isTopLevel, activeCategory.kind, activeCategory.id]);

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
      return Math.max(1, Math.floor((w + TILE_GAP) / TILE_STRIDE));
    });
  }, [registerMeasureCols]);

  // Row stepping for u/i/ArrowUp/ArrowDown — O(1) on virtualized Middle View, DOM-aware on Top/Trash
  useEffect(() => {
    registerStepRow((fromIndex, delta, desiredColX) => {
      if (isVirtualized) {
        const { tileRows, itemToTileRowIdx } = virtualLayout;
        if (tileRows.length === 0) return { nextIndex: fromIndex, colX: desiredColX };

        if (fromIndex === -1) {
          if (delta < 0) return { nextIndex: -1, colX: desiredColX };
          const firstRow = tileRows[0];
          const col =
            desiredColX !== null
              ? Math.max(0, Math.min(firstRow.indices.length - 1, Math.round(desiredColX)))
              : 0;
          return { nextIndex: firstRow.indices[col], colX: col };
        }

        const curRowIdx = itemToTileRowIdx.get(fromIndex);
        if (curRowIdx === undefined) {
          return { nextIndex: fromIndex + delta * cols, colX: desiredColX };
        }

        const curRow = tileRows[curRowIdx];
        const curCol = Math.max(0, curRow.indices.indexOf(fromIndex));
        const targetCol = desiredColX !== null ? Math.round(desiredColX) : curCol;
        const nextRowIdx = curRowIdx + delta;

        if (nextRowIdx < 0) {
          return { nextIndex: canPrepend ? -1 : fromIndex, colX: targetCol };
        }
        if (nextRowIdx >= tileRows.length) {
          return { nextIndex: fromIndex, colX: targetCol };
        }

        const targetRow = tileRows[nextRowIdx];
        const clampedCol = Math.max(0, Math.min(targetRow.indices.length - 1, targetCol));
        return { nextIndex: targetRow.indices[clampedCol], colX: targetCol };
      }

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
        return { nextIndex: fromIndex + delta * cols, colX: desiredColX };
      }

      const targetX = desiredColX ?? curTile.midX;
      const nextRowIdx = curRowIdx + delta;

      if (nextRowIdx < 0) {
        return { nextIndex: canPrepend ? -1 : fromIndex, colX: targetX };
      }

      if (nextRowIdx >= rows.length) {
        return { nextIndex: fromIndex, colX: targetX };
      }

      const targetRow = rows[nextRowIdx];
      const best = targetRow.tiles.reduce((b, cand) =>
        Math.abs(cand.midX - targetX) < Math.abs(b.midX - targetX) ? cand : b,
      );
      return { nextIndex: best.idx, colX: targetX };
    });
  }, [registerStepRow, isVirtualized, virtualLayout, cols, canPrepend]);

  // Tracks the visual row currently locked for horizontal (j/k) navigation without vertical scroll
  const activeRowIndicesRef = useRef<number[] | null>(null);

  const getVirtualContentOffsetTop = useCallback((): number => {
    const container = scrollRef.current;
    const vEl = virtualContainerRef.current;
    if (!container || !vEl) {
      const h = container?.clientHeight ?? viewportHeight;
      return isLockedOriginal ? h * 0.5 - 115 : h * 0.5 - 75;
    }
    const cRect = container.getBoundingClientRect();
    const vRect = vEl.getBoundingClientRect();
    return container.scrollTop + (vRect.top - cRect.top);
  }, [isLockedOriginal, viewportHeight]);

  const scrollToIndexInstant = useCallback(
    (globalIndex: number, mode: 'return' | 'navigate' = 'navigate') => {
      const container = scrollRef.current;
      if (!container) return;

      if (globalIndex === -1) {
        activeRowIndicesRef.current = null;
        suppressScrollUntil.current = Date.now() + 160;
        container.scrollTop = 0;
        setWindowScrollTop(0);
        return;
      }

      if (isVirtualized) {
        const { tileRows, itemToTileRowIdx } = virtualLayout;
        const rowIdx = itemToTileRowIdx.get(globalIndex);
        if (rowIdx === undefined) return;
        const row = tileRows[rowIdx];

        if (mode === 'navigate' && activeRowIndicesRef.current?.includes(globalIndex)) {
          return;
        }

        activeRowIndicesRef.current = row.indices;
        suppressScrollUntil.current = Date.now() + 160;

        const contentOffsetTop = getVirtualContentOffsetTop();
        const clampedTop =
          rowIdx === 0
            ? 0
            : Math.max(0, contentOffsetTop + row.top + row.height / 2 - container.clientHeight / 2);
        container.scrollTop = clampedTop;
        setWindowScrollTop(Math.floor(clampedTop / SCROLL_BUCKET_PX) * SCROLL_BUCKET_PX);
        return;
      }

      const cRect = container.getBoundingClientRect();
      const targetEl = tileRefs.current.get(globalIndex);
      if (!targetEl) return;

      const tRect = targetEl.getBoundingClientRect();
      const tMidY = tRect.top + tRect.height / 2;

      const rowIndices: number[] = [];
      let rowTop = tRect.top;
      let rowBottom = tRect.bottom;
      let hasRowAbove = false;
      const entries = Array.from(tileRefs.current.entries()).sort((a, b) => a[0] - b[0]);
      for (const [idx, el] of entries) {
        const r = el.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        if (midY < tMidY - 40) {
          hasRowAbove = true;
        } else if (Math.abs(midY - tMidY) < 40) {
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

      if (!hasRowAbove) {
        container.scrollTop = 0;
      } else {
        const rowMidY = (rowTop + rowBottom) / 2;
        const targetTop = container.scrollTop + (rowMidY - cRect.top) - cRect.height / 2;
        container.scrollTop = Math.max(0, targetTop);
      }
    },
    [isVirtualized, virtualLayout, getVirtualContentOffsetTop],
  );

  // Register programmatic scroll-to-index (including -1 sentinel in Middle View)
  useEffect(() => {
    registerScrollToIndex((idx: number) => scrollToIndexInstant(idx, 'navigate'));
  }, [registerScrollToIndex, scrollToIndexInstant]);

  // Synchronously position scroll on mount to exact current item (also re-centers once gridWidth settles on first mount)
  const initialMountIndexRef = useRef(currentIndex);
  const hasUserScrolledRef = useRef(false);
  useLayoutEffect(() => {
    if (!hasUserScrolledRef.current) {
      scrollToIndexInstant(initialMountIndexRef.current, 'return');
    }
  }, [scrollToIndexInstant]);

  // Scroll-driven current detection (O(log R) binary search for virtualized Middle View)
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    let rafId = 0;

    const handleScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;

        if (isVirtualized) {
          const nextBucket = Math.floor(container.scrollTop / SCROLL_BUCKET_PX) * SCROLL_BUCKET_PX;
          setWindowScrollTop((prev) => (prev === nextBucket ? prev : nextBucket));
        }

        if (Date.now() < suppressScrollUntil.current) return;
        hasUserScrolledRef.current = true;

        if (isVirtualized) {
          const { tileRows } = virtualLayout;
          if (tileRows.length === 0) return;

          const contentOffsetTop = getVirtualContentOffsetTop();
          const relCenterY = container.scrollTop + container.clientHeight / 2 - contentOffsetTop;
          const firstRow = tileRows[0];
          const firstRowMidY = firstRow.top + firstRow.height / 2;

          // Upper limit of scroll always makes the 1st item current
          if (container.scrollTop <= 2 || relCenterY <= firstRowMidY) {
            activeRowIndicesRef.current = firstRow.indices;
            const targetIndex = firstRow.indices[0];
            if (targetIndex !== currentIndex) {
              onScrollCurrentIndex(targetIndex);
            }
            return;
          }

          // Binary search for the largest tile row whose vertical midpoint is <= relCenterY
          let lo = 0;
          let hi = tileRows.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            const rowMidY = tileRows[mid].top + tileRows[mid].height / 2;
            if (rowMidY <= relCenterY) lo = mid;
            else hi = mid - 1;
          }

          const activeRow = tileRows[lo];
          const bandStart = activeRow.top + activeRow.height / 2;
          const bandHeight =
            lo < tileRows.length - 1
              ? Math.max(1, tileRows[lo + 1].top + tileRows[lo + 1].height / 2 - bandStart)
              : Math.max(1, activeRow.height / 2);

          activeRowIndicesRef.current = activeRow.indices;
          const progress = Math.min(0.999, Math.max(0, (relCenterY - bandStart) / bandHeight));
          const colIdx = Math.floor(progress * activeRow.indices.length);
          const targetIndex = activeRow.indices[colIdx] ?? activeRow.indices[0];

          if (targetIndex !== currentIndex) {
            onScrollCurrentIndex(targetIndex);
          }
          return;
        }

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
        rows.sort((a, b) => a.midY - b.midY);

        // Upper limit of scroll always makes the 1st item current
        if (container.scrollTop <= 2 || centerY <= rows[0].midY) {
          activeRowIndicesRef.current = rows[0].indices;
          const targetIndex = rows[0].indices[0];
          if (targetIndex !== currentIndex) {
            onScrollCurrentIndex(targetIndex);
          }
          return;
        }

        let activeRowIdx = 0;
        for (let r = 0; r < rows.length; r++) {
          if (rows[r].midY <= centerY) activeRowIdx = r;
          else break;
        }
        const activeRow = rows[activeRowIdx];
        const bandStart = activeRow.midY;
        const bandHeight =
          activeRowIdx < rows.length - 1
            ? Math.max(1, rows[activeRowIdx + 1].midY - bandStart)
            : Math.max(1, activeRow.bottom - bandStart);

        activeRowIndicesRef.current = activeRow.indices;
        const progress = Math.min(0.999, Math.max(0, (centerY - bandStart) / bandHeight));
        const colIdx = Math.floor(progress * activeRow.indices.length);
        const targetIndex = activeRow.indices[colIdx] ?? activeRow.indices[0];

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
  }, [isVirtualized, virtualLayout, getVirtualContentOffsetTop, currentIndex, onScrollCurrentIndex]);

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

  const renderedContent = useMemo(() => {
    if (isTopLevel) {
      const collectionEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const tagEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const trashEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];
      const toolEntries: Array<{ item: MiddleRenderItem; globalIdx: number }> = [];

      items.forEach((item, idx) => {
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
      items.forEach((item, idx) => {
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

    // Full-height virtualized Middle View (collections, locked original, tags)
    const topPadApprox = isLockedOriginal ? viewportHeight * 0.5 - 115 : viewportHeight * 0.5 - 75;
    const visStartY = windowScrollTop - topPadApprox - VIRTUAL_OVERSCAN_PX;
    const visEndY = windowScrollTop - topPadApprox + viewportHeight + VIRTUAL_OVERSCAN_PX;

    const curTileRowIdx =
      currentIndex >= 0 ? virtualLayout.itemToTileRowIdx.get(currentIndex) : undefined;
    const curRowTop =
      curTileRowIdx !== undefined ? virtualLayout.tileRows[curTileRowIdx]?.top ?? null : null;
    const curStartY = curRowTop !== null ? curRowTop - 400 : Number.POSITIVE_INFINITY;
    const curEndY = curRowTop !== null ? curRowTop + 400 : Number.NEGATIVE_INFINITY;

    const rowsToRender: VirtualRow[] = [];
    for (const row of virtualLayout.allRows) {
      const rowBottom = row.top + row.height;
      const inViewportWindow = rowBottom >= visStartY && row.top <= visEndY;
      const inCurrentWindow = rowBottom >= curStartY && row.top <= curEndY;
      if (inViewportWindow || inCurrentWindow) {
        rowsToRender.push(row);
      }
    }

    return (
      <div
        ref={virtualContainerRef}
        className="relative w-full"
        style={{ height: `${virtualLayout.totalHeight}px` }}
      >
        {rowsToRender.map((row) =>
          row.kind === 'header' ? (
            <div
              key={row.key}
              style={{ transform: `translate3d(0, ${row.top}px, 0)`, height: `${row.height}px` }}
              className="absolute inset-x-0 top-0 flex items-end text-xs font-mono text-[var(--muted)] border-b border-[var(--border)] pb-1 text-center md:text-left"
            >
              <span className="w-full truncate">{row.label}</span>
            </div>
          ) : (
            <div
              key={row.key}
              style={{ transform: `translate3d(0, ${row.top}px, 0)`, height: `${row.height}px` }}
              className="absolute inset-x-0 top-0 flex justify-center md:justify-start gap-4"
            >
              {row.indices.map((globalIdx) => renderTile(items[globalIdx], globalIdx))}
            </div>
          ),
        )}
      </div>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isTopLevel,
    isTrash,
    items,
    virtualLayout,
    windowScrollTop,
    viewportHeight,
    isLockedOriginal,
    currentIndex,
    selectedKeys,
    meta,
    coverSeed,
    confirmEmpty,
  ]);

  const gridTopPadClass = isTopLevel
    ? 'pt-[calc(50dvh-118px)]'
    : isTrash
      ? items.length > 0 && onEmptyTrash
        ? items[0]?.itemType === 'drawing'
          ? 'pt-[calc(50dvh-156px)]'
          : 'pt-[calc(50dvh-166px)]'
        : items[0]?.itemType === 'drawing'
          ? 'pt-[calc(50dvh-108px)]'
          : 'pt-[calc(50dvh-118px)]'
      : isLockedOriginal
        ? 'pt-[calc(50dvh-115px)]'
        : 'pt-[calc(50dvh-75px)]';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg)] text-[var(--fg)]">
      {/* Main full-height grid: row 0 centered at exact 50dvh at scrollTop = 0 with zero extra top margin */}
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
          className={`max-w-[1400px] mx-auto pb-[50dvh] ${gridTopPadClass}`}
        >
          {items.length === 0 ? (
            <div className="py-16 text-center text-sm text-[var(--muted)]">
              empty
            </div>
          ) : (
            renderedContent
          )}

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
