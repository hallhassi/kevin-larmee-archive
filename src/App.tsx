import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { Eclipse } from 'lucide-react';
import { auth, googleProvider } from './lib/firebase';
import {
  createCollectionDoc,
  createTagDoc,
  fetchAllArchiveData,
  makeId,
  permanentlyDeleteCollectionDoc,
  permanentlyDeleteDrawingDoc,
  permanentlyDeleteTagDoc,
  updateArchiveMetaDoc,
  updateCollectionField,
  updateDrawingsTrashState,
  updateDrawingTags,
  updateTagField,
} from './lib/archiveService';
import {
  addPermanentlyDeletedRecord,
  getAllPermanentlyDeletedRecords,
  removePermanentlyDeletedRecord,
  requestPersistentStorage,
} from './lib/idbCache';
import { deleteFromR2Worker, getPreview500Url } from './lib/r2Urls';
import { downloadDrawings, seededShuffle } from './lib/formatters';
import { usePinchZoom } from './hooks/usePinchZoom';
import { TopBar } from './components/TopBar';
import { TopView, type TopGridItem } from './components/TopView';
import { buildTrashEntries, MiddleView, type MiddleRenderItem } from './components/MiddleView';
import { BottomView } from './components/BottomView';
import { TaggingOverlay } from './components/TaggingOverlay';
import { MobileHud } from './components/MobileHud';
import { IngestDrawer } from './components/IngestDrawer';
import { CloudflareGuideDrawer } from './components/CloudflareGuideDrawer';
import type {
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  CategoryRef,
  ClipboardState,
  Drawing,
  PermanentlyDeletedRecord,
  UndoCommand,
  ViewLevel,
} from './types/archive';

function categoryToTopKey(cat: CategoryRef): string {
  if (cat.kind === 'all') return 'all';
  if (cat.kind === 'trash') return 'trash';
  return `${cat.kind}:${cat.id || ''}`;
}

function isSameCategory(a: CategoryRef | null, b: CategoryRef | null): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && (a.id || '') === (b.id || '');
}

