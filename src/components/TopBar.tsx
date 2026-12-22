import { Download, Eclipse } from 'lucide-react';
import type { ArchiveCollection, ArchiveTag, CategoryRef } from '../types/archive';

interface TopBarProps {
  activeCategory: CategoryRef;
  collections: ArchiveCollection[];
  tags: ArchiveTag[];
  selectedCount: number;
  isDark: boolean;
  onSelectCategory: (cat: CategoryRef) => void;
  onGoTop: () => void;
  onDownloadSelected: () => void;
  onToggleTheme: () => void;
}

export function TopBar({
  activeCategory,
  collections,
  tags,
  selectedCount,
  isDark,
  onSelectCategory,
  onGoTop,
  onDownloadSelected,
  onToggleTheme,
}: TopBarProps) {
  const activeCollections = collections
    .filter((c) => !c.trashed)
    .sort((a, b) => b.lastViewedAt - a.lastViewedAt);
  const activeTags = tags
    .filter((t) => !t.trashed)
    .sort((a, b) => b.lastViewedAt - a.lastViewedAt);

  const isAllOrTrash = activeCategory.kind === 'all' || activeCategory.kind === 'trash';
  const isCollection = activeCategory.kind === 'collection';
  const isTag = activeCategory.kind === 'tag';

  return (
    <header className="sticky top-0 z-30 h-11 px-4 flex items-center justify-between gap-4 bg-[var(--bg)]/95 backdrop-blur-xs border-b border-[var(--border)] select-none">
      {/* Left/Center: 3 hover-dropdown columns (all, collections, tags) */}
      <nav className="flex items-center gap-6 text-sm">
        {/* Column 1: all (+ trash dropdown) */}
        <div className="relative group py-2">
          <button
            type="button"
            onClick={() => onSelectCategory({ kind: 'all' })}
            className={`cursor-pointer whitespace-nowrap hover:underline underline-offset-4 ${
              activeCategory.kind === 'all' ? 'underline font-semibold' : isAllOrTrash ? 'underline' : ''
            }`}
          >
            {activeCategory.kind === 'trash' ? 'trash' : 'all'}
          </button>
          <div className="hidden group-hover:flex flex-col absolute left-0 top-full min-w-[140px] bg-[var(--bg)] border border-[var(--border)] py-1 z-40">
            <button
              type="button"
              onClick={() => onSelectCategory({ kind: 'all' })}
              className={`px-3 py-1.5 text-left text-xs hover:bg-[var(--surface)] cursor-pointer whitespace-nowrap ${
                activeCategory.kind === 'all' ? 'underline font-semibold' : ''
              }`}
            >
              all
            </button>
            <button
              type="button"
              onClick={() => onSelectCategory({ kind: 'trash' })}
              className={`px-3 py-1.5 text-left text-xs hover:bg-[var(--surface)] cursor-pointer whitespace-nowrap ${
                activeCategory.kind === 'trash' ? 'underline font-semibold' : ''
              }`}
            >
              trash
            </button>
            <button
              type="button"
              onClick={onGoTop}
              className="px-3 py-1.5 text-left text-xs text-[var(--muted)] hover:bg-[var(--surface)] cursor-pointer whitespace-nowrap border-t border-[var(--border)] mt-1 pt-1.5"
            >
              top index
            </button>
          </div>
        </div>

        {/* Column 2: collections */}
        <div className="relative group py-2">
          <button
            type="button"
            onClick={onGoTop}
            className={`cursor-pointer whitespace-nowrap hover:underline underline-offset-4 ${
              isCollection ? 'underline font-semibold' : ''
            }`}
          >
            collections
          </button>
          <div className="hidden group-hover:flex flex-col absolute left-0 top-full min-w-[180px] max-h-[60vh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] py-1 z-40">
            {activeCollections.length === 0 ? (
              <span className="px-3 py-1.5 text-xs text-[var(--muted)]">none</span>
            ) : (
              activeCollections.map((col) => {
                const isCurrent = isCollection && activeCategory.id === col.id;
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => onSelectCategory({ kind: 'collection', id: col.id })}
                    className={`px-3 py-1.5 text-left text-xs hover:bg-[var(--surface)] cursor-pointer truncate ${
                      isCurrent ? 'underline font-semibold' : ''
                    }`}
                  >
                    {col.name}
                    {col.locked ? ' (locked)' : ''}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Column 3: tags */}
        <div className="relative group py-2">
          <button
            type="button"
            onClick={onGoTop}
            className={`cursor-pointer whitespace-nowrap hover:underline underline-offset-4 ${
              isTag ? 'underline font-semibold' : ''
            }`}
          >
            tags
          </button>
          <div className="hidden group-hover:flex flex-col absolute left-0 top-full min-w-[180px] max-h-[60vh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] py-1 z-40">
            {activeTags.length === 0 ? (
              <span className="px-3 py-1.5 text-xs text-[var(--muted)]">none</span>
            ) : (
              activeTags.map((tag) => {
                const isCurrent = isTag && activeCategory.id === tag.id;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => onSelectCategory({ kind: 'tag', id: tag.id })}
                    className={`px-3 py-1.5 text-left text-xs hover:bg-[var(--surface)] cursor-pointer truncate ${
                      isCurrent ? 'underline font-semibold' : ''
                    }`}
                  >
                    {tag.name}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </nav>

      {/* Right: Download selected + Light/Dark Eclipse toggle integrated in Top Bar */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onDownloadSelected}
          disabled={selectedCount === 0}
          title={selectedCount > 0 ? `Download ${selectedCount} selected` : 'No image selected'}
          aria-label="Download selected images"
          className="p-1.5 hover:bg-[var(--surface)] disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
        >
          <Download size={17} />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label="Toggle light and dark theme"
          className="p-1.5 hover:bg-[var(--surface)] cursor-pointer transition-colors"
        >
          <Eclipse size={17} />
        </button>
      </div>
    </header>
  );
}
