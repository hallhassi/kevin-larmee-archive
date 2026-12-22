import { useEffect, useMemo, useRef } from 'react';
import { Eclipse } from 'lucide-react';
import { ThumbTile } from './ThumbTile';
import { getPreview500Url } from '../lib/r2Urls';
import { formatBytes, pickRandomCoverId, R2_FREE_TIER_BYTES } from '../lib/formatters';
import type {
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  CategoryRef,
  Drawing,
} from '../types/archive';

export interface TopGridItem {
  key: string;
  col: 0 | 1 | 2;
  row: number;
  category: CategoryRef;
  label: string;
  editable: boolean;
  locked?: boolean;
  coverDrawingId: string | null;
  count: number;
}

interface TopViewProps {
  drawings: Drawing[];
  collections: ArchiveCollection[];
  tags: ArchiveTag[];
  meta: ArchiveMeta | null;
  coverSeed: number;
  currentKey: string;
  selectedKeys: Set<string>;
  creatingKind: 'collection' | 'tag' | null;
  isDark: boolean;
  onCurrentKeyChange: (key: string, fromScroll: boolean) => void;
  onEnterCategory: (cat: CategoryRef) => void;
  onRenameCollection: (id: string, name: string) => void;
  onRenameTag: (id: string, name: string) => void;
  onCommitCreate: (kind: 'collection' | 'tag', name: string) => void;
  onCancelCreate: () => void;
  onOpenIngest: () => void;
  onOpenCloudflare: () => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
  registerScrollToKey: (fn: (key: string) => void) => void;
  onItemsComputed: (items: TopGridItem[]) => void;
}

