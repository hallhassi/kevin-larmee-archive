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
import { downloadDrawings, pickRandomCoverId } from './lib/formatters';
import { usePinchZoom } from './hooks/usePinchZoom';
import { TopBar } from './components/TopBar';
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

const SYNTHETIC_ORIGINAL_ID = '__original__';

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
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [collections, setCollections] = useState<ArchiveCollection[]>([]);
  const [tags, setTags] = useState<ArchiveTag[]>([]);
  const [meta, setMeta] = useState<ArchiveMeta | null>(null);
  const [permanentlyDeleted, setPermanentlyDeleted] = useState<PermanentlyDeletedRecord[]>([]);

  // 3-Level View state: Top (collections + tags grid) -> Middle (collection/tag/trash grid) -> Bottom (single image)
  const [viewLevel, setViewLevel] = useState<ViewLevel>('top');
  const [activeCategory, setActiveCategory] = useState<CategoryRef>({
    kind: 'collection',
    id: SYNTHETIC_ORIGINAL_ID,
  });
  const [prevMiddleCategory, setPrevMiddleCategory] = useState<CategoryRef | null>(null);
  const hasVisitedMiddleRef = useRef(false);

  // Random seed for collection/tag cover tiles
  const [coverSeed] = useState<number>(() => Math.floor(Math.random() * 1_000_000));

  // Shared Grid focus & multi-selection (powers both Top Level and Middle View)
  const [middleCurrentIndex, setMiddleCurrentIndex] = useState<number>(0); // -1 = discrete top deselection/prepending zone
  const [middleSelectedKeys, setMiddleSelectedKeys] = useState<Set<string>>(() => new Set());
  const [shiftAnchorIndex, setShiftAnchorIndex] = useState<number | null>(null);
  const [showMiddleCreateModal, setShowMiddleCreateModal] = useState(false);
  const [createModalKind, setCreateModalKind] = useState<'collection' | 'tag'>('collection');
  const middleScrollToIndexRef = useRef<(index: number) => void>(() => {});
  const middleMeasureColsRef = useRef<() => number>(() => 4);
  const middleDesiredColXRef = useRef<number | null>(null);
  const middleStepRowRef = useRef<
    (
      fromIndex: number,
      delta: -1 | 1,
      desiredColX: number | null,
    ) => { nextIndex: number; colX: number | null }
  >((fromIndex, delta, desiredColX) => ({
    nextIndex: fromIndex + delta * middleMeasureColsRef.current(),
    colX: desiredColX,
  }));

  // Mobile keyboard HUD toggle & sticky modifier arms
  const [mobileKeyboardOpen, setMobileKeyboardOpen] = useState(false);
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

  // Keep actions quiet (no transient clipboard/action tooltip popups)
  const flashToast = useCallback((_msg: string) => {}, []);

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

  const loadArchive = useCallback(
    async (uid: string) => {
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
      }
    },
    [flashToast],
  );

  useEffect(() => {
    if (authReady && user) {
      void loadArchive(user.uid);
    }
  }, [authReady, user, loadArchive]);

  // Derived active lists
  const originalCollection = useMemo(
    () => collections.find((c) => c.locked && !c.trashed) || null,
    [collections],
  );

  const activeTagsSorted = useMemo(
    () =>
      tags
        .filter((t) => !t.trashed)
        .sort((a, b) => b.lastViewedAt - a.lastViewedAt),
    [tags],
  );

  const activeCollectionsSorted = useMemo(
    () =>
      collections
        .filter((c) => !c.trashed)
        .sort((a, b) => {
          if (a.locked && !b.locked) return -1;
          if (!a.locked && b.locked) return 1;
          return b.lastViewedAt - a.lastViewedAt;
        }),
    [collections],
  );

  const activeCollectionObj = useMemo(() => {
    if (activeCategory.kind !== 'collection' || !activeCategory.id) return null;
    if (activeCategory.id === SYNTHETIC_ORIGINAL_ID) return originalCollection;
    return collections.find((c) => c.id === activeCategory.id) || null;
  }, [activeCategory, collections, originalCollection]);

  const activeTagObj = useMemo(() => {
    if (activeCategory.kind !== 'tag' || !activeCategory.id) return null;
    return tags.find((t) => t.id === activeCategory.id) || null;
  }, [activeCategory, tags]);

  const isLockedOriginal =
    viewLevel !== 'top' &&
    activeCategory.kind === 'collection' &&
    (activeCategory.id === SYNTHETIC_ORIGINAL_ID || Boolean(activeCollectionObj?.locked));

  const oversizeTagId = useMemo(
    () => tags.find((t) => !t.trashed && t.name.toLowerCase() === 'oversize')?.id ?? null,
    [tags],
  );

  const isOversizeDrawing = useCallback(
    (d: Drawing) =>
      (oversizeTagId !== null && d.tagIds.includes(oversizeTagId)) ||
      (d.width > 0 && d.height > 0 && d.width * d.height > 100_000_000),
    [oversizeTagId],
  );

  // Top Level grid items: Collections (including locked 'original') + grey '+' tile, then Tags + grey '+' tile
  const topGridItems = useMemo<MiddleRenderItem[]>(() => {
    const activeDrawings = drawings.filter((d) => !d.trashed);
    const activeDrawingIds = activeDrawings.map((d) => d.id);
    const nonOversizeActiveIds = activeDrawings
      .filter((d) => !isOversizeDrawing(d))
      .map((d) => d.id);
    const byId = new Map(drawings.map((d) => [d.id, d]));
    const result: MiddleRenderItem[] = [];

    const hasLockedOriginal = activeCollectionsSorted.some((c) => c.locked);
    if (!hasLockedOriginal) {
      result.push({
        key: `collection:${SYNTHETIC_ORIGINAL_ID}`,
        itemType: 'collection',
        id: SYNTHETIC_ORIGINAL_ID,
        label: 'original',
        coverDrawingId: pickRandomCoverId(nonOversizeActiveIds, `col_original_${coverSeed}`),
        count: activeDrawingIds.length,
        hiddenOversize: activeDrawingIds.length > 0 && nonOversizeActiveIds.length === 0,
      });
    }

    for (const col of activeCollectionsSorted) {
      const memberIds = col.locked
        ? activeDrawingIds
        : col.drawingIds.filter((id) => {
            const d = byId.get(id);
            return d && !d.trashed;
          });
      const coverCandidateIds = col.locked
        ? nonOversizeActiveIds
        : memberIds.filter((id) => {
            const d = byId.get(id);
            return d && !isOversizeDrawing(d);
          });
      result.push({
        key: `collection:${col.id}`,
        itemType: 'collection',
        id: col.id,
        collection: col,
        label: col.name,
        coverDrawingId: pickRandomCoverId(coverCandidateIds, `col_${col.id}_${coverSeed}`),
        count: memberIds.length,
        hiddenOversize: memberIds.length > 0 && coverCandidateIds.length === 0,
      });
    }

    result.push({
      key: 'create:collection',
      itemType: 'create-collection',
      id: 'create-collection',
      label: 'new',
    });

    for (const tag of activeTagsSorted) {
      const memberDrawings = activeDrawings.filter((d) => d.tagIds.includes(tag.id));
      const coverCandidateIds = memberDrawings
        .filter((d) => !isOversizeDrawing(d))
        .map((d) => d.id);
      result.push({
        key: `tag:${tag.id}`,
        itemType: 'tag',
        id: tag.id,
        tag,
        label: tag.name,
        coverDrawingId: pickRandomCoverId(coverCandidateIds, `tag_${tag.id}_${coverSeed}`),
        count: memberDrawings.length,
        hiddenOversize: memberDrawings.length > 0 && coverCandidateIds.length === 0,
      });
    }

    result.push({
      key: 'create:tag',
      itemType: 'create-tag',
      id: 'create-tag',
      label: 'new',
    });

    return result;
  }, [activeCollectionsSorted, activeTagsSorted, drawings, coverSeed, isOversizeDrawing]);

  // Middle View grid items (for active collection, locked original, tag, or trash)
  const categoryItems = useMemo<MiddleRenderItem[]>(() => {
    const activeDrawings = drawings.filter((d) => !d.trashed);

    if (activeCategory.kind === 'trash') {
      return buildTrashEntries(drawings, collections, tags, coverSeed);
    }

    if (
      activeCategory.kind === 'collection' &&
      (activeCategory.id === SYNTHETIC_ORIGINAL_ID || activeCollectionObj?.locked)
    ) {
      const ordered = [...activeDrawings].sort((a, b) =>
        a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }),
      );
      return ordered.map((d) => ({
        key: `drawing:${d.id}`,
        itemType: 'drawing',
        id: d.id,
        drawing: d,
        directoryPath: d.directoryPath,
        hiddenOversize: isOversizeDrawing(d),
      }));
    }

    if (activeCategory.kind === 'collection' && activeCollectionObj) {
      const byId = new Map(drawings.map((d) => [d.id, d]));
      const result: MiddleRenderItem[] = [];
      for (const id of activeCollectionObj.drawingIds) {
        const d = byId.get(id);
        if (d && (!d.trashed || activeCollectionObj.trashed)) {
          result.push({
            key: `drawing:${d.id}`,
            itemType: 'drawing',
            id: d.id,
            drawing: d,
            directoryPath: d.directoryPath,
            hiddenOversize: isOversizeDrawing(d),
          });
        }
      }
      return result;
    }

    if (activeCategory.kind === 'tag' && activeTagObj) {
      const matching = drawings
        .filter((d) => (!d.trashed || activeTagObj.trashed) && d.tagIds.includes(activeTagObj.id))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      return matching.map((d) => ({
        key: `drawing:${d.id}`,
        itemType: 'drawing',
        id: d.id,
        drawing: d,
        directoryPath: d.directoryPath,
        hiddenOversize: isOversizeDrawing(d),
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
    coverSeed,
    isOversizeDrawing,
  ]);

  // Active list for whichever grid level is open (Top uses the exact same MiddleView grid & logic)
  const middleItems = viewLevel === 'top' ? topGridItems : categoryItems;

  // Keep middleCurrentIndex in bounds when list shrinks
  useEffect(() => {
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
  }, [middleItems, middleCurrentIndex]);

  // Return to Top Level, focusing the collection/tag we just exited
  const goTop = useCallback(
    (focusCat?: CategoryRef) => {
      const cat = focusCat ?? activeCategory;
      let targetIdx = 0;
      if (cat.kind === 'collection' && cat.id) {
        const found = topGridItems.findIndex((i) => i.itemType === 'collection' && i.id === cat.id);
        if (found >= 0) targetIdx = found;
      } else if (cat.kind === 'tag' && cat.id) {
        const found = topGridItems.findIndex((i) => i.itemType === 'tag' && i.id === cat.id);
        if (found >= 0) targetIdx = found;
      }
      middleDesiredColXRef.current = null;
      setViewLevel('top');
      setMiddleCurrentIndex(targetIdx);
      setMiddleSelectedKeys(topGridItems[targetIdx] ? new Set([topGridItems[targetIdx].key]) : new Set());
      setShiftAnchorIndex(null);
      setTaggingOpen(false);
    },
    [activeCategory, topGridItems],
  );

  // Enter a category into Middle View (records previous non-top place for 'view' toggling)
  const enterCategory = useCallback(
    (cat: CategoryRef, recordHistory = true) => {
      if (recordHistory && hasVisitedMiddleRef.current && !isSameCategory(activeCategory, cat)) {
        setPrevMiddleCategory(activeCategory);
      }
      hasVisitedMiddleRef.current = true;

      const now = Date.now();
      if (cat.kind === 'collection' && cat.id && cat.id !== SYNTHETIC_ORIGINAL_ID) {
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

      middleDesiredColXRef.current = null;
      setActiveCategory(cat);
      setViewLevel('middle');
      setMiddleCurrentIndex(0);
      setMiddleSelectedKeys(new Set());
      setShiftAnchorIndex(null);
      setTaggingOpen(false);
    },
    [activeCategory],
  );

  const openOriginalCollection = useCallback(() => {
    enterCategory({
      kind: 'collection',
      id: originalCollection?.id || SYNTHETIC_ORIGINAL_ID,
    });
  }, [enterCategory, originalCollection]);

  // Open create collection/tag modal
  const openCreateModal = useCallback((kind: 'collection' | 'tag') => {
    setCreateModalKind(kind);
    setShowMiddleCreateModal(true);
  }, []);

  // Enter item at index (Top -> Middle, Middle -> Bottom, or '+' -> create modal)
  const enterBottomAtIndex = useCallback(
    (idx: number) => {
      const item = middleItems[idx];
      if (!item) return;
      if (item.itemType === 'create-collection') {
        openCreateModal('collection');
        return;
      }
      if (item.itemType === 'create-tag') {
        openCreateModal('tag');
        return;
      }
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
    [middleItems, enterCategory, openCreateModal],
  );

  // Move current index & scroll target into viewport center
  const navigateMiddleTo = useCallback(
    (targetIdx: number, extendShift: boolean, toggleCtrl: boolean) => {
      const minIdx = -1;
      const maxIdx = Math.max(-1, middleItems.length - 1);
      const clamped = Math.max(minIdx, Math.min(maxIdx, targetIdx));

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
            setMiddleSelectedKeys((prev) => (prev.size > 1 ? prev : new Set([item.key])));
            setShiftAnchorIndex(null);
          }
        }
      } else if (!extendShift && !toggleCtrl) {
        // Discrete deselection/prepending zone above first item
        setMiddleSelectedKeys(new Set());
        setShiftAnchorIndex(null);
      }

      window.requestAnimationFrame(() => {
        middleScrollToIndexRef.current(clamped);
      });
    },
    [middleItems, middleCurrentIndex, shiftAnchorIndex],
  );

  // Scroll-driven current update in Grid View (no programmatic scroll)
  const handleMiddleScrollCurrent = useCallback(
    (idx: number) => {
      middleDesiredColXRef.current = null;
      setMiddleCurrentIndex(idx);
      if (idx === -1) {
        // Scrolling into discrete zone above top item deselects current single selection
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

  // Click empty background to deselect all
  const handleClearSelection = useCallback(() => {
    if (middleSelectedKeys.size > 0 || shiftAnchorIndex !== null) {
      setMiddleSelectedKeys(new Set());
      setShiftAnchorIndex(null);
    }
  }, [middleSelectedKeys.size, shiftAnchorIndex]);

  // Click handling in Top & Middle Grid Views: click-to-deselect, direct open for collections/tags & '+' tiles
  const handleMiddleClickItem = useCallback(
    (idx: number, e: React.MouseEvent) => {
      const item = middleItems[idx];
      if (!item) return;
      middleDesiredColXRef.current = null;

      if (item.itemType === 'create-collection') {
        openCreateModal('collection');
        return;
      }
      if (item.itemType === 'create-tag') {
        openCreateModal('tag');
        return;
      }

      const useShift = e.shiftKey || mobileShiftArmed;
      const useCtrl = e.ctrlKey || e.metaKey || mobileCtrlArmed;

      // Plain click on collection or tag enters it directly
      if (!useShift && !useCtrl && (item.itemType === 'collection' || item.itemType === 'tag')) {
        enterCategory(
          item.itemType === 'collection'
            ? { kind: 'collection', id: item.id }
            : { kind: 'tag', id: item.id },
        );
        return;
      }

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
          if (next.has(item.key)) next.delete(item.key);
          else next.add(item.key);
          return next;
        });
      } else {
        // Click to deselect when clicking an already-selected single item
        if (middleSelectedKeys.size === 1 && middleSelectedKeys.has(item.key)) {
          setMiddleSelectedKeys(new Set());
          setShiftAnchorIndex(null);
        } else {
          setMiddleSelectedKeys(new Set([item.key]));
          setShiftAnchorIndex(idx);
        }
      }
    },
    [
      middleItems,
      mobileShiftArmed,
      mobileCtrlArmed,
      shiftAnchorIndex,
      middleCurrentIndex,
      middleSelectedKeys,
      enterCategory,
      openCreateModal,
    ],
  );

  // Resolve currently selected MiddleRenderItems (falling back to current item in Bottom View)
  const getSelectedMiddleItems = useCallback((): MiddleRenderItem[] => {
    if (viewLevel === 'bottom') {
      const cur = middleItems[middleCurrentIndex];
      return cur ? [cur] : [];
    }
    const selected = middleItems.filter((it) => middleSelectedKeys.has(it.key));
    if (selected.length > 0) return selected;
    const cur = middleItems[middleCurrentIndex];
    return cur && cur.itemType !== 'create-collection' && cur.itemType !== 'create-tag' ? [cur] : [];
  }, [viewLevel, middleItems, middleSelectedKeys, middleCurrentIndex]);

  // Download selected drawings
  const handleDownloadSelected = useCallback(async () => {
    const selected = getSelectedMiddleItems();
    const toDownload = selected
      .map((it) => it.drawing)
      .filter((d): d is Drawing => Boolean(d));
    if (toDownload.length === 0) return;
    flashToast(`Downloading ${toDownload.length} image(s)…`);
    await downloadDrawings(toDownload, meta);
  }, [getSelectedMiddleItems, meta, flashToast]);

  // Toggle tag on selected drawings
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
    const selected = getSelectedMiddleItems();
    const drawingIds = selected.filter((s) => s.itemType === 'drawing').map((s) => s.id);
    if (drawingIds.length > 0) {
      setClipboard({
        mode: 'copy',
        itemType: 'drawing',
        ids: drawingIds,
        sourceCategory: activeCategory,
      });
      flashToast(`Copied ${drawingIds.length} image(s)`);
      return;
    }

    const firstCat = selected.find((s) => s.itemType === 'collection' || s.itemType === 'tag');
    if (firstCat && (firstCat.itemType === 'collection' || firstCat.itemType === 'tag')) {
      setClipboard({
        mode: 'copy',
        itemType: firstCat.itemType,
        ids: [firstCat.id],
        sourceCategory: null,
      });
      flashToast(`Yanked ${firstCat.label || firstCat.id}`);
    }
  }, [getSelectedMiddleItems, activeCategory, flashToast]);

  // Cut ('d' / Ctrl+X)
  const handleCut = useCallback(async () => {
    if (viewLevel === 'top') return;
    if (isLockedOriginal) {
      flashToast('original is locked (use y to copy)');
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
    }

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

  // Paste ('p' / Ctrl+V) — pastes into active collection/tag (prepending when at index -1) OR into focused collection/tag at Top Level!
  const handlePaste = useCallback(async () => {
    if (!clipboard || clipboard.itemType !== 'drawing' || clipboard.ids.length === 0) return;

    let targetCat: CategoryRef = activeCategory;
    let pastingOntoTopTile = false;
    if (viewLevel === 'top') {
      const curItem = middleItems[middleCurrentIndex];
      if (!curItem) return;
      if (curItem.itemType === 'collection') {
        targetCat = { kind: 'collection', id: curItem.id };
        pastingOntoTopTile = true;
      } else if (curItem.itemType === 'tag') {
        targetCat = { kind: 'tag', id: curItem.id };
        pastingOntoTopTile = true;
      } else {
        return;
      }
    }

    if (targetCat.kind === 'collection' && targetCat.id) {
      const col = collections.find((c) => c.id === targetCat.id);
      if (!col || col.locked || targetCat.id === SYNTHETIC_ORIGINAL_ID) {
        flashToast('Cannot paste into locked original collection');
        return;
      }

      const prevIds = [...col.drawingIds];
      const pasteSet = new Set(clipboard.ids);
      const cleaned = prevIds.filter((id) => !pasteSet.has(id));

      let insertPos: number;
      if (pastingOntoTopTile) {
        insertPos = cleaned.length;
      } else if (middleCurrentIndex === -1) {
        // Prepend above the first item!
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

      if (!pastingOntoTopTile) {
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
    }
  }, [
    clipboard,
    viewLevel,
    activeCategory,
    collections,
    tags,
    drawings,
    middleCurrentIndex,
    middleItems,
    pushUndo,
    flashToast,
  ]);

  // Context-aware Delete (forceToTrash = true for Ctrl+Delete)
  const handleDelete = useCallback(
    async (forceToTrash = false) => {
      const selected = getSelectedMiddleItems();
      if (selected.length === 0) return;

      // Top Level delete moves selected Collection(s) or Tag(s) to Trash
      if (viewLevel === 'top') {
        const now = Date.now();
        let movedCount = 0;
        for (const item of selected) {
          if (item.itemType === 'collection') {
            if (item.collection?.locked || item.id === SYNTHETIC_ORIGINAL_ID) {
              flashToast('original collection is locked');
              continue;
            }
            const colId = item.id;
            setCollections((prev) =>
              prev.map((c) => (c.id === colId ? { ...c, trashed: true, trashedAt: now } : c)),
            );
            await updateCollectionField(colId, { trashed: true, trashedAt: now });
            pushUndo({
              label: `Trash collection ${item.label || colId}`,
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
            movedCount++;
          } else if (item.itemType === 'tag') {
            const tagId = item.id;
            setTags((prev) =>
              prev.map((t) => (t.id === tagId ? { ...t, trashed: true, trashedAt: now } : t)),
            );
            await updateTagField(tagId, { trashed: true, trashedAt: now });
            pushUndo({
              label: `Trash tag ${item.label || tagId}`,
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
            movedCount++;
          }
        }
        if (movedCount > 0) flashToast(`Moved ${movedCount} item(s) to trash`);
        return;
      }

      const selectedKeySet = new Set(selected.map((s) => s.key));
      const firstIdx = middleItems.findIndex((it) => selectedKeySet.has(it.key));

      // Inside Trash: PERMANENT DELETION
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
            if (meta?.workerUploadUrl && item.drawing.r2Key) {
              try {
                await deleteFromR2Worker(meta.workerUploadUrl, item.drawing.r2Key);
              } catch {
                // continue Firestore cleanup
              }
            }
            await permanentlyDeleteDrawingDoc(item.id);
            deletedBytes += item.drawing.sizeBytes;
            deletedImagesCount++;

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

        setUndoStack([]);
        setRedoStack([]);
        flashToast(`Permanently deleted ${selected.length} item(s)`);
      } else {
        const drawingIds = selected.filter((s) => s.itemType === 'drawing').map((s) => s.id);
        if (drawingIds.length === 0) return;
        const idSet = new Set(drawingIds);

        if (forceToTrash) {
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
        } else if (isLockedOriginal) {
          flashToast('original is locked (use Ctrl+Delete to move to trash)');
          return;
        } else if (activeCategory.kind === 'collection' && activeCollectionObj) {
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
      isLockedOriginal,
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

  // 'v' / View toggle strictly between two middle-view places ('top' is never one of those places)
  const handleToggleLastMiddleView = useCallback(() => {
    if (viewLevel !== 'middle' || !prevMiddleCategory) return;
    const target = prevMiddleCategory;
    setPrevMiddleCategory(activeCategory);
    enterCategory(target, false);
  }, [viewLevel, prevMiddleCategory, activeCategory, enterCategory]);

  // Create collection or tag (includes any selected drawings when created from Middle View)
  const handleMiddleCommitCreate = useCallback(
    async (kind: 'collection' | 'tag', name: string) => {
      if (!user) return;
      setShowMiddleCreateModal(false);
      const selectedDrawings =
        viewLevel === 'middle'
          ? middleItems
              .filter((it) => middleSelectedKeys.has(it.key) && it.itemType === 'drawing')
              .map((it) => it.id)
          : [];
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
        if (viewLevel === 'middle') {
          setPrevMiddleCategory(activeCategory);
          enterCategory({ kind: 'collection', id: col.id }, false);
        }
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

        if (selectedDrawings.length > 0) {
          const selSet = new Set(selectedDrawings);
          setDrawings((prev) =>
            prev.map((d) => (selSet.has(d.id) ? { ...d, tagIds: [...d.tagIds, tag.id] } : d)),
          );
          for (const id of selectedDrawings) {
            const d = drawings.find((x) => x.id === id);
            if (d) await updateDrawingTags(id, [...d.tagIds, tag.id]);
          }
        }

        if (viewLevel === 'middle') {
          setPrevMiddleCategory(activeCategory);
          enterCategory({ kind: 'tag', id: tag.id }, false);
        }
      }
    },
    [user, viewLevel, middleItems, middleSelectedKeys, activeCategory, enterCategory, drawings],
  );

  // Escape hierarchy: Tagging -> Modals -> Bottom -> Multi-Selection -> Middle to Top -> Top clear selection
  const handleEscape = useCallback(() => {
    if (taggingOpen) {
      setTaggingOpen(false);
      return;
    }
    if (showMiddleCreateModal) {
      setShowMiddleCreateModal(false);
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
      setViewLevel('middle');
      return;
    }

    if (middleSelectedKeys.size > 1 || mobileCtrlArmed || mobileShiftArmed) {
      const cur = middleItems[middleCurrentIndex];
      setMiddleSelectedKeys(cur ? new Set([cur.key]) : new Set());
      setMobileCtrlArmed(false);
      setMobileShiftArmed(false);
      return;
    }

    if (viewLevel === 'middle') {
      goTop();
      return;
    }

    if (viewLevel === 'top' && middleSelectedKeys.size > 0) {
      setMiddleSelectedKeys(new Set());
      setShiftAnchorIndex(null);
    }
  }, [
    taggingOpen,
    showMiddleCreateModal,
    ingestOpen,
    cloudflareOpen,
    viewLevel,
    middleCurrentIndex,
    middleSelectedKeys.size,
    mobileCtrlArmed,
    mobileShiftArmed,
    middleItems,
    goTop,
  ]);

  // Enter action
  const handleEnter = useCallback(() => {
    if (taggingOpen) {
      const total = activeTagsSorted.length;
      if (total > 0) {
        const idx = ((activeTagIndex % total) + total) % total;
        void applyTagToggle(activeTagsSorted[idx].id);
      }
      return;
    }

    if (viewLevel === 'top' || viewLevel === 'middle') {
      if (middleSelectedKeys.size > 1) return;
      if (middleCurrentIndex < 0) return;
      enterBottomAtIndex(middleCurrentIndex);
    }
  }, [
    taggingOpen,
    activeTagsSorted,
    activeTagIndex,
    applyTagToggle,
    viewLevel,
    middleSelectedKeys.size,
    middleCurrentIndex,
    enterBottomAtIndex,
  ]);

  // Select All (Ctrl+A / Scan)
  const handleSelectAll = useCallback(() => {
    const selectableKeys = middleItems
      .filter((i) => i.itemType !== 'create-collection' && i.itemType !== 'create-tag')
      .map((i) => i.key);
    setMiddleSelectedKeys(new Set(selectableKeys));
  }, [middleItems]);

  // Navigate Bottom View (1 drawing at a time)
  const navigateBottom = useCallback(
    (delta: -1 | 1) => {
      if (middleItems.length === 0) return;
      let idx = middleCurrentIndex + delta;
      while (idx >= 0 && idx < middleItems.length) {
        const item = middleItems[idx];
        if (item && item.itemType === 'drawing') {
          setMiddleCurrentIndex(idx);
          setMiddleSelectedKeys(new Set([item.key]));
          return;
        }
        idx += delta;
      }
    },
    [middleItems, middleCurrentIndex],
  );

  // Discrete 'l' shortcut: silently adds current/selected drawing(s) to 'liked' collection
  const handleAddToLiked = useCallback(async () => {
    if (!user || viewLevel === 'top') return;
    const selectedIds = getSelectedMiddleItems()
      .map((it) => it.drawing?.id)
      .filter((id): id is string => Boolean(id));
    if (selectedIds.length === 0) return;

    const existingLiked = collections.find(
      (c) => !c.trashed && !c.locked && c.name.toLowerCase() === 'liked',
    );

    if (!existingLiked) {
      const now = Date.now();
      const newCol: ArchiveCollection = {
        id: makeId('col'),
        ownerId: user.uid,
        name: 'liked',
        drawingIds: Array.from(new Set(selectedIds)),
        locked: false,
        isAiSuggested: false,
        trashed: false,
        trashedAt: 0,
        lastViewedAt: now,
        createdAtMs: now,
        updatedAtMs: now,
      };
      setCollections((prev) => [newCol, ...prev]);
      await createCollectionDoc(newCol);
      pushUndo({
        label: 'like',
        undo: async () => {
          setCollections((prev) => prev.filter((c) => c.id !== newCol.id));
          await permanentlyDeleteCollectionDoc(newCol.id);
        },
        redo: async () => {
          setCollections((prev) => [newCol, ...prev]);
          await createCollectionDoc(newCol);
        },
      });
      return;
    }

    const toAdd = selectedIds.filter((id) => !existingLiked.drawingIds.includes(id));
    if (toAdd.length === 0) return;

    const prevIds = [...existingLiked.drawingIds];
    const nextIds = [...prevIds, ...toAdd];
    setCollections((prev) =>
      prev.map((c) => (c.id === existingLiked.id ? { ...c, drawingIds: nextIds } : c)),
    );
    await updateCollectionField(existingLiked.id, { drawingIds: nextIds });
    pushUndo({
      label: 'like',
      undo: async () => {
        setCollections((prev) =>
          prev.map((c) => (c.id === existingLiked.id ? { ...c, drawingIds: prevIds } : c)),
        );
        await updateCollectionField(existingLiked.id, { drawingIds: prevIds });
      },
      redo: async () => {
        setCollections((prev) =>
          prev.map((c) => (c.id === existingLiked.id ? { ...c, drawingIds: nextIds } : c)),
        );
        await updateCollectionField(existingLiked.id, { drawingIds: nextIds });
      },
    });
  }, [user, viewLevel, getSelectedMiddleItems, collections, pushUndo]);

  // 2-Finger Pinch-Zoom Navigation
  usePinchZoom({
    enabled: Boolean(user) && !ingestOpen && !cloudflareOpen && !showMiddleCreateModal,
    onZoomOut: () => {
      if (viewLevel === 'bottom') {
        setViewLevel('middle');
      } else if (viewLevel === 'middle') {
        goTop();
      }
    },
    onZoomIn: (targetEl) => {
      if (viewLevel === 'top' || viewLevel === 'middle') {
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

  // Global keyboard handler (Top Level uses exact same Middle View u/i/j/k navigation)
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

      // Delete / Backspace (Ctrl+Delete moves straight to Trash)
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

      // 'v' toggle previous Middle View
      if (lower === 'v' && !ctrl && viewLevel === 'middle') {
        e.preventDefault();
        handleToggleLastMiddleView();
        return;
      }

      // 'n' create new collection/tag
      if (lower === 'n' && !ctrl && (viewLevel === 'top' || viewLevel === 'middle')) {
        e.preventDefault();
        openCreateModal('collection');
        return;
      }

      // Vim-style clipboard shortcuts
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

      // Discrete 'l' shortcut: add current/selected drawing(s) to 'liked' collection
      if (lower === 'l' && !ctrl && !taggingOpen && (viewLevel === 'middle' || viewLevel === 'bottom')) {
        e.preventDefault();
        void handleAddToLiked();
        return;
      }

      // Directional navigation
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

      if (viewLevel === 'top' || viewLevel === 'middle') {
        const useShift = shift || mobileShiftArmed;
        const useCtrl = ctrl || mobileCtrlArmed;

        if (lower === 'j' || key === 'ArrowLeft') {
          middleDesiredColXRef.current = null;
          navigateMiddleTo(middleCurrentIndex - 1, useShift, useCtrl);
        } else if (lower === 'k' || key === 'ArrowRight') {
          middleDesiredColXRef.current = null;
          navigateMiddleTo(middleCurrentIndex + 1, useShift, useCtrl);
        } else if (lower === 'u' || key === 'ArrowUp') {
          const { nextIndex, colX } = middleStepRowRef.current(
            middleCurrentIndex,
            -1,
            middleDesiredColXRef.current,
          );
          middleDesiredColXRef.current = colX;
          navigateMiddleTo(nextIndex, useShift, useCtrl);
        } else if (lower === 'i' || key === 'ArrowDown') {
          const { nextIndex, colX } = middleStepRowRef.current(
            middleCurrentIndex,
            1,
            middleDesiredColXRef.current,
          );
          middleDesiredColXRef.current = colX;
          navigateMiddleTo(nextIndex, useShift, useCtrl);
        }
        return;
      }

      if (viewLevel === 'bottom') {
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
    openCreateModal,
    handleAddToLiked,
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
        <header className="h-11 flex items-center justify-end">
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            aria-label="Toggle light and dark theme"
            className="w-11 h-11 flex items-center justify-center hover:opacity-60 cursor-pointer"
          >
            <Eclipse size={18} />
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
              className="px-4 py-2.5 text-sm font-medium border border-[var(--fg)] hover:bg-[var(--fg)] hover:text-[var(--bg)] cursor-pointer"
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

  const drawingOnlyItems = middleItems.filter((it) => it.itemType === 'drawing');
  const bottomDrawingPos = currentBottomDrawing
    ? Math.max(0, drawingOnlyItems.findIndex((it) => it.id === currentBottomDrawing.id))
    : 0;

  const selectedDownloadCount =
    viewLevel === 'top'
      ? 0
      : getSelectedMiddleItems().filter((it) => it.itemType === 'drawing').length;

  const canCopy =
    viewLevel === 'top'
      ? getSelectedMiddleItems().some((it) => it.itemType === 'collection' || it.itemType === 'tag')
      : selectedDownloadCount > 0;
  const canCut =
    viewLevel === 'middle' && canCopy && !isLockedOriginal && activeCategory.kind !== 'trash';
  const canPaste =
    Boolean(clipboard && clipboard.ids.length > 0) &&
    !(viewLevel === 'middle' && (isLockedOriginal || activeCategory.kind === 'trash'));
  const canDelete =
    viewLevel === 'top'
      ? getSelectedMiddleItems().some(
          (it) =>
            (it.itemType === 'collection' &&
              !it.collection?.locked &&
              it.id !== SYNTHETIC_ORIGINAL_ID) ||
            it.itemType === 'tag',
        )
      : getSelectedMiddleItems().length > 0 && !isLockedOriginal;

  const hasPrevMiddleView = Boolean(prevMiddleCategory);

  const topBarNode = (
    <TopBar
      viewLevel={viewLevel}
      activeCategory={activeCategory}
      collections={collections}
      tags={tags}
      selectedCount={selectedDownloadCount}
      isDark={isDark}
      shiftLeftForMobileViewKey={mobileKeyboardOpen && viewLevel === 'middle' && hasPrevMiddleView}
      onGoTop={() => goTop()}
      onSelectOriginal={openOriginalCollection}
      onSelectCategory={(cat) => enterCategory(cat)}
      onCreateCategory={(kind) => openCreateModal(kind)}
      onDownloadSelected={() => void handleDownloadSelected()}
      onToggleTheme={() => setIsDark((d) => !d)}
      onOpenIngest={() => setIngestOpen(true)}
      onOpenCloudflare={() => setCloudflareOpen(true)}
      onSignOut={() => void signOut(auth)}
    />
  );

  const gridInstanceKey =
    viewLevel === 'top'
      ? 'top'
      : `${activeCategory.kind}:${activeCategory.id || ''}`;

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden">
      {/* Top & Middle View Top Bar (transparent, non-fixed, hover dropdowns, flush left/right sets) */}
      {viewLevel !== 'bottom' && topBarNode}

      {viewLevel === 'top' || viewLevel === 'middle' ? (
        <MiddleView
          key={gridInstanceKey}
          isTopLevel={viewLevel === 'top'}
          activeCategory={activeCategory}
          isLockedOriginal={isLockedOriginal}
          items={middleItems}
          allDrawings={drawings}
          meta={meta}
          coverSeed={coverSeed}
          currentIndex={middleCurrentIndex}
          selectedKeys={middleSelectedKeys}
          permanentlyDeleted={permanentlyDeleted}
          showCreateModal={showMiddleCreateModal}
          initialCreateKind={createModalKind}
          onScrollCurrentIndex={handleMiddleScrollCurrent}
          onClickItem={handleMiddleClickItem}
          onDoubleClickItem={(idx) => enterBottomAtIndex(idx)}
          onLongHoldItem={(idx) => enterBottomAtIndex(idx)}
          onClearSelection={handleClearSelection}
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
          registerStepRow={(fn) => {
            middleStepRowRef.current = fn;
          }}
        />
      ) : (
        <BottomView
          drawing={currentBottomDrawing}
          index={bottomDrawingPos}
          total={drawingOnlyItems.length}
          tags={tags}
          meta={meta}
          isOversize={Boolean(currentBottomDrawing && isOversizeDrawing(currentBottomDrawing))}
          header={topBarNode}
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

      {/* Flush Mobile HUD (bottom-left Keyboard toggle activates View, Tag, Undo, Redo, Select All, ctrl/shift, clipboard) */}
      <MobileHud
        viewLevel={viewLevel}
        keyboardOpen={mobileKeyboardOpen}
        hasPrevMiddleView={hasPrevMiddleView}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        canSelectAll={middleItems.some(
          (i) => i.itemType !== 'create-collection' && i.itemType !== 'create-tag',
        )}
        canCopy={canCopy}
        canCut={canCut}
        canPaste={canPaste}
        canDelete={canDelete}
        ctrlArmed={mobileCtrlArmed}
        shiftArmed={mobileShiftArmed}
        taggingOpen={taggingOpen}
        onToggleKeyboard={() => setMobileKeyboardOpen((o) => !o)}
        onToggleLastView={handleToggleLastMiddleView}
        onToggleTagMode={() => setTaggingOpen((o) => !o)}
        onUndo={() => void handleUndo()}
        onRedo={() => void handleRedo()}
        onSelectAll={handleSelectAll}
        onCopy={handleCopy}
        onCut={() => void handleCut()}
        onPaste={() => void handlePaste()}
        onDelete={() => void handleDelete(false)}
        onToggleCtrl={() => setMobileCtrlArmed((v) => !v)}
        onToggleShift={() => setMobileShiftArmed((v) => !v)}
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

    </div>
  );
}