export default function App() {
  // Theme (Light/Dark)
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('archive_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('archive_theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

  // Request persistent IndexedDB storage on mount
  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  // Auth state
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState('');

  // Archive data
  const [loadingData, setLoadingData] = useState(false);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [collections, setCollections] = useState<ArchiveCollection[]>([]);
  const [tags, setTags] = useState<ArchiveTag[]>([]);
  const [meta, setMeta] = useState<ArchiveMeta | null>(null);
  const [permanentlyDeleted, setPermanentlyDeleted] = useState<PermanentlyDeletedRecord[]>([]);

  // 3-Level View state
  const [viewLevel, setViewLevel] = useState<ViewLevel>('top');
  const [activeCategory, setActiveCategory] = useState<CategoryRef>({ kind: 'all' });
  const [prevMiddleCategory, setPrevMiddleCategory] = useState<CategoryRef | null>(null);

  // Random seeds: coverSeed for Top covers; allShuffleSeed ONLY shuffles 'all'
  const [coverSeed] = useState<number>(() => Math.floor(Math.random() * 1_000_000));
  const [allShuffleSeed, setAllShuffleSeed] = useState<number>(() =>
    Math.floor(Math.random() * 1_000_000),
  );

  // Top View focus & creation state
  const [topCurrentKey, setTopCurrentKey] = useState<string>('all');
  const [topSelectedKeys, setTopSelectedKeys] = useState<Set<string>>(() => new Set(['all']));
  const [topCreatingKind, setTopCreatingKind] = useState<'collection' | 'tag' | null>(null);
  const topItemsRef = useRef<TopGridItem[]>([]);
  const topScrollToKeyRef = useRef<(key: string) => void>(() => {});

  // Middle & Bottom View focus, pagination & multi-selection
  const [middlePageIndex, setMiddlePageIndex] = useState(0);
  const [middlePageSize, setMiddlePageSize] = useState(200);
  const [middleCurrentIndex, setMiddleCurrentIndex] = useState<number>(0); // -1 = 'before' first item
  const [middleSelectedKeys, setMiddleSelectedKeys] = useState<Set<string>>(() => new Set());
  const [shiftAnchorIndex, setShiftAnchorIndex] = useState<number | null>(null);
  const [showMiddleCreateModal, setShowMiddleCreateModal] = useState(false);
  const middleScrollToIndexRef = useRef<(index: number) => void>(() => {});
  const middleMeasureColsRef = useRef<() => number>(() => 4);

  // Mobile sticky modifier arms
  const [mobileCtrlArmed, setMobileCtrlArmed] = useState(false);
  const [mobileShiftArmed, setMobileShiftArmed] = useState(false);

  // Clipboard & Undo/Redo stacks
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [undoStack, setUndoStack] = useState<UndoCommand[]>([]);
  const [redoStack, setRedoStack] = useState<UndoCommand[]>([]);

  // Overlaid 3-tag mode ('t')
  const [taggingOpen, setTaggingOpen] = useState(false);
  const [activeTagIndex, setActiveTagIndex] = useState(0);

  // Drawers
  const [ingestOpen, setIngestOpen] = useState(false);
  const [cloudflareOpen, setCloudflareOpen] = useState(false);

  // Live toast / subtle status feedback
  const [toast, setToast] = useState<string>('');
  const toastTimerRef = useRef<number | null>(null);
  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2200);
  }, []);

  const pushUndo = useCallback((cmd: UndoCommand) => {
    setUndoStack((prev) => [...prev.slice(-49), cmd]);
    setRedoStack([]);
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadArchive = useCallback(async (uid: string) => {
    setLoadingData(true);
    const timeoutId = window.setTimeout(() => {
      setLoadingData(false);
    }, 6000);
    try {
      const [data, permDel] = await Promise.all([
        fetchAllArchiveData(uid),
        getAllPermanentlyDeletedRecords().catch(() => [] as PermanentlyDeletedRecord[]),
      ]);
      setDrawings(data.drawings);
      setCollections(data.collections);
      setTags(data.tags);
      setMeta(data.meta);
      setPermanentlyDeleted(permDel);
    } catch (err) {
      console.error('Archive load error:', err);
      setMeta((prev) =>
        prev ?? {
          ownerId: uid,
          totalImages: 0,
          totalBytes: 0,
          r2PublicBaseUrl: '',
          useCfTransform: true,
          workerUploadUrl: '',
        },
      );
      flashToast('Sync warning — retrying or check console');
    } finally {
      window.clearTimeout(timeoutId);
      setLoadingData(false);
    }
  }, [flashToast]);

  useEffect(() => {
    if (authReady && user) {
      void loadArchive(user.uid);
    }
  }, [authReady, user, loadArchive]);

  // Derived active lists
  const activeTagsSorted = useMemo(
    () =>
      tags
        .filter((t) => !t.trashed)
        .sort((a, b) => b.lastViewedAt - a.lastViewedAt),
    [tags],
  );

  const activeCollectionObj = useMemo(() => {
    if (activeCategory.kind !== 'collection' || !activeCategory.id) return null;
    return collections.find((c) => c.id === activeCategory.id) || null;
  }, [activeCategory, collections]);

  const activeTagObj = useMemo(() => {
    if (activeCategory.kind !== 'tag' || !activeCategory.id) return null;
    return tags.find((t) => t.id === activeCategory.id) || null;
  }, [activeCategory, tags]);

  const isLockedOriginal = Boolean(activeCollectionObj?.locked);

  const categoryTitle = useMemo(() => {
    if (activeCategory.kind === 'all') return 'all';
    if (activeCategory.kind === 'trash') return 'trash';
    if (activeCategory.kind === 'collection') return activeCollectionObj?.name || 'collection';
    if (activeCategory.kind === 'tag') return activeTagObj?.name || 'tag';
    return '';
  }, [activeCategory, activeCollectionObj, activeTagObj]);

  // Compute MiddleView render items: ONLY 'all' is shuffled!
  const middleItems = useMemo<MiddleRenderItem[]>(() => {
    const activeDrawings = drawings.filter((d) => !d.trashed);

    if (activeCategory.kind === 'all') {
      const shuffled = seededShuffle(activeDrawings, allShuffleSeed);
      return shuffled.map((d) => ({
        key: `drawing:${d.id}`,
        itemType: 'drawing',
        id: d.id,
        drawing: d,
        directoryPath: d.directoryPath,
      }));
    }

    if (activeCategory.kind === 'trash') {
      return buildTrashEntries(drawings, collections, tags, coverSeed);
    }

    if (activeCategory.kind === 'collection' && activeCollectionObj) {
      if (activeCollectionObj.locked) {
        // Locked 'original' collection: all non-trashed drawings in exact ZIP/directory order
        const ordered = [...activeDrawings].sort((a, b) =>
          a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }),
        );
        return ordered.map((d) => ({
          key: `drawing:${d.id}`,
          itemType: 'drawing',
          id: d.id,
          drawing: d,
          directoryPath: d.directoryPath,
        }));
      }

      const byId = new Map(drawings.map((d) => [d.id, d]));
      const result: MiddleRenderItem[] = [];
      for (const id of activeCollectionObj.drawingIds) {
        const d = byId.get(id);
        // Allow inspecting drawings inside a trashed collection too
        if (d && (!d.trashed || activeCollectionObj.trashed)) {
          result.push({
            key: `drawing:${d.id}`,
            itemType: 'drawing',
            id: d.id,
            drawing: d,
            directoryPath: d.directoryPath,
          });
        }
      }
      return result;
    }

    if (activeCategory.kind === 'tag' && activeTagObj) {
      // Tags are NOT shuffled — keep clean consistent order (newest first)
      const matching = drawings
        .filter((d) => (!d.trashed || activeTagObj.trashed) && d.tagIds.includes(activeTagObj.id))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      return matching.map((d) => ({
        key: `drawing:${d.id}`,
        itemType: 'drawing',
        id: d.id,
        drawing: d,
        directoryPath: d.directoryPath,
      }));
    }

    return [];
  }, [
    activeCategory,
    activeCollectionObj,
    activeTagObj,
    drawings,
    collections,
    tags,
    allShuffleSeed,
    coverSeed,
  ]);

  // Keep middleCurrentIndex in bounds when list shrinks
  useEffect(() => {
    if (viewLevel === 'top') return;
    if (middleItems.length === 0) {
      setMiddleCurrentIndex(-1);
      setMiddleSelectedKeys(new Set());
      return;
    }
    if (middleCurrentIndex >= middleItems.length) {
      const clamped = Math.max(0, middleItems.length - 1);
      setMiddleCurrentIndex(clamped);
      setMiddleSelectedKeys(new Set([middleItems[clamped].key]));
    }
  }, [middleItems, middleCurrentIndex, viewLevel]);

  // Enter a category (Top -> Middle, or switching Middle/Bottom category)
  const enterCategory = useCallback(
    (cat: CategoryRef, recordHistory = true) => {
      if (recordHistory && viewLevel === 'middle' && !isSameCategory(activeCategory, cat)) {
        setPrevMiddleCategory(activeCategory);
      }

      // Stamp lastViewedAt on collections/tags for most-recently-viewed sorting
      const now = Date.now();
      if (cat.kind === 'collection' && cat.id) {
        setCollections((prev) =>
          prev.map((c) => (c.id === cat.id ? { ...c, lastViewedAt: now } : c)),
        );
        void updateCollectionField(cat.id, { lastViewedAt: now });
      } else if (cat.kind === 'tag' && cat.id) {
        setTags((prev) =>
          prev.map((t) => (t.id === cat.id ? { ...t, lastViewedAt: now } : t)),
        );
        void updateTagField(cat.id, { lastViewedAt: now });
      }

      setActiveCategory(cat);
      setViewLevel('middle');
      setMiddlePageIndex(0);
      setMiddleCurrentIndex(0);
      setMiddleSelectedKeys(new Set());
      setShiftAnchorIndex(null);
      setTaggingOpen(false);
    },
    [viewLevel, activeCategory],
  );

  // When entering Middle View with items, select index 0 as initial single selection
  useEffect(() => {
    if (viewLevel === 'middle' && middleItems.length > 0 && middleSelectedKeys.size === 0 && middleCurrentIndex >= 0) {
      const target = middleItems[Math.min(middleCurrentIndex, middleItems.length - 1)];
      if (target) setMiddleSelectedKeys(new Set([target.key]));
    }
  }, [viewLevel, middleItems, middleSelectedKeys.size, middleCurrentIndex]);

  // Enter Bottom View (only for single drawing item!)
  const enterBottomAtIndex = useCallback(
    (idx: number) => {
      const item = middleItems[idx];
      if (!item) return;
      if (item.itemType === 'collection') {
        enterCategory({ kind: 'collection', id: item.id });
        return;
      }
      if (item.itemType === 'tag') {
        enterCategory({ kind: 'tag', id: item.id });
        return;
      }
      setMiddleCurrentIndex(idx);
      setMiddleSelectedKeys(new Set([item.key]));
      setViewLevel('bottom');
    },
    [middleItems, enterCategory],
  );

  // Move middle current index & scroll target into viewport center (replaces single selection, preserves multi-selection!)
  const navigateMiddleTo = useCallback(
    (targetIdx: number, extendShift: boolean, toggleCtrl: boolean) => {
      const minIdx = -1; // -1 is 'before' first item sentinel
      const maxIdx = Math.max(-1, middleItems.length - 1);
      const clamped = Math.max(minIdx, Math.min(maxIdx, targetIdx));

      // Flip page if moving across pagination boundary
      if (clamped >= 0) {
        const targetPage = Math.floor(clamped / middlePageSize);
        if (targetPage !== middlePageIndex) {
          setMiddlePageIndex(targetPage);
        }
      } else if (middlePageIndex !== 0) {
        setMiddlePageIndex(0);
      }

      setMiddleCurrentIndex(clamped);

      if (clamped >= 0) {
        const item = middleItems[clamped];
        if (item) {
          if (extendShift) {
            const anchor = shiftAnchorIndex ?? Math.max(0, middleCurrentIndex);
            setShiftAnchorIndex(anchor);
            const lo = Math.min(anchor, clamped);
            const hi = Math.max(anchor, clamped);
            const next = new Set<string>();
            for (let i = lo; i <= hi; i++) {
              if (middleItems[i]) next.add(middleItems[i].key);
            }
            setMiddleSelectedKeys(next);
          } else if (toggleCtrl) {
            setMiddleSelectedKeys((prev) => {
              const next = new Set(prev);
              if (next.has(item.key)) next.delete(item.key);
              else next.add(item.key);
              return next;
            });
          } else {
            // Scrolling / navigating undoes a single selection, NOT a multi-selection!
            setMiddleSelectedKeys((prev) => (prev.size > 1 ? prev : new Set([item.key])));
            setShiftAnchorIndex(null);
          }
        }
      } else if (!extendShift && !toggleCtrl) {
        setMiddleSelectedKeys((prev) => (prev.size > 1 ? prev : new Set()));
      }

      window.requestAnimationFrame(() => {
        middleScrollToIndexRef.current(clamped);
      });
    },
    [middleItems, middlePageSize, middlePageIndex, middleCurrentIndex, shiftAnchorIndex],
  );

  // Scroll-driven current update in Middle View (no programmatic scroll)
  const handleMiddleScrollCurrent = useCallback(
    (idx: number) => {
      setMiddleCurrentIndex(idx);
      if (idx === -1) {
        setMiddleSelectedKeys((prev) => (prev.size > 1 ? prev : new Set()));
        return;
      }
      const item = middleItems[idx];
      if (!item) return;

      if (mobileShiftArmed) {
        const anchor = shiftAnchorIndex ?? Math.max(0, middleCurrentIndex);
        setShiftAnchorIndex(anchor);
        const lo = Math.min(anchor, idx);
        const hi = Math.max(anchor, idx);
        const next = new Set<string>();
        for (let i = lo; i <= hi; i++) {
          if (middleItems[i]) next.add(middleItems[i].key);
        }
        setMiddleSelectedKeys(next);
      } else if (mobileCtrlArmed) {
        setMiddleSelectedKeys((prev) => {
          const next = new Set(prev);
          next.add(item.key);
          return next;
        });
      } else {
        setMiddleSelectedKeys((prev) => (prev.size > 1 ? prev : new Set([item.key])));
      }
    },
    [middleItems, mobileShiftArmed, mobileCtrlArmed, shiftAnchorIndex, middleCurrentIndex],
  );

  // Click selection in Middle View: NEVER scrolls!
  const handleMiddleClickItem = useCallback(
    (idx: number, e: React.MouseEvent) => {
      const item = middleItems[idx];
      if (!item) return;
      const useShift = e.shiftKey || mobileShiftArmed;
      const useCtrl = e.ctrlKey || e.metaKey || mobileCtrlArmed;

      setMiddleCurrentIndex(idx);

      if (useShift) {
        const anchor = shiftAnchorIndex ?? Math.max(0, middleCurrentIndex);
        setShiftAnchorIndex(anchor);
        const lo = Math.min(anchor, idx);
        const hi = Math.max(anchor, idx);
        const next = new Set<string>();
        for (let i = lo; i <= hi; i++) {
          if (middleItems[i]) next.add(middleItems[i].key);
        }
        setMiddleSelectedKeys(next);
      } else if (useCtrl) {
        setMiddleSelectedKeys((prev) => {
          const next = new Set(prev);
          if (next.has(item.key) && next.size > 1) next.delete(item.key);
          else next.add(item.key);
          return next;
        });
      } else {
        setMiddleSelectedKeys(new Set([item.key]));
        setShiftAnchorIndex(idx);
      }
    },
    [middleItems, mobileShiftArmed, mobileCtrlArmed, shiftAnchorIndex, middleCurrentIndex],
  );

  // Resolve currently selected MiddleRenderItems (falling back to current item)
  const getSelectedMiddleItems = useCallback((): MiddleRenderItem[] => {
    if (viewLevel === 'bottom') {
      const cur = middleItems[middleCurrentIndex];
      return cur ? [cur] : [];
    }
    const selected = middleItems.filter((it) => middleSelectedKeys.has(it.key));
    if (selected.length > 0) return selected;
    const cur = middleItems[middleCurrentIndex];
    return cur ? [cur] : [];
  }, [viewLevel, middleItems, middleSelectedKeys, middleCurrentIndex]);

  // Download selected drawings (works in Middle & Bottom views)
  const handleDownloadSelected = useCallback(async () => {
    const selected = getSelectedMiddleItems();
    const toDownload = selected
      .map((it) => it.drawing)
      .filter((d): d is Drawing => Boolean(d));
    if (toDownload.length === 0) return;
    flashToast(`Downloading ${toDownload.length} image(s)…`);
    await downloadDrawings(toDownload, meta);
  }, [getSelectedMiddleItems, meta, flashToast]);

  // Toggle tag on selected drawings (for Tagging Overlay & Bottom View clickable delete)
  const applyTagToggle = useCallback(
    async (tagId: string, forceRemove = false, explicitDrawingId?: string) => {
      const targetDrawings: Drawing[] = explicitDrawingId
        ? drawings.filter((d) => d.id === explicitDrawingId)
        : getSelectedMiddleItems()
            .map((it) => it.drawing)
            .filter((d): d is Drawing => Boolean(d));

      if (targetDrawings.length === 0) return;

      const allHave = targetDrawings.every((d) => d.tagIds.includes(tagId));
      const shouldRemove = forceRemove || allHave;
      const prevSnapshots = targetDrawings.map((d) => ({ id: d.id, tagIds: [...d.tagIds] }));

      const applyState = async (remove: boolean) => {
        const updatedMap = new Map<string, string[]>();
        for (const snap of prevSnapshots) {
          const next = remove
            ? snap.tagIds.filter((t) => t !== tagId)
            : Array.from(new Set([...snap.tagIds, tagId]));
          updatedMap.set(snap.id, next);
        }
        setDrawings((prev) =>
          prev.map((d) => (updatedMap.has(d.id) ? { ...d, tagIds: updatedMap.get(d.id)! } : d)),
        );
        for (const [id, tagIds] of updatedMap.entries()) {
          await updateDrawingTags(id, tagIds);
        }
      };

      await applyState(shouldRemove);

      pushUndo({
        label: shouldRemove ? 'Remove tag' : 'Apply tag',
        undo: async () => {
          setDrawings((prev) =>
            prev.map((d) => {
              const s = prevSnapshots.find((p) => p.id === d.id);
              return s ? { ...d, tagIds: s.tagIds } : d;
            }),
          );
          for (const s of prevSnapshots) {
            await updateDrawingTags(s.id, s.tagIds);
          }
        },
        redo: async () => {
          await applyState(shouldRemove);
        },
      });
    },
    [drawings, getSelectedMiddleItems, pushUndo],
  );

  // Copy (yank: 'y' / Ctrl+C)
  const handleCopy = useCallback(() => {
    if (viewLevel === 'top') {
      const item = topItemsRef.current.find((i) => i.key === topCurrentKey);
      if (!item || (item.category.kind !== 'collection' && item.category.kind !== 'tag')) return;
      if (!item.category.id) return;
      setClipboard({
        mode: 'copy',
        itemType: item.category.kind,
        ids: [item.category.id],
        sourceCategory: null,
      });
      flashToast(`Yanked ${item.label}`);
      return;
    }

    const selected = getSelectedMiddleItems();
    const drawingIds = selected.filter((s) => s.itemType === 'drawing').map((s) => s.id);
    if (drawingIds.length === 0) return;
    setClipboard({
      mode: 'copy',
      itemType: 'drawing',
      ids: drawingIds,
      sourceCategory: activeCategory,
    });
    flashToast(`Copied ${drawingIds.length} image(s)`);
  }, [viewLevel, topCurrentKey, getSelectedMiddleItems, activeCategory, flashToast]);

  // Cut ('d' / Ctrl+X)
  const handleCut = useCallback(async () => {
    if (viewLevel === 'top') return;
    if (isLockedOriginal) {
      flashToast('original collection is locked (use y to copy)');
      return;
    }

    const selected = getSelectedMiddleItems();
    const drawingIds = selected.filter((s) => s.itemType === 'drawing').map((s) => s.id);
    if (drawingIds.length === 0) return;

    const idSet = new Set(drawingIds);
    const firstRemovedIdx = middleItems.findIndex((it) => idSet.has(it.id));

    setClipboard({
      mode: 'cut',
      itemType: 'drawing',
      ids: drawingIds,
      sourceCategory: activeCategory,
    });

    if (activeCategory.kind === 'collection' && activeCollectionObj && !activeCollectionObj.locked) {
      const prevIds = [...activeCollectionObj.drawingIds];
      const nextIds = prevIds.filter((id) => !idSet.has(id));
      setCollections((prev) =>
        prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: nextIds } : c)),
      );
      await updateCollectionField(activeCollectionObj.id, { drawingIds: nextIds });
      pushUndo({
        label: 'Cut from collection',
        undo: async () => {
          setCollections((prev) =>
            prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: prevIds } : c)),
          );
          await updateCollectionField(activeCollectionObj.id, { drawingIds: prevIds });
        },
        redo: async () => {
          setCollections((prev) =>
            prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: nextIds } : c)),
          );
          await updateCollectionField(activeCollectionObj.id, { drawingIds: nextIds });
        },
      });
    } else if (activeCategory.kind === 'tag' && activeTagObj) {
      const affected = drawings.filter((d) => idSet.has(d.id));
      const prevSnaps = affected.map((d) => ({ id: d.id, tagIds: [...d.tagIds] }));
      setDrawings((prev) =>
        prev.map((d) =>
          idSet.has(d.id) ? { ...d, tagIds: d.tagIds.filter((t) => t !== activeTagObj.id) } : d,
        ),
      );
      for (const s of prevSnaps) {
        await updateDrawingTags(
          s.id,
          s.tagIds.filter((t) => t !== activeTagObj.id),
        );
      }
      pushUndo({
        label: 'Cut from tag',
        undo: async () => {
          setDrawings((prev) =>
            prev.map((d) => {
              const s = prevSnaps.find((p) => p.id === d.id);
              return s ? { ...d, tagIds: s.tagIds } : d;
            }),
          );
          for (const s of prevSnaps) await updateDrawingTags(s.id, s.tagIds);
        },
        redo: async () => {
          setDrawings((prev) =>
            prev.map((d) =>
              idSet.has(d.id) ? { ...d, tagIds: d.tagIds.filter((t) => t !== activeTagObj.id) } : d,
            ),
          );
          for (const s of prevSnaps) {
            await updateDrawingTags(
              s.id,
              s.tagIds.filter((t) => t !== activeTagObj.id),
            );
          }
        },
      });
    } else if (activeCategory.kind === 'all') {
      const now = Date.now();
      setDrawings((prev) =>
        prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: true, trashedAt: now } : d)),
      );
      await updateDrawingsTrashState(drawingIds, true, now);
      pushUndo({
        label: 'Cut to trash',
        undo: async () => {
          setDrawings((prev) =>
            prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: false, trashedAt: 0 } : d)),
          );
          await updateDrawingsTrashState(drawingIds, false, 0);
        },
        redo: async () => {
          setDrawings((prev) =>
            prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: true, trashedAt: now } : d)),
          );
          await updateDrawingsTrashState(drawingIds, true, now);
        },
      });
    }

    // Subsequent image becomes current
    const remaining = middleItems.filter((it) => !idSet.has(it.id));
    if (remaining.length > 0) {
      const nextIdx = Math.min(Math.max(0, firstRemovedIdx), remaining.length - 1);
      setMiddleCurrentIndex(nextIdx);
      setMiddleSelectedKeys(new Set([remaining[nextIdx].key]));
    } else {
      setMiddleCurrentIndex(-1);
      setMiddleSelectedKeys(new Set());
    }
    flashToast(`Cut ${drawingIds.length} image(s)`);
  }, [
    viewLevel,
    isLockedOriginal,
    getSelectedMiddleItems,
    middleItems,
    activeCategory,
    activeCollectionObj,
    activeTagObj,
    drawings,
    pushUndo,
    flashToast,
  ]);

  // Paste ('p' / Ctrl+V) — works at Top Level (into current collection/tag) AND Middle/Bottom (including index -1 pre-first sentinel!)
  const handlePaste = useCallback(async () => {
    if (!clipboard || clipboard.itemType !== 'drawing' || clipboard.ids.length === 0) return;

    // Resolve target category: Top View pastes into whichever Collection or Tag is current!
    let targetCat: CategoryRef = activeCategory;
    if (viewLevel === 'top') {
      const topItem = topItemsRef.current.find((i) => i.key === topCurrentKey);
      if (!topItem) return;
      targetCat = topItem.category;
    }

    if (targetCat.kind === 'collection' && targetCat.id) {
      const col = collections.find((c) => c.id === targetCat.id);
      if (!col || col.locked) {
        flashToast('Cannot paste into locked original collection');
        return;
      }

      const prevIds = [...col.drawingIds];
      const pasteSet = new Set(clipboard.ids);
      const cleaned = prevIds.filter((id) => !pasteSet.has(id));

      let insertPos: number;
      if (viewLevel === 'top') {
        insertPos = cleaned.length;
      } else if (middleCurrentIndex === -1) {
        // Pre-first sentinel: insert at index 0!
        insertPos = 0;
      } else {
        const curItem = middleItems[middleCurrentIndex];
        const curIdxInCleaned = curItem ? cleaned.indexOf(curItem.id) : -1;
        insertPos = curIdxInCleaned >= 0 ? curIdxInCleaned + 1 : cleaned.length;
      }

      const nextIds = [
        ...cleaned.slice(0, insertPos),
        ...clipboard.ids,
        ...cleaned.slice(insertPos),
      ];

      setCollections((prev) =>
        prev.map((c) => (c.id === col.id ? { ...c, drawingIds: nextIds } : c)),
      );
      await updateCollectionField(col.id, { drawingIds: nextIds });

      pushUndo({
        label: `Paste into ${col.name}`,
        undo: async () => {
          setCollections((prev) =>
            prev.map((c) => (c.id === col.id ? { ...c, drawingIds: prevIds } : c)),
          );
          await updateCollectionField(col.id, { drawingIds: prevIds });
        },
        redo: async () => {
          setCollections((prev) =>
            prev.map((c) => (c.id === col.id ? { ...c, drawingIds: nextIds } : c)),
          );
          await updateCollectionField(col.id, { drawingIds: nextIds });
        },
      });

      if (viewLevel !== 'top') {
        // Pasted image becomes current
        setMiddleCurrentIndex(insertPos);
        setMiddleSelectedKeys(new Set([`drawing:${clipboard.ids[0]}`]));
        window.requestAnimationFrame(() => middleScrollToIndexRef.current(insertPos));
      }
      flashToast(`Pasted ${clipboard.ids.length} into ${col.name}`);
      return;
    }

    if (targetCat.kind === 'tag' && targetCat.id) {
      const tag = tags.find((t) => t.id === targetCat.id);
      if (!tag) return;
      const pasteSet = new Set(clipboard.ids);
      const affected = drawings.filter((d) => pasteSet.has(d.id));
      const prevSnaps = affected.map((d) => ({ id: d.id, tagIds: [...d.tagIds] }));

      setDrawings((prev) =>
        prev.map((d) =>
          pasteSet.has(d.id) && !d.tagIds.includes(tag.id)
            ? { ...d, tagIds: [...d.tagIds, tag.id] }
            : d,
        ),
      );
      for (const s of prevSnaps) {
        if (!s.tagIds.includes(tag.id)) {
          await updateDrawingTags(s.id, [...s.tagIds, tag.id]);
        }
      }

      pushUndo({
        label: `Tag with ${tag.name}`,
        undo: async () => {
          setDrawings((prev) =>
            prev.map((d) => {
              const s = prevSnaps.find((p) => p.id === d.id);
              return s ? { ...d, tagIds: s.tagIds } : d;
            }),
          );
          for (const s of prevSnaps) await updateDrawingTags(s.id, s.tagIds);
        },
        redo: async () => {
          setDrawings((prev) =>
            prev.map((d) =>
              pasteSet.has(d.id) && !d.tagIds.includes(tag.id)
                ? { ...d, tagIds: [...d.tagIds, tag.id] }
                : d,
            ),
          );
          for (const s of prevSnaps) {
            if (!s.tagIds.includes(tag.id)) {
              await updateDrawingTags(s.id, [...s.tagIds, tag.id]);
            }
          }
        },
      });
      flashToast(`Added ${clipboard.ids.length} to tag ${tag.name}`);
      return;
    }

    if (targetCat.kind === 'all') {
      // Pasting into 'all' restores trashed drawings if they were trashed
      const pasteSet = new Set(clipboard.ids);
      const trashedOnes = drawings.filter((d) => pasteSet.has(d.id) && d.trashed);
      if (trashedOnes.length > 0) {
        const restoreIds = trashedOnes.map((d) => d.id);
        setDrawings((prev) =>
          prev.map((d) => (pasteSet.has(d.id) ? { ...d, trashed: false, trashedAt: 0 } : d)),
        );
        await updateDrawingsTrashState(restoreIds, false, 0);
        flashToast(`Restored ${restoreIds.length} drawing(s) to all`);
      }
    }
  }, [
    clipboard,
    activeCategory,
    viewLevel,
    topCurrentKey,
    collections,
    tags,
    drawings,
    middleCurrentIndex,
    middleItems,
    pushUndo,
    flashToast,
  ]);

  // Context-aware Delete (forceToTrash = true for Ctrl+Delete!)
  const handleDelete = useCallback(
    async (forceToTrash = false) => {
      // Top View delete moves current Collection or Tag to Trash
      if (viewLevel === 'top') {
        const topItem = topItemsRef.current.find((i) => i.key === topCurrentKey);
        if (!topItem || !topItem.category.id) return;
        const now = Date.now();
        if (topItem.category.kind === 'collection') {
          if (topItem.locked) {
            flashToast('original collection is locked');
            return;
          }
          const colId = topItem.category.id;
          setCollections((prev) =>
            prev.map((c) => (c.id === colId ? { ...c, trashed: true, trashedAt: now } : c)),
          );
          await updateCollectionField(colId, { trashed: true, trashedAt: now });
          pushUndo({
            label: `Trash collection ${topItem.label}`,
            undo: async () => {
              setCollections((prev) =>
                prev.map((c) => (c.id === colId ? { ...c, trashed: false, trashedAt: 0 } : c)),
              );
              await updateCollectionField(colId, { trashed: false, trashedAt: 0 });
            },
            redo: async () => {
              setCollections((prev) =>
                prev.map((c) => (c.id === colId ? { ...c, trashed: true, trashedAt: now } : c)),
              );
              await updateCollectionField(colId, { trashed: true, trashedAt: now });
            },
          });
          flashToast(`Moved "${topItem.label}" to trash`);
        } else if (topItem.category.kind === 'tag') {
          const tagId = topItem.category.id;
          setTags((prev) =>
            prev.map((t) => (t.id === tagId ? { ...t, trashed: true, trashedAt: now } : t)),
          );
          await updateTagField(tagId, { trashed: true, trashedAt: now });
          pushUndo({
            label: `Trash tag ${topItem.label}`,
            undo: async () => {
              setTags((prev) =>
                prev.map((t) => (t.id === tagId ? { ...t, trashed: false, trashedAt: 0 } : t)),
              );
              await updateTagField(tagId, { trashed: false, trashedAt: 0 });
            },
            redo: async () => {
              setTags((prev) =>
                prev.map((t) => (t.id === tagId ? { ...t, trashed: true, trashedAt: now } : t)),
              );
              await updateTagField(tagId, { trashed: true, trashedAt: now });
            },
          });
          flashToast(`Moved tag "${topItem.label}" to trash`);
        }
        return;
      }

      const selected = getSelectedMiddleItems();
      if (selected.length === 0) return;

      const selectedKeySet = new Set(selected.map((s) => s.key));
      const firstIdx = middleItems.findIndex((it) => selectedKeySet.has(it.key));

      // Inside Trash: PERMANENT DELETION (irreversible, excluded from undo!)
      if (activeCategory.kind === 'trash') {
        let deletedBytes = 0;
        let deletedImagesCount = 0;

        for (const item of selected) {
          if (item.itemType === 'collection' && item.collection && !item.collection.locked) {
            await permanentlyDeleteCollectionDoc(item.id);
            setCollections((prev) => prev.filter((c) => c.id !== item.id));
          } else if (item.itemType === 'tag') {
            await permanentlyDeleteTagDoc(item.id);
            setTags((prev) => prev.filter((t) => t.id !== item.id));
          } else if (item.itemType === 'drawing' && item.drawing) {
            // Delete from R2 via Worker if configured (never re-added!)
            if (meta?.workerUploadUrl && item.drawing.r2Key) {
              try {
                await deleteFromR2Worker(meta.workerUploadUrl, item.drawing.r2Key);
              } catch {
                // Continue Firestore cleanup even if R2 object was never uploaded
              }
            }
            await permanentlyDeleteDrawingDoc(item.id);
            deletedBytes += item.drawing.sizeBytes;
            deletedImagesCount++;

            // Record in 'permanently deleted' local cache list until 404 / cache eviction
            const rec: PermanentlyDeletedRecord = {
              id: item.drawing.id,
              originalFilename: item.drawing.originalFilename,
              originalPath: item.drawing.originalPath,
              r2Key: item.drawing.r2Key,
              r2PreviewUrl: getPreview500Url(item.drawing, meta) || '',
              deletedAt: Date.now(),
            };
            await addPermanentlyDeletedRecord(rec);
            setPermanentlyDeleted((prev) => [rec, ...prev.filter((r) => r.id !== rec.id)]);
            setDrawings((prev) => prev.filter((d) => d.id !== item.id));
          }
        }

        if (deletedImagesCount > 0 && meta) {
          const nextImages = Math.max(0, meta.totalImages - deletedImagesCount);
          const nextBytes = Math.max(0, meta.totalBytes - deletedBytes);
          setMeta((prev) => (prev ? { ...prev, totalImages: nextImages, totalBytes: nextBytes } : prev));
          await updateArchiveMetaDoc({ totalImages: nextImages, totalBytes: nextBytes });
        }

        // Permanent deletion cannot be undone — clear undo/redo stacks to keep invariants pure
        setUndoStack([]);
        setRedoStack([]);
        flashToast(`Permanently deleted ${selected.length} item(s)`);
      } else {
        const drawingIds = selected.filter((s) => s.itemType === 'drawing').map((s) => s.id);
        if (drawingIds.length === 0) return;
        const idSet = new Set(drawingIds);

        // Move to Trash if in 'all' OR Ctrl+Delete (forceToTrash)
        if (activeCategory.kind === 'all' || forceToTrash) {
          const now = Date.now();
          setDrawings((prev) =>
            prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: true, trashedAt: now } : d)),
          );
          await updateDrawingsTrashState(drawingIds, true, now);
          pushUndo({
            label: `Trash ${drawingIds.length} image(s)`,
            undo: async () => {
              setDrawings((prev) =>
                prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: false, trashedAt: 0 } : d)),
              );
              await updateDrawingsTrashState(drawingIds, false, 0);
            },
            redo: async () => {
              setDrawings((prev) =>
                prev.map((d) => (idSet.has(d.id) ? { ...d, trashed: true, trashedAt: now } : d)),
              );
              await updateDrawingsTrashState(drawingIds, true, now);
            },
          });
          flashToast(`Moved ${drawingIds.length} to trash`);
        } else if (activeCategory.kind === 'collection' && activeCollectionObj) {
          if (activeCollectionObj.locked) {
            flashToast('original is locked (use Ctrl+Delete to move to trash)');
            return;
          }
          const prevIds = [...activeCollectionObj.drawingIds];
          const nextIds = prevIds.filter((id) => !idSet.has(id));
          setCollections((prev) =>
            prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: nextIds } : c)),
          );
          await updateCollectionField(activeCollectionObj.id, { drawingIds: nextIds });
          pushUndo({
            label: `Remove from ${activeCollectionObj.name}`,
            undo: async () => {
              setCollections((prev) =>
                prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: prevIds } : c)),
              );
              await updateCollectionField(activeCollectionObj.id, { drawingIds: prevIds });
            },
            redo: async () => {
              setCollections((prev) =>
                prev.map((c) => (c.id === activeCollectionObj.id ? { ...c, drawingIds: nextIds } : c)),
              );
              await updateCollectionField(activeCollectionObj.id, { drawingIds: nextIds });
            },
          });
          flashToast(`Removed ${drawingIds.length} from ${activeCollectionObj.name}`);
        } else if (activeCategory.kind === 'tag' && activeTagObj) {
          const affected = drawings.filter((d) => idSet.has(d.id));
          const prevSnaps = affected.map((d) => ({ id: d.id, tagIds: [...d.tagIds] }));
          setDrawings((prev) =>
            prev.map((d) =>
              idSet.has(d.id) ? { ...d, tagIds: d.tagIds.filter((t) => t !== activeTagObj.id) } : d,
            ),
          );
          for (const s of prevSnaps) {
            await updateDrawingTags(
              s.id,
              s.tagIds.filter((t) => t !== activeTagObj.id),
            );
          }
          pushUndo({
            label: `Remove tag ${activeTagObj.name}`,
            undo: async () => {
              setDrawings((prev) =>
                prev.map((d) => {
                  const s = prevSnaps.find((p) => p.id === d.id);
                  return s ? { ...d, tagIds: s.tagIds } : d;
                }),
              );
              for (const s of prevSnaps) await updateDrawingTags(s.id, s.tagIds);
            },
            redo: async () => {
              setDrawings((prev) =>
                prev.map((d) =>
                  idSet.has(d.id)
                    ? { ...d, tagIds: d.tagIds.filter((t) => t !== activeTagObj.id) }
                    : d,
                ),
              );
              for (const s of prevSnaps) {
                await updateDrawingTags(
                  s.id,
                  s.tagIds.filter((t) => t !== activeTagObj.id),
                );
              }
            },
          });
          flashToast(`Removed ${drawingIds.length} from tag ${activeTagObj.name}`);
        }
      }

      // Subsequent item becomes current
      const remaining = middleItems.filter((it) => !selectedKeySet.has(it.key));
      if (remaining.length > 0) {
        const nextIdx = Math.min(Math.max(0, firstIdx), remaining.length - 1);
        setMiddleCurrentIndex(nextIdx);
        setMiddleSelectedKeys(new Set([remaining[nextIdx].key]));
      } else {
        setMiddleCurrentIndex(-1);
        setMiddleSelectedKeys(new Set());
        if (viewLevel === 'bottom') setViewLevel('middle');
      }
    },
    [
      viewLevel,
      topCurrentKey,
      getSelectedMiddleItems,
      middleItems,
      activeCategory,
      activeCollectionObj,
      activeTagObj,
      drawings,
      meta,
      pushUndo,
      flashToast,
    ],
  );

  const handleEmptyTrash = useCallback(async () => {
    const trashedDrawingsList = drawings.filter((d) => d.trashed);
    const trashedColsList = collections.filter((c) => c.trashed && !c.locked);
    const trashedTagsList = tags.filter((t) => t.trashed);

    let deletedBytes = 0;
    for (const c of trashedColsList) await permanentlyDeleteCollectionDoc(c.id);
    for (const t of trashedTagsList) await permanentlyDeleteTagDoc(t.id);

    const newPermRecords: PermanentlyDeletedRecord[] = [];
    for (const d of trashedDrawingsList) {
      if (meta?.workerUploadUrl && d.r2Key) {
        try {
          await deleteFromR2Worker(meta.workerUploadUrl, d.r2Key);
        } catch {
          // ignore
        }
      }
      await permanentlyDeleteDrawingDoc(d.id);
      deletedBytes += d.sizeBytes;
      const rec: PermanentlyDeletedRecord = {
        id: d.id,
        originalFilename: d.originalFilename,
        originalPath: d.originalPath,
        r2Key: d.r2Key,
        r2PreviewUrl: getPreview500Url(d, meta) || '',
        deletedAt: Date.now(),
      };
      await addPermanentlyDeletedRecord(rec);
      newPermRecords.push(rec);
    }

    setCollections((prev) => prev.filter((c) => !c.trashed || c.locked));
    setTags((prev) => prev.filter((t) => !t.trashed));
    setDrawings((prev) => prev.filter((d) => !d.trashed));
    setPermanentlyDeleted((prev) => [...newPermRecords, ...prev]);

    if (meta && trashedDrawingsList.length > 0) {
      const nextImages = Math.max(0, meta.totalImages - trashedDrawingsList.length);
      const nextBytes = Math.max(0, meta.totalBytes - deletedBytes);
      setMeta({ ...meta, totalImages: nextImages, totalBytes: nextBytes });
      await updateArchiveMetaDoc({ totalImages: nextImages, totalBytes: nextBytes });
    }

    setUndoStack([]);
    setRedoStack([]);
    flashToast('Trash emptied permanently');
  }, [drawings, collections, tags, meta, flashToast]);

  // Undo / Redo handlers
  const handleUndo = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    await last.undo();
    setRedoStack((prev) => [...prev, last]);
    flashToast(`Undid: ${last.label}`);
  }, [undoStack, flashToast]);

  const handleRedo = useCallback(async () => {
    const last = redoStack[redoStack.length - 1];
    if (!last) return;
    setRedoStack((prev) => prev.slice(0, -1));
    await last.redo();
    setUndoStack((prev) => [...prev, last]);
    flashToast(`Redid: ${last.label}`);
  }, [redoStack, flashToast]);

  // 'v' toggle ONLY in Middle View
  const handleToggleLastMiddleView = useCallback(() => {
    if (viewLevel !== 'middle' || !prevMiddleCategory) return;
    const target = prevMiddleCategory;
    setPrevMiddleCategory(activeCategory);
    enterCategory(target, false);
  }, [viewLevel, prevMiddleCategory, activeCategory, enterCategory]);

  // Create collection or tag in Top View ('n')
  const handleTopCommitCreate = useCallback(
    async (kind: 'collection' | 'tag', name: string) => {
      if (!user) return;
      setTopCreatingKind(null);
      const now = Date.now();
      if (kind === 'collection') {
        const col: ArchiveCollection = {
          id: makeId('col'),
          ownerId: user.uid,
          name,
          drawingIds: [],
          locked: false,
          isAiSuggested: false,
          trashed: false,
          trashedAt: 0,
          lastViewedAt: now,
          createdAtMs: now,
          updatedAtMs: now,
        };
        setCollections((prev) => [col, ...prev]);
        await createCollectionDoc(col);
        setTopCurrentKey(`collection:${col.id}`);
        setTopSelectedKeys(new Set([`collection:${col.id}`]));
      } else {
        const tag: ArchiveTag = {
          id: makeId('tag'),
          ownerId: user.uid,
          name,
          trashed: false,
          trashedAt: 0,
          lastViewedAt: now,
          createdAtMs: now,
          updatedAtMs: now,
        };
        setTags((prev) => [tag, ...prev]);
        await createTagDoc(tag);
        setTopCurrentKey(`tag:${tag.id}`);
        setTopSelectedKeys(new Set([`tag:${tag.id}`]));
      }
    },
    [user],
  );

  // Create collection or tag FROM SELECTION in Middle View ('n') -> enters it & sets prevMiddleCategory so 'v' jumps back!
  const handleMiddleCommitCreate = useCallback(
    async (kind: 'collection' | 'tag', name: string) => {
      if (!user) return;
      setShowMiddleCreateModal(false);
      const selectedDrawings = getSelectedMiddleItems()
        .filter((it) => it.itemType === 'drawing')
        .map((it) => it.id);
      const now = Date.now();

      if (kind === 'collection') {
        const col: ArchiveCollection = {
          id: makeId('col'),
          ownerId: user.uid,
          name,
          drawingIds: selectedDrawings,
          locked: false,
          isAiSuggested: false,
          trashed: false,
          trashedAt: 0,
          lastViewedAt: now,
          createdAtMs: now,
          updatedAtMs: now,
        };
        setCollections((prev) => [col, ...prev]);
        await createCollectionDoc(col);
        setPrevMiddleCategory(activeCategory);
        enterCategory({ kind: 'collection', id: col.id }, false);
      } else {
        const tag: ArchiveTag = {
          id: makeId('tag'),
          ownerId: user.uid,
          name,
          trashed: false,
          trashedAt: 0,
          lastViewedAt: now,
          createdAtMs: now,
          updatedAtMs: now,
        };
        setTags((prev) => [tag, ...prev]);
        await createTagDoc(tag);

        const selSet = new Set(selectedDrawings);
        setDrawings((prev) =>
          prev.map((d) => (selSet.has(d.id) ? { ...d, tagIds: [...d.tagIds, tag.id] } : d)),
        );
        for (const id of selectedDrawings) {
          const d = drawings.find((x) => x.id === id);
          if (d) await updateDrawingTags(id, [...d.tagIds, tag.id]);
        }

        setPrevMiddleCategory(activeCategory);
        enterCategory({ kind: 'tag', id: tag.id }, false);
      }
    },
    [user, getSelectedMiddleItems, activeCategory, enterCategory, drawings],
  );

  // Escape hierarchy: Tagging Mode -> Modals -> Multi-Selection -> Up a level!
  const handleEscape = useCallback(() => {
    if (taggingOpen) {
      setTaggingOpen(false);
      return;
    }
    if (showMiddleCreateModal) {
      setShowMiddleCreateModal(false);
      return;
    }
    if (topCreatingKind) {
      setTopCreatingKind(null);
      return;
    }
    if (ingestOpen) {
      setIngestOpen(false);
      return;
    }
    if (cloudflareOpen) {
      setCloudflareOpen(false);
      return;
    }

    if (viewLevel === 'bottom') {
      // Escaping to Middle View keeps the image current!
      setViewLevel('middle');
      window.requestAnimationFrame(() => middleScrollToIndexRef.current(middleCurrentIndex));
      return;
    }

    if (viewLevel === 'middle') {
      if (middleSelectedKeys.size > 1 || mobileCtrlArmed || mobileShiftArmed) {
        const cur = middleItems[middleCurrentIndex];
        setMiddleSelectedKeys(cur ? new Set([cur.key]) : new Set());
        setMobileCtrlArmed(false);
        setMobileShiftArmed(false);
        return;
      }
      // Escaping from Middle View to Top View keeps that tag/collection/all/trash as current!
      const returnKey = categoryToTopKey(activeCategory);
      setTopCurrentKey(returnKey);
      setTopSelectedKeys(new Set([returnKey]));
      setViewLevel('top');
      window.requestAnimationFrame(() => topScrollToKeyRef.current(returnKey));
      return;
    }

    if (viewLevel === 'top' && topSelectedKeys.size > 1) {
      setTopSelectedKeys(new Set([topCurrentKey]));
    }
  }, [
    taggingOpen,
    showMiddleCreateModal,
    topCreatingKind,
    ingestOpen,
    cloudflareOpen,
    viewLevel,
    middleCurrentIndex,
    middleSelectedKeys.size,
    mobileCtrlArmed,
    mobileShiftArmed,
    middleItems,
    activeCategory,
    topSelectedKeys.size,
    topCurrentKey,
  ]);

  // Enter action (does nothing on multi-selection outside Tagging Mode!)
  const handleEnter = useCallback(() => {
    if (taggingOpen) {
      const total = activeTagsSorted.length;
      if (total > 0) {
        const idx = ((activeTagIndex % total) + total) % total;
        void applyTagToggle(activeTagsSorted[idx].id);
      }
      return;
    }

    if (viewLevel === 'top') {
      if (topSelectedKeys.size > 1) return;
      const item = topItemsRef.current.find((i) => i.key === topCurrentKey);
      if (item) enterCategory(item.category);
      return;
    }

    if (viewLevel === 'middle') {
      if (middleSelectedKeys.size > 1) return; // Enter does nothing to a multiselection!
      if (middleCurrentIndex < 0) return;
      enterBottomAtIndex(middleCurrentIndex);
    }
  }, [
    taggingOpen,
    activeTagsSorted,
    activeTagIndex,
    applyTagToggle,
    viewLevel,
    topSelectedKeys.size,
    topCurrentKey,
    enterCategory,
    middleSelectedKeys.size,
    middleCurrentIndex,
    enterBottomAtIndex,
  ]);

  // Trigger 'n' (new collection/tag)
  const handleTriggerNew = useCallback(() => {
    if (viewLevel === 'top') {
      const curItem = topItemsRef.current.find((i) => i.key === topCurrentKey);
      if (curItem?.col === 2) setTopCreatingKind('tag');
      else setTopCreatingKind('collection');
    } else if (viewLevel === 'middle') {
      setShowMiddleCreateModal(true);
    }
  }, [viewLevel, topCurrentKey]);

  // Select All (Ctrl+A / Scan)
  const handleSelectAll = useCallback(() => {
    if (viewLevel === 'middle') {
      setMiddleSelectedKeys(new Set(middleItems.map((i) => i.key)));
    } else if (viewLevel === 'top') {
      setTopSelectedKeys(new Set(topItemsRef.current.map((i) => i.key)));
    }
  }, [viewLevel, middleItems]);

  // Navigate Top View by column (u/i, ←/→) or row (j/k, ↑/↓)
  const navigateTop = useCallback(
    (axis: 'col' | 'row', delta: -1 | 1) => {
      const items = topItemsRef.current;
      if (items.length === 0) return;
      const cur = items.find((i) => i.key === topCurrentKey) || items[0];

      let target: TopGridItem | undefined;
      if (axis === 'col') {
        const nextCol = Math.max(0, Math.min(2, cur.col + delta)) as 0 | 1 | 2;
        const inCol = items.filter((i) => i.col === nextCol);
        if (inCol.length > 0) {
          target = inCol.reduce((best, cand) =>
            Math.abs(cand.row - cur.row) < Math.abs(best.row - cur.row) ? cand : best,
          );
        }
      } else {
        const inCol = items.filter((i) => i.col === cur.col);
        const curPos = inCol.findIndex((i) => i.key === cur.key);
        const nextPos = Math.max(0, Math.min(inCol.length - 1, curPos + delta));
        target = inCol[nextPos];
      }

      if (target) {
        setTopCurrentKey(target.key);
        setTopSelectedKeys((prev) => (prev.size > 1 ? prev : new Set([target!.key])));
        topScrollToKeyRef.current(target.key);
      }
    },
    [topCurrentKey],
  );

  // Navigate Bottom View (1 image at a time)
  const navigateBottom = useCallback(
    (delta: -1 | 1) => {
      if (middleItems.length === 0) return;
      const next = Math.max(0, Math.min(middleItems.length - 1, middleCurrentIndex + delta));
      const item = middleItems[next];
      if (!item || item.itemType !== 'drawing') return;
      setMiddleCurrentIndex(next);
      setMiddleSelectedKeys(new Set([item.key]));
    },
    [middleItems, middleCurrentIndex],
  );

  // 2-Finger Pinch-Zoom Navigation (both touchscreen & trackpad/wheel)
  usePinchZoom({
    enabled: Boolean(user) && !ingestOpen && !cloudflareOpen && !showMiddleCreateModal,
    onZoomOut: () => {
      if (viewLevel === 'bottom' || viewLevel === 'middle') {
        handleEscape();
      }
    },
    onZoomIn: (targetEl) => {
      if (viewLevel === 'top') {
        const kind = targetEl?.dataset.zoomKind;
        const id = targetEl?.dataset.zoomId || '';
        if (kind === 'all' || kind === 'trash') {
          enterCategory({ kind });
          return;
        }
        if ((kind === 'collection' || kind === 'tag') && id) {
          enterCategory({ kind, id });
          return;
        }
        handleEnter();
      } else if (viewLevel === 'middle') {
        const idxStr = targetEl?.dataset.zoomIndex;
        if (idxStr !== undefined) {
          const parsed = Number(idxStr);
          if (Number.isFinite(parsed) && parsed >= 0) {
            enterBottomAtIndex(parsed);
            return;
          }
        }
        if (middleCurrentIndex >= 0) {
          enterBottomAtIndex(middleCurrentIndex);
        }
      }
    },
  });

  // Global keyboard handler
  useEffect(() => {
    if (!user) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isEditingText || ingestOpen || cloudflareOpen) return;

      const key = e.key;
      const lower = key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const shift = e.shiftKey;

      // Undo / Redo
      if (ctrl && lower === 'z') {
        e.preventDefault();
        if (shift) void handleRedo();
        else void handleUndo();
        return;
      }

      // Select All (Ctrl+A)
      if (ctrl && lower === 'a') {
        e.preventDefault();
        handleSelectAll();
        return;
      }

      // Standard Ctrl+C / X / V
      if (ctrl && lower === 'c') {
        e.preventDefault();
        handleCopy();
        return;
      }
      if (ctrl && lower === 'x') {
        e.preventDefault();
        void handleCut();
        return;
      }
      if (ctrl && lower === 'v') {
        e.preventDefault();
        void handlePaste();
        return;
      }

      // Delete / Backspace (Ctrl+Delete moves straight to Trash!)
      if (key === 'Delete' || key === 'Backspace') {
        e.preventDefault();
        void handleDelete(ctrl);
        return;
      }

      // Escape
      if (key === 'Escape') {
        e.preventDefault();
        handleEscape();
        return;
      }

      // Enter
      if (key === 'Enter') {
        e.preventDefault();
        handleEnter();
        return;
      }

      // Overlaid Tagging Mode ('t' / Shift+T in Middle & Bottom views)
      if (lower === 't' && !ctrl && (viewLevel === 'middle' || viewLevel === 'bottom')) {
        e.preventDefault();
        if (!taggingOpen) {
          setTaggingOpen(true);
        } else {
          setActiveTagIndex((idx) => idx + (shift ? -1 : 1));
        }
        return;
      }

      // 'v' toggle previous Middle View (ONLY in Middle View!)
      if (lower === 'v' && !ctrl && viewLevel === 'middle') {
        e.preventDefault();
        handleToggleLastMiddleView();
        return;
      }

      // 'n' create new collection/tag
      if (lower === 'n' && !ctrl && (viewLevel === 'top' || viewLevel === 'middle')) {
        e.preventDefault();
        handleTriggerNew();
        return;
      }

      // Vim-style clipboard shortcuts: y (yank/copy), d (cut), p (paste)
      if (lower === 'y' && !ctrl) {
        e.preventDefault();
        handleCopy();
        return;
      }
      if (lower === 'd' && !ctrl) {
        e.preventDefault();
        void handleCut();
        return;
      }
      if (lower === 'p' && !ctrl) {
        e.preventDefault();
        void handlePaste();
        return;
      }

      // Directional navigation: u/i, j/k, and duplicate Arrow keys
      const isNavKey =
        lower === 'u' ||
        lower === 'i' ||
        lower === 'j' ||
        lower === 'k' ||
        key === 'ArrowLeft' ||
        key === 'ArrowRight' ||
        key === 'ArrowUp' ||
        key === 'ArrowDown';

      if (!isNavKey) return;
      e.preventDefault();

      if (taggingOpen) {
        const delta =
          lower === 'u' || lower === 'j' || key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
        setActiveTagIndex((idx) => idx + delta);
        return;
      }

      if (viewLevel === 'top') {
        // Top View: u/i (& ←/→) = columns, j/k (& ↑/↓) = rows
        if (lower === 'u' || key === 'ArrowLeft') navigateTop('col', -1);
        else if (lower === 'i' || key === 'ArrowRight') navigateTop('col', 1);
        else if (lower === 'j' || key === 'ArrowUp') navigateTop('row', -1);
        else if (lower === 'k' || key === 'ArrowDown') navigateTop('row', 1);
        return;
      }

      if (viewLevel === 'middle') {
        // Middle View: opposite of Top -> u/i (& ↑/↓) = rows, j/k (& ←/→) = columns
        const cols = middleMeasureColsRef.current();
        const useShift = shift || mobileShiftArmed;
        const useCtrl = ctrl || mobileCtrlArmed;

        if (lower === 'j' || key === 'ArrowLeft') {
          navigateMiddleTo(middleCurrentIndex - 1, useShift, useCtrl);
        } else if (lower === 'k' || key === 'ArrowRight') {
          navigateMiddleTo(middleCurrentIndex + 1, useShift, useCtrl);
        } else if (lower === 'u' || key === 'ArrowUp') {
          if (middleCurrentIndex <= 0) navigateMiddleTo(-1, useShift, useCtrl);
          else navigateMiddleTo(Math.max(-1, middleCurrentIndex - cols), useShift, useCtrl);
        } else if (lower === 'i' || key === 'ArrowDown') {
          if (middleCurrentIndex === -1) navigateMiddleTo(0, useShift, useCtrl);
          else navigateMiddleTo(middleCurrentIndex + cols, useShift, useCtrl);
        }
        return;
      }

      if (viewLevel === 'bottom') {
        // Bottom View: redundant 2 directions (prev / next)
        if (lower === 'u' || lower === 'j' || key === 'ArrowLeft' || key === 'ArrowUp') {
          navigateBottom(-1);
        } else {
          navigateBottom(1);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    user,
    ingestOpen,
    cloudflareOpen,
    viewLevel,
    taggingOpen,
    middleCurrentIndex,
    mobileShiftArmed,
    mobileCtrlArmed,
    handleUndo,
    handleRedo,
    handleSelectAll,
    handleCopy,
    handleCut,
    handlePaste,
    handleDelete,
    handleEscape,
    handleEnter,
    handleToggleLastMiddleView,
    handleTriggerNew,
    navigateTop,
    navigateMiddleTo,
    navigateBottom,
  ]);

  // Applied tags set for currently selected drawings (for TaggingOverlay checkmarks)
  const appliedTagIdsForOverlay = useMemo(() => {
    const selected = getSelectedMiddleItems()
      .map((it) => it.drawing)
      .filter((d): d is Drawing => Boolean(d));
    if (selected.length === 0) return new Set<string>();
    const common = new Set<string>(selected[0].tagIds);
    for (let i = 1; i < selected.length; i++) {
      const s = new Set(selected[i].tagIds);
      for (const tid of Array.from(common)) {
        if (!s.has(tid)) common.delete(tid);
      }
    }
    return common;
  }, [getSelectedMiddleItems]);

  // Auth loading / Private sign-in screen
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] text-xs font-mono">
        loading…
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--fg)]">
        <header className="h-11 px-4 flex items-center justify-end border-b border-[var(--border)]">
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            aria-label="Toggle light and dark theme"
            className="p-1.5 hover:bg-[var(--surface)] cursor-pointer"
          >
            <Eclipse size={17} />
          </button>
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full space-y-5">
            <h1 className="text-3xl font-bold tracking-tight">Drawing Archive</h1>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              Sign in with Google to open your private archive, import drawings, manage sequences
              and tags, and sync with Firestore and Cloudflare R2.
            </p>
            <button
              type="button"
              onClick={async () => {
                setAuthError('');
                try {
                  await signInWithPopup(auth, googleProvider);
                } catch (err) {
                  setAuthError(err instanceof Error ? err.message : String(err));
                }
              }}
              className="px-4 py-2.5 text-sm font-medium border border-[var(--fg)] hover:bg-[var(--fg)] hover:text-[var(--bg)] transition-colors cursor-pointer"
            >
              Sign in with Google
            </button>
            {authError && <p className="text-xs font-mono text-[var(--muted)]">{authError}</p>}
          </div>
        </main>
      </div>
    );
  }

  const currentBottomDrawing =
    viewLevel === 'bottom' && middleCurrentIndex >= 0
      ? middleItems[middleCurrentIndex]?.drawing ?? null
      : null;

  const selectedDownloadCount = getSelectedMiddleItems().filter(
    (it) => it.itemType === 'drawing',
  ).length;

  // Context-aware mobile HUD flags
  const canEscape =
    taggingOpen ||
    showMiddleCreateModal ||
    Boolean(topCreatingKind) ||
    viewLevel !== 'top' ||
    topSelectedKeys.size > 1;
  const canEnter =
    taggingOpen ||
    (viewLevel === 'top' && topSelectedKeys.size <= 1) ||
    (viewLevel === 'middle' && middleSelectedKeys.size <= 1 && middleCurrentIndex >= 0);
  const canCopy =
    (viewLevel === 'middle' || viewLevel === 'bottom') && selectedDownloadCount > 0;
  const canCut = canCopy && !isLockedOriginal && activeCategory.kind !== 'trash';
  const canPaste =
    Boolean(clipboard && clipboard.ids.length > 0) &&
    !(viewLevel !== 'top' && isLockedOriginal) &&
    activeCategory.kind !== 'trash';
  const canDelete =
    (viewLevel === 'top' &&
      (topCurrentKey.startsWith('collection:') || topCurrentKey.startsWith('tag:'))) ||
    ((viewLevel === 'middle' || viewLevel === 'bottom') &&
      getSelectedMiddleItems().length > 0 &&
      !isLockedOriginal);
  const canCtrlDelete =
    (viewLevel === 'middle' || viewLevel === 'bottom') &&
    (activeCategory.kind === 'collection' || activeCategory.kind === 'tag') &&
    selectedDownloadCount > 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden">
      {/* Shared Top Bar in BOTH Middle View and Bottom View (includes Download & Eclipse) */}
      {(viewLevel === 'middle' || viewLevel === 'bottom') && (
        <TopBar
          activeCategory={activeCategory}
          collections={collections}
          tags={tags}
          selectedCount={selectedDownloadCount}
          isDark={isDark}
          onSelectCategory={(cat) => enterCategory(cat)}
          onGoTop={() => {
            const returnKey = categoryToTopKey(activeCategory);
            setTopCurrentKey(returnKey);
            setTopSelectedKeys(new Set([returnKey]));
            setViewLevel('top');
          }}
          onDownloadSelected={() => void handleDownloadSelected()}
          onToggleTheme={() => setIsDark((d) => !d)}
        />
      )}

      {viewLevel === 'top' ? (
        <TopView
          drawings={drawings}
          collections={collections}
          tags={tags}
          meta={meta}
          coverSeed={coverSeed}
          currentKey={topCurrentKey}
          selectedKeys={topSelectedKeys}
          creatingKind={topCreatingKind}
          isDark={isDark}
          onCurrentKeyChange={(key) => {
            setTopCurrentKey(key);
            setTopSelectedKeys((prev) => (prev.size > 1 ? prev : new Set([key])));
          }}
          onEnterCategory={(cat) => enterCategory(cat)}
          onRenameCollection={async (id, name) => {
            setCollections((prev) => prev.map((c) => (c.id === id ? { ...c, name } : c)));
            await updateCollectionField(id, { name });
          }}
          onRenameTag={async (id, name) => {
            setTags((prev) => prev.map((t) => (t.id === id ? { ...t, name } : t)));
            await updateTagField(id, { name });
          }}
          onCommitCreate={(kind, name) => void handleTopCommitCreate(kind, name)}
          onCancelCreate={() => setTopCreatingKind(null)}
          onOpenIngest={() => setIngestOpen(true)}
          onOpenCloudflare={() => setCloudflareOpen(true)}
          onToggleTheme={() => setIsDark((d) => !d)}
          onSignOut={() => void signOut(auth)}
          registerScrollToKey={(fn) => {
            topScrollToKeyRef.current = fn;
          }}
          onItemsComputed={(items) => {
            topItemsRef.current = items;
          }}
        />
      ) : viewLevel === 'middle' ? (
        <MiddleView
          activeCategory={activeCategory}
          categoryTitle={categoryTitle}
          isLockedOriginal={isLockedOriginal}
          items={middleItems}
          allDrawings={drawings}
          meta={meta}
          coverSeed={coverSeed}
          pageIndex={middlePageIndex}
          pageSize={middlePageSize}
          currentIndex={middleCurrentIndex}
          selectedKeys={middleSelectedKeys}
          permanentlyDeleted={permanentlyDeleted}
          showCreateModal={showMiddleCreateModal}
          onPageChange={(p) => {
            setMiddlePageIndex(p);
            const firstOnPage = p * middlePageSize;
            setMiddleCurrentIndex(firstOnPage);
            if (middleItems[firstOnPage]) {
              setMiddleSelectedKeys((prev) =>
                prev.size > 1 ? prev : new Set([middleItems[firstOnPage].key]),
              );
            }
          }}
          onPageSizeChange={(sz) => {
            setMiddlePageSize(sz);
            setMiddlePageIndex(0);
          }}
          onScrollCurrentIndex={handleMiddleScrollCurrent}
          onClickItem={handleMiddleClickItem}
          onLongHoldItem={(idx) => enterBottomAtIndex(idx)}
          onReshuffleAll={() => setAllShuffleSeed(Math.floor(Math.random() * 1_000_000))}
          onEmptyTrash={() => void handleEmptyTrash()}
          onPrunePermanentlyDeleted={(id) => {
            setPermanentlyDeleted((prev) => prev.filter((r) => r.id !== id));
            void removePermanentlyDeletedRecord(id);
          }}
          onCommitMiddleCreate={(kind, name) => void handleMiddleCommitCreate(kind, name)}
          onCancelMiddleCreate={() => setShowMiddleCreateModal(false)}
          registerScrollToIndex={(fn) => {
            middleScrollToIndexRef.current = fn;
          }}
          registerMeasureCols={(fn) => {
            middleMeasureColsRef.current = fn;
          }}
        />
      ) : (
        <BottomView
          drawing={currentBottomDrawing}
          index={Math.max(0, middleCurrentIndex)}
          total={middleItems.length}
          tags={tags}
          meta={meta}
          onNavigate={navigateBottom}
          onRemoveTag={(drawingId, tagId) => void applyTagToggle(tagId, true, drawingId)}
        />
      )}

      {/* 3-Tag Overlay ('t' in Middle & Bottom Views) */}
      <TaggingOverlay
        open={taggingOpen && (viewLevel === 'middle' || viewLevel === 'bottom')}
        tags={activeTagsSorted}
        activeIndex={activeTagIndex}
        appliedTagIds={appliedTagIdsForOverlay}
        onStep={(delta) => setActiveTagIndex((i) => i + delta)}
        onToggleTag={(tagId) => void applyTagToggle(tagId)}
        onClose={() => setTaggingOpen(false)}
      />

      {/* 7-Row Context-Aware Lucide Mobile HUD */}
      <MobileHud
        viewLevel={viewLevel}
        activeCategory={activeCategory}
        isLockedOriginal={isLockedOriginal}
        canEscape={canEscape}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        hasPrevMiddleView={Boolean(prevMiddleCategory)}
        canEnter={canEnter}
        canSelectAll={viewLevel === 'middle' && middleItems.length > 0}
        canCreateNew={viewLevel === 'top' || viewLevel === 'middle'}
        canCopy={canCopy}
        canCut={canCut}
        canPaste={canPaste}
        canDelete={canDelete}
        canCtrlDelete={canCtrlDelete}
        ctrlArmed={mobileCtrlArmed}
        shiftArmed={mobileShiftArmed}
        taggingOpen={taggingOpen}
        onEscape={handleEscape}
        onUndo={() => void handleUndo()}
        onRedo={() => void handleRedo()}
        onToggleLastView={handleToggleLastMiddleView}
        onToggleTagMode={() => setTaggingOpen((o) => !o)}
        onEnter={handleEnter}
        onSelectAll={handleSelectAll}
        onCreateNew={handleTriggerNew}
        onCopy={handleCopy}
        onCut={() => void handleCut()}
        onPaste={() => void handlePaste()}
        onDelete={() => void handleDelete(false)}
        onCtrlDelete={() => void handleDelete(true)}
        onToggleCtrl={() => setMobileCtrlArmed((v) => !v)}
        onToggleShift={() => setMobileShiftArmed((v) => !v)}
        onBottomPrev={() => navigateBottom(-1)}
        onBottomNext={() => navigateBottom(1)}
      />

      {/* Import, Duplicate Scan & Gemini AI Drawer */}
      <IngestDrawer
        open={ingestOpen}
        uid={user.uid}
        drawings={drawings}
        collections={collections}
        tags={tags}
        meta={
          meta ?? {
            ownerId: user.uid,
            totalImages: drawings.length,
            totalBytes: drawings.reduce((s, d) => s + d.sizeBytes, 0),
            r2PublicBaseUrl: '',
            useCfTransform: true,
            workerUploadUrl: '',
          }
        }
        onClose={() => setIngestOpen(false)}
        onDataUpdated={() => loadArchive(user.uid)}
        onAcceptSequence={async (name, drawingIds) => {
          const now = Date.now();
          const col: ArchiveCollection = {
            id: makeId('col'),
            ownerId: user.uid,
            name,
            drawingIds,
            locked: false,
            isAiSuggested: true,
            trashed: false,
            trashedAt: 0,
            lastViewedAt: now,
            createdAtMs: now,
            updatedAtMs: now,
          };
          setCollections((prev) => [col, ...prev]);
          await createCollectionDoc(col);
          flashToast(`Created sequence "${name}"`);
        }}
      />

      {/* Cloudflare R2 $0 Free Tier + Worker + Bulk CLI + GitHub Pages Guide */}
      <CloudflareGuideDrawer
        open={cloudflareOpen}
        ownerEmail={user.email || ''}
        meta={
          meta ?? {
            ownerId: user.uid,
            totalImages: drawings.length,
            totalBytes: drawings.reduce((s, d) => s + d.sizeBytes, 0),
            r2PublicBaseUrl: '',
            useCfTransform: true,
            workerUploadUrl: '',
          }
        }
        onClose={() => setCloudflareOpen(false)}
        onSaveSettings={async (fields) => {
          setMeta((prev) => ({
            ownerId: user.uid,
            totalImages: prev?.totalImages ?? drawings.length,
            totalBytes: prev?.totalBytes ?? drawings.reduce((s, d) => s + d.sizeBytes, 0),
            ...fields,
          }));
          await updateArchiveMetaDoc(fields);
        }}
      />

      {/* Subtle transient feedback toast */}
      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 text-xs font-mono bg-[var(--fg)] text-[var(--bg)] pointer-events-none select-none">
          {toast}
        </div>
      )}
    </div>
  );
}