export function TopView({
  drawings,
  collections,
  tags,
  meta,
  coverSeed,
  currentKey,
  selectedKeys,
  creatingKind,
  isDark,
  onCurrentKeyChange,
  onEnterCategory,
  onRenameCollection,
  onRenameTag,
  onCommitCreate,
  onCancelCreate,
  onOpenIngest,
  onOpenCloudflare,
  onToggleTheme,
  onSignOut,
  registerScrollToKey,
  onItemsComputed,
}: TopViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const createInputRef = useRef<HTMLDivElement | null>(null);
  const suppressScrollSyncUntil = useRef<number>(0);

  const drawingById = useMemo(() => new Map(drawings.map((d) => [d.id, d])), [drawings]);
  const activeDrawings = useMemo(() => drawings.filter((d) => !d.trashed), [drawings]);
  const trashedDrawings = useMemo(() => drawings.filter((d) => d.trashed), [drawings]);
  const activeCollections = useMemo(
    () =>
      collections
        .filter((c) => !c.trashed)
        .sort((a, b) => b.lastViewedAt - a.lastViewedAt),
    [collections],
  );
  const activeTags = useMemo(
    () =>
      tags
        .filter((t) => !t.trashed)
        .sort((a, b) => b.lastViewedAt - a.lastViewedAt),
    [tags],
  );
  const trashedCount =
    trashedDrawings.length +
    collections.filter((c) => c.trashed).length +
    tags.filter((t) => t.trashed).length;

  const totalImages = activeDrawings.length;
  const totalBytes = useMemo(
    () => drawings.reduce((sum, d) => sum + (d.sizeBytes || 0), 0),
    [drawings],
  );
  const overBudgetWarn = totalBytes > R2_FREE_TIER_BYTES * 0.9;

  // Build structured 3-column item list
  const gridItems = useMemo<TopGridItem[]>(() => {
    const items: TopGridItem[] = [];

    const allIds = activeDrawings.map((d) => d.id);
    items.push({
      key: 'all',
      col: 0,
      row: 0,
      category: { kind: 'all' },
      label: 'all',
      editable: false,
      coverDrawingId: pickRandomCoverId(allIds, `all_${coverSeed}`),
      count: allIds.length,
    });

    const trashIds = trashedDrawings.map((d) => d.id);
    items.push({
      key: 'trash',
      col: 0,
      row: 1,
      category: { kind: 'trash' },
      label: 'trash',
      editable: false,
      coverDrawingId: pickRandomCoverId(trashIds, `trash_${coverSeed}`),
      count: trashedCount,
    });

    activeCollections.forEach((col, idx) => {
      const memberIds = col.locked
        ? activeDrawings.map((d) => d.id)
        : col.drawingIds.filter((id) => {
            const d = drawingById.get(id);
            return d && !d.trashed;
          });
      items.push({
        key: `collection:${col.id}`,
        col: 1,
        row: idx,
        category: { kind: 'collection', id: col.id },
        label: col.name,
        editable: !col.locked,
        locked: col.locked,
        coverDrawingId: pickRandomCoverId(memberIds, `col_${col.id}_${coverSeed}`),
        count: memberIds.length,
      });
    });

    activeTags.forEach((tag, idx) => {
      const memberIds = activeDrawings
        .filter((d) => d.tagIds.includes(tag.id))
        .map((d) => d.id);
      items.push({
        key: `tag:${tag.id}`,
        col: 2,
        row: idx,
        category: { kind: 'tag', id: tag.id },
        label: tag.name,
        editable: true,
        coverDrawingId: pickRandomCoverId(memberIds, `tag_${tag.id}_${coverSeed}`),
        count: memberIds.length,
      });
    });

    return items;
  }, [activeDrawings, trashedDrawings, trashedCount, activeCollections, activeTags, drawingById, coverSeed]);

  useEffect(() => {
    onItemsComputed(gridItems);
  }, [gridItems, onItemsComputed]);

  // Register programmatic scroll-to-key for keyboard navigation
  useEffect(() => {
    registerScrollToKey((key: string) => {
      const container = scrollRef.current;
      const el = itemRefs.current.get(key);
      if (!container || !el) return;
      suppressScrollSyncUntil.current = Date.now() + 260;
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const targetLeft =
        container.scrollLeft + (eRect.left - cRect.left) - cRect.width / 2 + eRect.width / 2;
      const targetTop =
        container.scrollTop + (eRect.top - cRect.top) - cRect.height / 2 + eRect.height / 2;
      container.scrollTo({
        left: Math.max(0, targetLeft),
        top: Math.max(0, targetTop),
        behavior: 'smooth',
      });
    });
  }, [registerScrollToKey]);

  // Center initial current item on mount
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const container = scrollRef.current;
      const el = itemRefs.current.get(currentKey);
      if (!container || !el) return;
      suppressScrollSyncUntil.current = Date.now() + 180;
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const targetLeft =
        container.scrollLeft + (eRect.left - cRect.left) - cRect.width / 2 + eRect.width / 2;
      const targetTop =
        container.scrollTop + (eRect.top - cRect.top) - cRect.height / 2 + eRect.height / 2;
      container.scrollTo({
        left: Math.max(0, targetLeft),
        top: Math.max(0, targetTop),
        behavior: 'auto',
      });
    }, 30);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autofocus contenteditable when 'n' triggers inline creation
  useEffect(() => {
    if (creatingKind && createInputRef.current) {
      createInputRef.current.textContent = '';
      createInputRef.current.focus();
    }
  }, [creatingKind]);

  // Scroll-driven current detection (horizontal + vertical distance to viewport center)
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    let rafId = 0;

    const handleScroll = () => {
      if (Date.now() < suppressScrollSyncUntil.current) return;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const cRect = container.getBoundingClientRect();
        const cx = cRect.left + cRect.width / 2;
        const cy = cRect.top + cRect.height / 2;
        let bestKey: string | null = null;
        let bestDist = Infinity;

        for (const [key, el] of itemRefs.current.entries()) {
          const r = el.getBoundingClientRect();
          const ex = r.left + r.width / 2;
          const ey = r.top + r.height / 2;
          const dist = Math.hypot(ex - cx, ey - cy);
          if (dist < bestDist) {
            bestDist = dist;
            bestKey = key;
          }
        }
        if (bestKey && bestKey !== currentKey) {
          onCurrentKeyChange(bestKey, true);
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [currentKey, onCurrentKeyChange]);

  const setItemEl = (key: string) => (el: HTMLDivElement | null) => {
    if (el) itemRefs.current.set(key, el);
    else itemRefs.current.delete(key);
  };

  const getOutlineClass = (key: string) => {
    const isCur = currentKey === key;
    const isSel = selectedKeys.has(key);
    if (isCur && isSel && selectedKeys.size > 1) return 'outline-current-selected';
    if (isCur) return 'outline-current';
    if (isSel) return 'outline-selected';
    return '';
  };

  const col0Items = gridItems.filter((i) => i.col === 0);
  const col1Items = gridItems.filter((i) => i.col === 1);
  const col2Items = gridItems.filter((i) => i.col === 2);

  const previewUrlFor = (id: string | null) => {
    if (!id) return null;
    const d = drawingById.get(id);
    return d ? getPreview500Url(d, meta) : null;
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden">
      {/* Compact Top Index Header: storage count/size + archive utilities + Eclipse */}
      <header className="shrink-0 h-11 px-4 flex items-center justify-between gap-4 border-b border-[var(--border)] text-xs select-none">
        <div className="flex items-center gap-3 tabular-nums font-mono whitespace-nowrap overflow-hidden">
          <span>{totalImages.toLocaleString()} images</span>
          <span className="text-[var(--muted)]">·</span>
          <span className={overBudgetWarn ? 'font-bold underline' : 'text-[var(--muted)]'}>
            {formatBytes(totalBytes)} / 10 GB R2
          </span>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <button
            type="button"
            onClick={onOpenIngest}
            className="hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
          >
            import &amp; ai
          </button>
          <button
            type="button"
            onClick={onOpenCloudflare}
            className="hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
          >
            cloudflare r2
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="text-[var(--muted)] hover:text-[var(--fg)] hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
          >
            sign out
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle light and dark theme"
            className="p-1 hover:bg-[var(--surface)] cursor-pointer"
          >
            <Eclipse size={16} />
          </button>
        </div>
      </header>

      {/* Scrollable 3-column 5:3:3 asymmetric rounded sans-serif canvas with center margins */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto"
      >
        <div className="min-w-[980px] w-[1120px] max-w-none mx-auto px-[28vw] py-[34vh]">
          <div className="grid grid-cols-[5fr_3fr_3fr] gap-8 items-start">
            {/* Column 1 (5fr): 'all' (4:3, h1 bold) + 'trash' (1/3 height of all -> 4:1, h2 bold) */}
            <div className="flex flex-col gap-5">
              {col0Items.map((item) => {
                const isAll = item.key === 'all';
                return (
                  <div
                    key={item.key}
                    ref={setItemEl(item.key)}
                    data-zoom-target="true"
                    data-zoom-kind={item.category.kind}
                    data-zoom-id=""
                    onClick={() => onEnterCategory(item.category)}
                    className={`relative rounded-2xl overflow-hidden cursor-pointer group ${
                      isAll ? 'aspect-[4/3]' : 'aspect-[4/1]'
                    } ${getOutlineClass(item.key)}`}
                  >
                    <ThumbTile
                      drawingId={item.coverDrawingId}
                      preview500Url={previewUrlFor(item.coverDrawingId)}
                      alt={item.label}
                      fit="cover"
                      emptyLabel={item.label}
                      className="w-full h-full"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent flex items-end justify-between p-4">
                      {isAll ? (
                        <h1 className="text-4xl font-bold tracking-tight text-white leading-none">
                          {item.label}
                        </h1>
                      ) : (
                        <h2 className="text-2xl font-bold tracking-tight text-white leading-none">
                          {item.label}
                        </h2>
                      )}
                      <span className="text-xs font-mono tabular-nums text-white/85">
                        {item.count}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Column 2 (3fr): modest bold 'collections' label + 5:4 landscape cover cards with larger lighter titles below */}
            <div className="flex flex-col gap-5">
              <div className="text-xs font-bold text-[var(--muted)] px-0.5">collections</div>

              {creatingKind === 'collection' && (
                <div className="flex flex-col gap-2 outline-current rounded-xl p-1">
                  <div className="aspect-[5/4] rounded-xl bg-[var(--surface)] flex items-center justify-center text-xs text-[var(--muted)]">
                    new collection
                  </div>
                  <div
                    ref={createInputRef}
                    contentEditable
                    suppressContentEditableWarning
                    role="textbox"
                    aria-label="New collection name"
                    className="text-lg font-normal leading-snug px-1 min-h-[1.5rem]"
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const text = (e.currentTarget.textContent || '').trim();
                        if (text) onCommitCreate('collection', text);
                        else onCancelCreate();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        onCancelCreate();
                      }
                    }}
                    onBlur={(e) => {
                      const text = (e.currentTarget.textContent || '').trim();
                      if (text) onCommitCreate('collection', text);
                      else onCancelCreate();
                    }}
                  />
                </div>
              )}

              {col1Items.map((item) => (
                <div
                  key={item.key}
                  ref={setItemEl(item.key)}
                  data-zoom-target="true"
                  data-zoom-kind="collection"
                  data-zoom-id={item.category.id || ''}
                  onClick={() => onEnterCategory(item.category)}
                  className={`flex flex-col gap-2 rounded-xl cursor-pointer ${getOutlineClass(item.key)}`}
                >
                  <ThumbTile
                    drawingId={item.coverDrawingId}
                    preview500Url={previewUrlFor(item.coverDrawingId)}
                    alt={item.label}
                    fit="cover"
                    emptyLabel={item.label}
                    className="w-full aspect-[5/4] rounded-xl"
                  />
                  <div className="flex items-baseline justify-between gap-2 px-0.5">
                    {item.editable ? (
                      <div
                        contentEditable
                        suppressContentEditableWarning
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.currentTarget.blur();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.currentTarget.textContent = item.label;
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={(e) => {
                          const next = (e.currentTarget.textContent || '').trim();
                          if (next && next !== item.label && item.category.id) {
                            onRenameCollection(item.category.id, next);
                          } else {
                            e.currentTarget.textContent = item.label;
                          }
                        }}
                        className="text-lg font-normal leading-snug truncate"
                      >
                        {item.label}
                      </div>
                    ) : (
                      <div className="text-lg font-normal leading-snug truncate">
                        {item.label}
                        {item.locked && (
                          <span className="ml-1.5 text-xs text-[var(--muted)]">locked</span>
                        )}
                      </div>
                    )}
                    <span className="text-xs font-mono tabular-nums text-[var(--muted)] shrink-0">
                      {item.count}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Column 3 (3fr): modest bold 'tags' label + ~4:1 cards (left square cover + right larger lighter name) */}
            <div className="flex flex-col gap-3">
              <div className="text-xs font-bold text-[var(--muted)] px-0.5">tags</div>

              {creatingKind === 'tag' && (
                <div className="aspect-[4/1] rounded-xl bg-[var(--surface)] flex items-center gap-3 overflow-hidden outline-current pr-3">
                  <div className="h-full aspect-square bg-[var(--border)] shrink-0" />
                  <div
                    ref={createInputRef}
                    contentEditable
                    suppressContentEditableWarning
                    role="textbox"
                    aria-label="New tag name"
                    className="text-lg font-normal leading-snug flex-1 min-w-0"
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const text = (e.currentTarget.textContent || '').trim();
                        if (text) onCommitCreate('tag', text);
                        else onCancelCreate();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        onCancelCreate();
                      }
                    }}
                    onBlur={(e) => {
                      const text = (e.currentTarget.textContent || '').trim();
                      if (text) onCommitCreate('tag', text);
                      else onCancelCreate();
                    }}
                  />
                </div>
              )}

              {col2Items.map((item) => (
                <div
                  key={item.key}
                  ref={setItemEl(item.key)}
                  data-zoom-target="true"
                  data-zoom-kind="tag"
                  data-zoom-id={item.category.id || ''}
                  onClick={() => onEnterCategory(item.category)}
                  className={`aspect-[4/1] rounded-xl bg-[var(--surface)] flex items-center gap-3 overflow-hidden cursor-pointer pr-3 ${getOutlineClass(item.key)}`}
                >
                  <ThumbTile
                    drawingId={item.coverDrawingId}
                    preview500Url={previewUrlFor(item.coverDrawingId)}
                    alt={item.label}
                    fit="cover"
                    emptyLabel=""
                    className="h-full aspect-square shrink-0"
                  />
                  <div
                    contentEditable
                    suppressContentEditableWarning
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.currentTarget.textContent = item.label;
                        e.currentTarget.blur();
                      }
                    }}
                    onBlur={(e) => {
                      const next = (e.currentTarget.textContent || '').trim();
                      if (next && next !== item.label && item.category.id) {
                        onRenameTag(item.category.id, next);
                      } else {
                        e.currentTarget.textContent = item.label;
                      }
                    }}
                    className="text-lg font-normal leading-snug truncate flex-1 min-w-0"
                  >
                    {item.label}
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[var(--muted)] shrink-0">
                    {item.count}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
