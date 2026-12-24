import { useEffect, useRef, useState } from 'react';
import {
  Download,
  Eclipse,
  House,
  Menu,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import type { ArchiveCollection, ArchiveTag, CategoryRef, ViewLevel } from '../types/archive';

interface TopBarProps {
  viewLevel: ViewLevel;
  activeCategory: CategoryRef;
  collections: ArchiveCollection[];
  tags: ArchiveTag[];
  selectedCount: number;
  isDark: boolean;
  isSignedIn: boolean;
  isOwner: boolean;
  canEdit: boolean;
  shiftLeftForMobileViewKey?: boolean;
  onGoTop: () => void;
  onSelectOriginal: () => void;
  onSelectCategory: (cat: CategoryRef) => void;
  onCreateCategory: (kind: 'collection' | 'tag') => void;
  onRenameCategory: (kind: 'collection' | 'tag', id: string, currentName: string) => void;
  onDownloadSelected: () => void;
  onToggleTheme: () => void;
  onOpenIngest: () => void;
  onOpenCloudflare: () => void;
  onOpenApprovedUsers: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

const ICON_BTN =
  'w-11 h-11 aspect-square flex items-center justify-center bg-transparent text-[var(--fg)] hover:opacity-60 active:opacity-40 disabled:opacity-25 cursor-pointer disabled:cursor-default select-none shrink-0 outline-none focus:outline-none focus-visible:outline-none';

const LABEL_BTN =
  'h-11 px-3 flex items-center justify-center bg-transparent text-xs sm:text-sm text-[var(--fg)] hover:opacity-60 active:opacity-40 cursor-pointer whitespace-nowrap select-none shrink-0 outline-none focus:outline-none focus-visible:outline-none';

export function TopBar({
  viewLevel,
  activeCategory,
  collections,
  tags,
  selectedCount,
  isDark: _isDark,
  isSignedIn,
  isOwner,
  canEdit,
  shiftLeftForMobileViewKey = false,
  onGoTop,
  onSelectOriginal,
  onSelectCategory,
  onCreateCategory,
  onRenameCategory,
  onDownloadSelected,
  onToggleTheme,
  onOpenIngest,
  onOpenCloudflare,
  onOpenApprovedUsers,
  onSignIn,
  onSignOut,
}: TopBarProps) {
  const [openMenu, setOpenMenu] = useState<'collections' | 'tags' | 'menu' | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpenMenu(null);
  }, [viewLevel, activeCategory.kind, activeCategory.id]);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openMenu]);

  const activeCollections = collections
    .filter((c) => !c.trashed)
    .sort((a, b) => {
      if (a.locked && !b.locked) return -1;
      if (!a.locked && b.locked) return 1;
      return b.lastViewedAt - a.lastViewedAt;
    });
  const activeTags = tags
    .filter((t) => !t.trashed)
    .sort((a, b) => b.lastViewedAt - a.lastViewedAt);

  const isTop = viewLevel === 'top';
  const isBottom = viewLevel === 'bottom';
  const isTrash = !isTop && activeCategory.kind === 'trash';
  const isCollection = !isTop && activeCategory.kind === 'collection';
  const isTag = !isTop && activeCategory.kind === 'tag';

  // Bottom View: non-fixed top controls
  // - Desktop (md+): top-left hamburger Menu, top-right Eclipse + Download
  // - Mobile (<md): ONLY top-right Download
  if (isBottom) {
    return (
      <div
        ref={barRef}
        className="w-full flex items-center justify-end md:justify-between bg-transparent select-none z-30"
      >
        <div className="hidden md:flex items-center gap-0 relative">
          <button
            type="button"
            onClick={() => setOpenMenu((m) => (m === 'menu' ? null : 'menu'))}
            aria-label="Open navigation menu"
            aria-expanded={openMenu === 'menu'}
            className={ICON_BTN}
          >
            {openMenu === 'menu' ? <X size={18} /> : <Menu size={18} />}
          </button>

          {openMenu === 'menu' && (
            <div className="absolute left-0 top-full w-56 max-h-[75vh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] py-2 text-xs z-40">
              <div className="px-3 pb-1.5 flex flex-col gap-0.5 border-b border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onGoTop();
                  }}
                  className="py-1 text-left hover:underline cursor-pointer"
                >
                  top
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelectOriginal();
                  }}
                  className="py-1 text-left hover:underline cursor-pointer"
                >
                  original
                </button>
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSelectCategory({ kind: 'trash' });
                    }}
                    className={`py-1 text-left hover:underline cursor-pointer ${
                      isTrash ? 'underline font-semibold' : ''
                    }`}
                  >
                    trash
                  </button>
                )}
              </div>

              <div className="px-3 py-2 border-b border-[var(--border)]">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                  collections
                </div>
                <div className="flex flex-col gap-0.5">
                  {activeCollections.map((col) => (
                    <button
                      key={col.id}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onSelectCategory({ kind: 'collection', id: col.id });
                      }}
                      className={`py-1 text-left truncate hover:underline cursor-pointer ${
                        isCollection && activeCategory.id === col.id ? 'underline font-semibold' : ''
                      }`}
                    >
                      {col.name}
                      {col.locked ? ' (locked)' : ''}
                    </button>
                  ))}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onCreateCategory('collection');
                      }}
                      className="py-1 text-left text-[var(--muted)] hover:text-[var(--fg)] flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={12} />
                      <span>new</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="px-3 py-2 border-b border-[var(--border)]">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] mb-1">
                  tags
                </div>
                <div className="flex flex-col gap-0.5">
                  {activeTags.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onSelectCategory({ kind: 'tag', id: tag.id });
                      }}
                      className={`py-1 text-left truncate hover:underline cursor-pointer ${
                        isTag && activeCategory.id === tag.id ? 'underline font-semibold' : ''
                      }`}
                    >
                      {tag.name}
                    </button>
                  ))}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onCreateCategory('tag');
                      }}
                      className="py-1 text-left text-[var(--muted)] hover:text-[var(--fg)] flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={12} />
                      <span>new</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="px-3 pt-2 flex flex-col gap-0.5 text-[var(--muted)]">
                {isOwner && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenIngest();
                      }}
                      className="py-1 text-left hover:text-[var(--fg)] cursor-pointer"
                    >
                      import &amp; ai
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenCloudflare();
                      }}
                      className="py-1 text-left hover:text-[var(--fg)] cursor-pointer"
                    >
                      cloudflare r2
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenApprovedUsers();
                      }}
                      className="py-1 text-left hover:text-[var(--fg)] cursor-pointer"
                    >
                      approved users
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    if (isSignedIn) onSignOut();
                    else onSignIn();
                  }}
                  className="py-1 text-left hover:text-[var(--fg)] cursor-pointer"
                >
                  {isSignedIn ? 'sign out' : 'sign in'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle light and dark theme"
            className={`hidden md:flex ${ICON_BTN}`}
          >
            <Eclipse size={18} />
          </button>
          <button
            type="button"
            onClick={onDownloadSelected}
            disabled={selectedCount === 0}
            aria-label="Download selected images"
            className={ICON_BTN}
          >
            <Download size={18} />
          </button>
        </div>
      </div>
    );
  }

  // Top Level Top Bar: floating overlay matching Middle/Bottom views so grid starts with zero extra top offset
  if (isTop) {
    return (
      <header
        ref={barRef}
        className="fixed top-0 inset-x-0 z-30 pointer-events-none w-full flex items-center justify-between gap-2 bg-transparent select-none"
      >
        <div className="pointer-events-auto flex items-center gap-0">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.blur();
              if (isSignedIn) onSignOut();
              else onSignIn();
            }}
            aria-label={isSignedIn ? 'Sign out' : 'Sign in with Google'}
            className={LABEL_BTN}
          >
            {isSignedIn ? 'sign out' : 'sign in'}
          </button>
        </div>

        <div className="pointer-events-auto flex items-center gap-0 shrink-0">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleTheme();
            }}
            aria-label="Toggle light and dark theme"
            className={ICON_BTN}
          >
            <Eclipse size={18} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.blur();
              onDownloadSelected();
            }}
            disabled={selectedCount === 0}
            aria-label="Download selected collection or tag as zip"
            className={ICON_BTN}
          >
            <Download size={18} />
          </button>
        </div>
      </header>
    );
  }

  // Middle View Top Bar: Lucide House icon (no dropdown) + Collections & Tags hover dropdowns on left, Eclipse + Download on right
  return (
    <header
      ref={barRef}
      className="relative z-30 shrink-0 w-full flex items-center justify-between gap-2 bg-transparent select-none"
    >
      {/* Top-Left Set (shifts right by 44px on mobile when View mobile key sits at top-0 left-0) */}
      <div
        className={`flex items-center gap-0 min-w-0 ${
          shiftLeftForMobileViewKey ? 'pl-11 md:pl-0' : ''
        }`}
      >
        <button
          type="button"
          onClick={onGoTop}
          aria-label="Go to top view"
          className={ICON_BTN}
        >
          <House size={18} />
        </button>

        {/* Collections hover dropdown */}
        <div className="relative group">
          <button
            type="button"
            onClick={() => setOpenMenu((m) => (m === 'collections' ? null : 'collections'))}
            aria-expanded={openMenu === 'collections'}
            className={`${LABEL_BTN} ${isCollection ? 'underline underline-offset-4 font-semibold' : ''}`}
          >
            collections
          </button>
          <div
            className={`${
              openMenu === 'collections' ? 'flex' : 'hidden group-hover:flex'
            } flex-col absolute left-0 top-full min-w-[188px] max-h-[65vh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] py-1 z-40`}
          >
            {activeCollections.map((col) => {
              const isCurrent = isCollection && activeCategory.id === col.id;
              return (
                <div
                  key={col.id}
                  className="flex items-center justify-between gap-1 hover:bg-[var(--surface)] group/item"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSelectCategory({ kind: 'collection', id: col.id });
                    }}
                    className={`flex-1 min-w-0 px-3 py-1.5 text-left text-xs cursor-pointer truncate ${
                      isCurrent ? 'underline font-semibold' : ''
                    }`}
                  >
                    {col.name}
                    {col.locked ? ' (locked)' : ''}
                  </button>
                  {canEdit && !col.locked && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenu(null);
                        onRenameCategory('collection', col.id, col.name);
                      }}
                      aria-label={`Rename ${col.name}`}
                      className="px-2 py-1.5 text-[var(--muted)] hover:text-[var(--fg)] opacity-60 group-hover/item:opacity-100 cursor-pointer shrink-0"
                    >
                      <Pencil size={12} />
                    </button>
                  )}
                </div>
              );
            })}
            {canEdit && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onCreateCategory('collection');
                }}
                className="px-3 py-1.5 text-left text-xs text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus size={12} />
                <span>new</span>
              </button>
            )}
          </div>
        </div>

        {/* Tags hover dropdown */}
        <div className="relative group">
          <button
            type="button"
            onClick={() => setOpenMenu((m) => (m === 'tags' ? null : 'tags'))}
            aria-expanded={openMenu === 'tags'}
            className={`${LABEL_BTN} ${isTag ? 'underline underline-offset-4 font-semibold' : ''}`}
          >
            tags
          </button>
          <div
            className={`${
              openMenu === 'tags' ? 'flex' : 'hidden group-hover:flex'
            } flex-col absolute left-0 top-full min-w-[188px] max-h-[65vh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] py-1 z-40`}
          >
            {activeTags.map((tag) => {
              const isCurrent = isTag && activeCategory.id === tag.id;
              return (
                <div
                  key={tag.id}
                  className="flex items-center justify-between gap-1 hover:bg-[var(--surface)] group/item"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSelectCategory({ kind: 'tag', id: tag.id });
                    }}
                    className={`flex-1 min-w-0 px-3 py-1.5 text-left text-xs cursor-pointer truncate ${
                      isCurrent ? 'underline font-semibold' : ''
                    }`}
                  >
                    {tag.name}
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenu(null);
                        onRenameCategory('tag', tag.id, tag.name);
                      }}
                      aria-label={`Rename ${tag.name}`}
                      className="px-2 py-1.5 text-[var(--muted)] hover:text-[var(--fg)] opacity-60 group-hover/item:opacity-100 cursor-pointer shrink-0"
                    >
                      <Pencil size={12} />
                    </button>
                  )}
                </div>
              );
            })}
            {canEdit && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onCreateCategory('tag');
                }}
                className="px-3 py-1.5 text-left text-xs text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus size={12} />
                <span>new</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Top-Right Set: Dark/Light (left of Download) + Download */}
      <div className="flex items-center gap-0 shrink-0">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Toggle light and dark theme"
          className={ICON_BTN}
        >
          <Eclipse size={18} />
        </button>
        <button
          type="button"
          onClick={onDownloadSelected}
          disabled={selectedCount === 0}
          aria-label="Download selected images"
          className={ICON_BTN}
        >
          <Download size={18} />
        </button>
      </div>
    </header>
  );
}
