import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { Download, House } from 'lucide-react';
import { auth, googleProvider } from './lib/firebase';
import {
  checkIsApprovedUser,
  createCollectionDoc,
  createTagDoc,
  fetchAllArchiveData,
  isOwnerEmail,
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
import {
  copyDrawingsToExternalClipboard,
  downloadDrawings,
  downloadDrawingsAsZip,
  pickRandomCoverId,
} from './lib/formatters';
import { usePinchZoom } from './hooks/usePinchZoom';
import { TopBar } from './components/TopBar';
import { buildTrashEntries, MiddleView, type MiddleRenderItem } from './components/MiddleView';
import { BottomView } from './components/BottomView';
import { TaggingOverlay } from './components/TaggingOverlay';
import { MobileHud } from './components/MobileHud';
import { IngestDrawer } from './components/IngestDrawer';
import { CloudflareGuideDrawer } from './components/CloudflareGuideDrawer';
import { ApprovedUsersDrawer } from './components/ApprovedUsersDrawer';
import type {
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  CategoryRef,
  ClipboardState,
  Drawing,
  PermanentlyDeletedRecord,
  UndoCommand,
  UserRole,
  ViewLevel,
} from './types/archive';

const SYNTHETIC_ORIGINAL_ID = '__original__';
const NAV_STORAGE_KEY = 'archive_nav_state_v1';

interface NavSnapshot {
  viewLevel: ViewLevel;
  category: CategoryRef;
  index: number;
  itemKey: string | null;
}

function isSameCategory(a: CategoryRef | null, b: CategoryRef | null): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && (a.id || '') === (b.id || '');
}

function parseNavSnapshot(raw: unknown): NavSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const vl = obj.viewLevel;
  if (vl !== 'top' && vl !== 'middle' && vl !== 'bottom') return null;
  const cat = obj.category as Record<string, unknown> | undefined;
  if (!cat || typeof cat !== 'object') return null;
  const kind = cat.kind;
  if (kind !== 'collection' && kind !== 'tag' && kind !== 'trash') return null;
  const id = typeof cat.id === 'string' ? cat.id : undefined;
  const index =
    typeof obj.index === 'number' && Number.isFinite(obj.index) ? Math.trunc(obj.index) : 0;
  const itemKey = typeof obj.itemKey === 'string' ? obj.itemKey : null;
  return {
    viewLevel: vl,
    category: id ? { kind, id } : { kind },
    index,
    itemKey,
  };
}

function readInitialNavSnapshot(): NavSnapshot | null {
  try {
    const fromHistory = parseNavSnapshot(window.history.state?.archiveNav);
    if (fromHistory) return fromHistory;
  } catch {
    // ignore
  }
  try {
    const raw = localStorage.getItem(NAV_STORAGE_KEY);
    if (raw) return parseNavSnapshot(JSON.parse(raw));
  } catch {
    // ignore
  }
  return null;
}

function writeNavToStorage(snap: NavSnapshot): void {
  try {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(snap));
  } catch {
    // ignore
  }
}

function resolveNavSnapshotAgainstData(
  snap: NavSnapshot,
  drawingsList: Drawing[],
  collectionsList: ArchiveCollection[],
  tagsList: ArchiveTag[],
  ownerFlag: boolean,
  canEditFlag: boolean,
): {
  viewLevel: ViewLevel;
  category: CategoryRef;
  index: number;
  selectedKey: string | null;
} {
  const activeCollections = collectionsList
    .filter((c) => !c.trashed)
    .sort((a, b) => {
      if (a.locked && !b.locked) return -1;
      if (!a.locked && b.locked) return 1;
      return b.lastViewedAt - a.lastViewedAt;
    });
  const activeTags = tagsList
    .filter((t) => !t.trashed)
    .sort((a, b) => b.lastViewedAt - a.lastViewedAt);

  const buildTopKeys = (): string[] => {
    const keys: string[] = [];
    if (!activeCollections.some((c) => c.locked)) {
      keys.push(`collection:${SYNTHETIC_ORIGINAL_ID}`);
    }
    for (const c of activeCollections) keys.push(`collection:${c.id}`);
    if (canEditFlag) keys.push('create:collection');
    for (const t of activeTags) keys.push(`tag:${t.id}`);
    if (canEditFlag) keys.push('create:tag');
    if (ownerFlag) {
      keys.push('top:trash', 'top:tool-ingest', 'top:tool-cloudflare', 'top:tool-users');
    }
    return keys;
  };

  const fallbackTop = () => {
    const topKeys = buildTopKeys();
    const idx = topKeys.length > 0 ? 0 : -1;
    return {
      viewLevel: 'top' as ViewLevel,
      category: { kind: 'collection' as const, id: SYNTHETIC_ORIGINAL_ID },
      index: idx,
      selectedKey: idx >= 0 ? topKeys[idx] : null,
    };
  };

  if (snap.viewLevel === 'top') {
    const topKeys = buildTopKeys();
    if (topKeys.length === 0) return fallbackTop();
    let idx = snap.itemKey ? topKeys.indexOf(snap.itemKey) : -1;
    if (idx < 0) idx = Math.max(0, Math.min(topKeys.length - 1, snap.index));
    return {
      viewLevel: 'top',
      category: snap.category,
      index: idx,
      selectedKey: topKeys[idx] ?? null,
    };
  }

  const cat = snap.category;
  let orderedKeys: string[] = [];
  let isLockedCat = false;

  if (cat.kind === 'trash') {
    if (!ownerFlag) return fallbackTop();
    const trashEntries = buildTrashEntries(drawingsList, collectionsList, tagsList, 0);
    orderedKeys = trashEntries.map((e) => e.key);
  } else if (cat.kind === 'collection') {
    const lockedCol = collectionsList.find((c) => c.locked && !c.trashed) || null;
    const col =
      cat.id === SYNTHETIC_ORIGINAL_ID
        ? lockedCol
        : collectionsList.find((c) => c.id === cat.id) || null;
    if (cat.id === SYNTHETIC_ORIGINAL_ID || col?.locked) {
      isLockedCat = true;
      orderedKeys = drawingsList
        .filter((d) => !d.trashed)
        .sort((a, b) => a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }))
        .map((d) => `drawing:${d.id}`);
    } else if (col) {
      const byId = new Map(drawingsList.map((d) => [d.id, d]));
      for (const id of col.drawingIds) {
        const d = byId.get(id);
        if (d && (!d.trashed || col.trashed)) {
          orderedKeys.push(`drawing:${d.id}`);
        }
      }
    } else {
      return fallbackTop();
    }
  } else if (cat.kind === 'tag') {
    const tag = tagsList.find((t) => t.id === cat.id) || null;
    if (!tag) return fallbackTop();
    orderedKeys = drawingsList
      .filter((d) => (!d.trashed || tag.trashed) && d.tagIds.includes(tag.id))
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .map((d) => `drawing:${d.id}`);
  } else {
    return fallbackTop();
  }

  let idx: number;
  let selectedKey: string | null;

  if (snap.viewLevel === 'middle' && snap.index === -1 && !isLockedCat && cat.kind !== 'trash') {
    idx = -1;
    selectedKey = null;
  } else if (orderedKeys.length === 0) {
    idx = -1;
    selectedKey = null;
  } else {
    const found = snap.itemKey ? orderedKeys.indexOf(snap.itemKey) : -1;
    idx = found >= 0 ? found : Math.max(0, Math.min(orderedKeys.length - 1, snap.index));
    selectedKey = orderedKeys[idx] ?? null;
  }

  const resolvedLevel: ViewLevel =
    snap.viewLevel === 'bottom' && (idx < 0 || !selectedKey?.startsWith('drawing:'))
      ? 'middle'
      : snap.viewLevel;

  return {
    viewLevel: resolvedLevel,
    category: cat,
    index: idx,
    selectedKey,
  };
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

  // Auth & multi-role state ('public' | 'approved' | 'owner')
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [userRole, setUserRole] = useState<UserRole>('public');
  const [roleResolved, setRoleResolved] = useState(false);

  const isOwner = userRole === 'owner';
  const canEdit = userRole === 'owner' || userRole === 'approved';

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
  const lastPosByCategoryRef = useRef<Map<string, { index: number; key: string | null }>>(new Map());
  const [archiveLoaded, setArchiveLoaded] = useState(false);
  const [navRestoreNonce, setNavRestoreNonce] = useState(0);
  const hasAppliedInitialRestoreRef = useRef(false);
  const suppressNextHistoryPushRef = useRef(false);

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

  // Drawers & modals
  const [ingestOpen, setIngestOpen] = useState(false);
  const [cloudflareOpen, setCloudflareOpen] = useState(false);
  const [approvedUsersOpen, setApprovedUsersOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{
    kind: 'collection' | 'tag';
    id: string;
    name: string;
  } | null>(null);

  // Keep actions quiet (no transient clipboard/action tooltip popups)
  const flashToast = useCallback((_msg: string) => {}, []);

  const pushUndo = useCallback((cmd: UndoCommand) => {
    setUndoStack((prev) => [...prev.slice(-49), cmd]);
    setRedoStack([]);
  }, []);

  // Auth listener + role resolution (Owner vs Approved Editor vs Public)
  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, async (u) => {
      if (!active) return;
      setUser(u);
      setRoleResolved(false);
      let nextRole: UserRole = 'public';
      if (u && u.emailVerified && u.email) {
        if (isOwnerEmail(u.email)) {
          nextRole = 'owner';
        } else {
          const approved = await checkIsApprovedUser(u.email);
          if (approved) nextRole = 'approved';
        }
      }
      if (!active) return;
      setUserRole(nextRole);
      setRoleResolved(true);
      setAuthReady(true);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleSignIn = useCallback(async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      console.error('Google sign-in failed:', err);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setIngestOpen(false);
    setCloudflareOpen(false);
    setApprovedUsersOpen(false);
    setRenameTarget(null);
    setShowMiddleCreateModal(false);
    setTaggingOpen(false);
    setUndoStack([]);
    setRedoStack([]);
    setClipboard(null);
    if (activeCategory.kind === 'trash') {
      setViewLevel('top');
      setActiveCategory({ kind: 'collection', id: SYNTHETIC_ORIGINAL_ID });
    }
    try {
      await signOut(auth);
    } catch (err) {
      console.error('Sign-out failed:', err);
    }
  }, [activeCategory.kind]);

  const loadArchive = useCallback(
    async (ownerFlag: boolean, uid: string | null, canEditFlag = ownerFlag) => {
      try {
        const [data, permDel] = await Promise.all([
          fetchAllArchiveData({ isOwner: ownerFlag, uid }),
          ownerFlag
            ? getAllPermanentlyDeletedRecords().catch(() => [] as PermanentlyDeletedRecord[])
            : Promise.resolve([] as PermanentlyDeletedRecord[]),
        ]);
        setDrawings(data.drawings);
        setCollections(data.collections);
        setTags(data.tags);
        setMeta(data.meta);
        setPermanentlyDeleted(permDel);

        if (!hasAppliedInitialRestoreRef.current) {
          hasAppliedInitialRestoreRef.current = true;
          const saved = readInitialNavSnapshot();
          if (saved) {
            const resolved = resolveNavSnapshotAgainstData(
              saved,
              data.drawings,
              data.collections,
              data.tags,
              ownerFlag,
              canEditFlag,
            );
            suppressNextHistoryPushRef.current = true;
            setActiveCategory(resolved.category);
            setViewLevel(resolved.viewLevel);
            setMiddleCurrentIndex(resolved.index);
            setMiddleSelectedKeys(
              resolved.selectedKey ? new Set([resolved.selectedKey]) : new Set(),
            );
            if (resolved.viewLevel !== 'top') {
              hasVisitedMiddleRef.current = true;
            }
          }
        }
      } catch (err) {
        console.error('Archive load error:', err);
        setMeta((prev) =>
          prev ?? {
            ownerId: uid || 'public',
            totalImages: 0,
            totalBytes: 0,
            r2PublicBaseUrl: '',
            useCfTransform: true,
            workerUploadUrl: '',
          },
        );
        flashToast('Sync warning — retrying or check console');
      } finally {
        setArchiveLoaded(true);
      }
    },
    [flashToast],
  );

  // Load archive immediately for everyone (Public, Approved, Owner) and restore last position/level on reload
  useEffect(() => {
    if (authReady && roleResolved) {
      void loadArchive(isOwner, user?.uid ?? null, canEdit);
    }
  }, [authReady, roleResolved, isOwner, canEdit, user?.uid, loadArchive]);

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

    if (canEdit) {
      result.push({
        key: 'create:collection',
        itemType: 'create-collection',
        id: 'create-collection',
        label: 'new',
      });
    }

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

    if (canEdit) {
      result.push({
        key: 'create:tag',
        itemType: 'create-tag',
        id: 'create-tag',
        label: 'new',
      });
    }

    // Owner-only sections after tags: Trash, then relevant Import & AI / Cloudflare R2 / Approved Users
    if (isOwner) {
      const trashCount =
        drawings.filter((d) => d.trashed).length +
        collections.filter((c) => c.trashed).length +
        tags.filter((t) => t.trashed).length;

      result.push({
        key: 'top:trash',
        itemType: 'trash-link',
        id: 'trash',
        label: 'trash',
        count: trashCount,
      });
      result.push({
        key: 'top:tool-ingest',
        itemType: 'tool-ingest',
        id: 'tool-ingest',
        label: 'import & ai',
      });
      result.push({
        key: 'top:tool-cloudflare',
        itemType: 'tool-cloudflare',
        id: 'tool-cloudflare',
        label: 'cloudflare r2',
      });
      result.push({
        key: 'top:tool-users',
        itemType: 'tool-users',
        id: 'tool-users',
        label: 'approved users',
      });
    }

    return result;
  }, [
    activeCollectionsSorted,
    activeTagsSorted,
    drawings,
    collections,
    tags,
    coverSeed,
    isOversizeDrawing,
    canEdit,
    isOwner,
  ]);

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

  // Keep middleCurrentIndex in bounds when list shrinks (only after initial archive data loads)
  useEffect(() => {
    if (!archiveLoaded) return;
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
  }, [archiveLoaded, middleItems, middleCurrentIndex]);

  // Remember the current item position for each visited Middle View category
  useEffect(() => {
    if (viewLevel === 'middle' || viewLevel === 'bottom') {
      const catKey = `${activeCategory.kind}:${activeCategory.id || ''}`;
      const curKey = middleCurrentIndex >= 0 ? middleItems[middleCurrentIndex]?.key ?? null : null;
      lastPosByCategoryRef.current.set(catKey, { index: middleCurrentIndex, key: curKey });
    }
  }, [viewLevel, activeCategory.kind, activeCategory.id, middleCurrentIndex, middleItems]);

  // Return to Top Level, focusing the collection/tag/trash we just exited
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
      } else if (cat.kind === 'trash') {
        const found = topGridItems.findIndex((i) => i.itemType === 'trash-link');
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

  // Resolve initial index & key for a category's displayed cover image (defaults to index 0 if none)
  const resolveCategoryCoverTarget = useCallback(
    (
      cat: CategoryRef,
      explicitCoverDrawingId?: string | null,
    ): { index: number; key: string | null } => {
      if (cat.kind === 'trash') return { index: 0, key: null };

      let coverId = explicitCoverDrawingId ?? null;
      if (!coverId && cat.id) {
        const topItem = topGridItems.find((it) => it.itemType === cat.kind && it.id === cat.id);
        coverId = topItem?.coverDrawingId ?? null;
      }

      const activeDrawings = drawings.filter((d) => !d.trashed);
      let orderedIds: string[] = [];

      if (cat.kind === 'collection' && cat.id) {
        const col =
          cat.id === SYNTHETIC_ORIGINAL_ID
            ? originalCollection
            : collections.find((c) => c.id === cat.id) || null;
        if (cat.id === SYNTHETIC_ORIGINAL_ID || col?.locked) {
          orderedIds = [...activeDrawings]
            .sort((a, b) =>
              a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }),
            )
            .map((d) => d.id);
        } else if (col) {
          const byId = new Map(drawings.map((d) => [d.id, d]));
          orderedIds = col.drawingIds.filter((id) => {
            const d = byId.get(id);
            return Boolean(d && (!d.trashed || col.trashed));
          });
        }
      } else if (cat.kind === 'tag' && cat.id) {
        const tag = tags.find((t) => t.id === cat.id) || null;
        if (tag) {
          orderedIds = drawings
            .filter((d) => (!d.trashed || tag.trashed) && d.tagIds.includes(tag.id))
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
            .map((d) => d.id);
        }
      }

      if (orderedIds.length === 0) return { index: 0, key: null };

      if (coverId) {
        const foundIdx = orderedIds.indexOf(coverId);
        if (foundIdx >= 0) {
          return { index: foundIdx, key: `drawing:${coverId}` };
        }
      }

      return { index: 0, key: `drawing:${orderedIds[0]}` };
    },
    [topGridItems, drawings, collections, tags, originalCollection],
  );

  // Enter a category into Middle View (records previous non-top place for 'v' toggling)
  const enterCategory = useCallback(
    (
      cat: CategoryRef,
      recordHistory = true,
      restoreSavedPosition = false,
      coverDrawingId?: string | null,
    ) => {
      if (cat.kind === 'trash' && !isOwner) return;
      if (viewLevel === 'middle' || viewLevel === 'bottom') {
        const prevCatKey = `${activeCategory.kind}:${activeCategory.id || ''}`;
        const prevItemKey =
          middleCurrentIndex >= 0 ? middleItems[middleCurrentIndex]?.key ?? null : null;
        lastPosByCategoryRef.current.set(prevCatKey, {
          index: middleCurrentIndex,
          key: prevItemKey,
        });
      }
      if (recordHistory && hasVisitedMiddleRef.current && !isSameCategory(activeCategory, cat)) {
        setPrevMiddleCategory(activeCategory);
      }
      hasVisitedMiddleRef.current = true;

      const now = Date.now();
      if (cat.kind === 'collection' && cat.id && cat.id !== SYNTHETIC_ORIGINAL_ID) {
        setCollections((prev) =>
          prev.map((c) => (c.id === cat.id ? { ...c, lastViewedAt: now } : c)),
        );
        if (canEdit) {
          void updateCollectionField(cat.id, { lastViewedAt: now });
        }
      } else if (cat.kind === 'tag' && cat.id) {
        setTags((prev) =>
          prev.map((t) => (t.id === cat.id ? { ...t, lastViewedAt: now } : t)),
        );
        if (canEdit) {
          void updateTagField(cat.id, { lastViewedAt: now });
        }
      }

      const targetKey = `${cat.kind}:${cat.id || ''}`;
      const savedPos = restoreSavedPosition ? lastPosByCategoryRef.current.get(targetKey) : undefined;
      const targetPos = savedPos ?? resolveCategoryCoverTarget(cat, coverDrawingId);
      const nextIndex = targetPos.index;
      const nextSelected =
        targetPos.index >= 0 && targetPos.key ? new Set([targetPos.key]) : new Set<string>();

      middleDesiredColXRef.current = null;
      setActiveCategory(cat);
      setViewLevel('middle');
      setMiddleCurrentIndex(nextIndex);
      setMiddleSelectedKeys(nextSelected);
      setShiftAnchorIndex(null);
      setTaggingOpen(false);
    },
    [
      viewLevel,
      activeCategory,
      middleCurrentIndex,
      middleItems,
      isOwner,
      canEdit,
      resolveCategoryCoverTarget,
    ],
  );

  const openOriginalCollection = useCallback(() => {
    enterCategory({
      kind: 'collection',
      id: originalCollection?.id || SYNTHETIC_ORIGINAL_ID,
    });
  }, [enterCategory, originalCollection]);

  // Open create collection/tag modal (Owner & Approved Editors only)
  const openCreateModal = useCallback(
    (kind: 'collection' | 'tag') => {
      if (!canEdit) return;
      setCreateModalKind(kind);
      setShowMiddleCreateModal(true);
    },
    [canEdit],
  );

  // Open rename modal for an unlocked collection or tag
  const openRenameModal = useCallback(
    (kind: 'collection' | 'tag', id: string, name: string) => {
      if (!canEdit) return;
      if (kind === 'collection') {
        const col = collections.find((c) => c.id === id);
        if (!col || col.locked) return;
      }
      setRenameTarget({ kind, id, name });
    },
    [canEdit, collections],
  );

  // Enter item at index (Top -> Middle/Tool, Middle -> Bottom, or '+' -> create modal)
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
      if (item.itemType === 'trash-link') {
        if (isOwner) enterCategory({ kind: 'trash' });
        return;
      }
      if (item.itemType === 'tool-ingest') {
        if (isOwner) setIngestOpen(true);
        return;
      }
      if (item.itemType === 'tool-cloudflare') {
        if (isOwner) setCloudflareOpen(true);
        return;
      }
      if (item.itemType === 'tool-users') {
        if (isOwner) setApprovedUsersOpen(true);
        return;
      }
      if (item.itemType === 'collection') {
        enterCategory({ kind: 'collection', id: item.id }, true, false, item.coverDrawingId);
        return;
      }
      if (item.itemType === 'tag') {
        enterCategory({ kind: 'tag', id: item.id }, true, false, item.coverDrawingId);
        return;
      }
      setMiddleCurrentIndex(idx);
      setMiddleSelectedKeys(new Set([item.key]));
      setViewLevel('bottom');
    },
    [middleItems, enterCategory, openCreateModal, isOwner],
  );

  // Move current index & scroll target into viewport center
  const navigateMiddleTo = useCallback(
    (targetIdx: number, extendShift: boolean, toggleCtrl: boolean) => {
      const canPrependHere =
        viewLevel === 'middle' && !isLockedOriginal && activeCategory.kind !== 'trash';
      const minIdx = canPrependHere ? -1 : middleItems.length > 0 ? 0 : -1;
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
            // Plain navigation cancels multi-selection and moves cleanly to the new current item
            setMiddleSelectedKeys(new Set([item.key]));
            setShiftAnchorIndex(null);
          }
        }
      } else if (!extendShift && !toggleCtrl) {
        // Discrete deselection/prepending zone above first item (unlocked Middle View collections/tags only)
        setMiddleSelectedKeys(new Set());
        setShiftAnchorIndex(null);
      }

      window.requestAnimationFrame(() => {
        middleScrollToIndexRef.current(clamped);
      });
    },
    [viewLevel, isLockedOriginal, activeCategory.kind, middleItems, middleCurrentIndex, shiftAnchorIndex],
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
      if (item.itemType === 'trash-link') {
        if (isOwner) enterCategory({ kind: 'trash' });
        return;
      }
      if (item.itemType === 'tool-ingest') {
        if (isOwner) setIngestOpen(true);
        return;
      }
      if (item.itemType === 'tool-cloudflare') {
        if (isOwner) setCloudflareOpen(true);
        return;
      }
      if (item.itemType === 'tool-users') {
        if (isOwner) setApprovedUsersOpen(true);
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
          true,
          false,
          item.coverDrawingId,
        );
        return;
      }

      if (useCtrl) {
        // Ctrl/Cmd+Click toggles selection without moving current
        setMiddleSelectedKeys((prev) => {
          const next = new Set(prev);
          if (next.has(item.key)) next.delete(item.key);
          else next.add(item.key);
          return next;
        });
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
    const nonSelectable =
      !cur ||
      cur.itemType === 'create-collection' ||
      cur.itemType === 'create-tag' ||
      cur.itemType === 'trash-link' ||
      cur.itemType === 'tool-ingest' ||
      cur.itemType === 'tool-cloudflare' ||
      cur.itemType === 'tool-users';
    return nonSelectable ? [] : [cur];
  }, [viewLevel, middleItems, middleSelectedKeys, middleCurrentIndex]);

  // Helper: resolve non-trashed drawings inside selected collection(s) and/or tag(s) for Top View zip download
  const resolveTopSelectedDrawings = useCallback((): {
    drawings: Drawing[];
    zipName: string;
  } => {
    const selected = getSelectedMiddleItems().filter(
      (it) => it.itemType === 'collection' || it.itemType === 'tag',
    );
    if (selected.length === 0) return { drawings: [], zipName: 'archive' };

    const activeDrawings = drawings.filter((d) => !d.trashed);
    const byId = new Map(activeDrawings.map((d) => [d.id, d]));
    const collected: Drawing[] = [];
    const seen = new Set<string>();

    const pushDrawing = (d: Drawing | undefined) => {
      if (!d || seen.has(d.id)) return;
      seen.add(d.id);
      collected.push(d);
    };

    for (const item of selected) {
      if (item.itemType === 'collection') {
        if (item.id === SYNTHETIC_ORIGINAL_ID || item.collection?.locked) {
          const ordered = [...activeDrawings].sort((a, b) =>
            a.originalPath.localeCompare(b.originalPath, undefined, { numeric: true }),
          );
          for (const d of ordered) pushDrawing(d);
        } else if (item.collection) {
          for (const id of item.collection.drawingIds) pushDrawing(byId.get(id));
        }
      } else if (item.itemType === 'tag') {
        const matching = activeDrawings
          .filter((d) => d.tagIds.includes(item.id))
          .sort((a, b) => b.createdAtMs - a.createdAtMs);
        for (const d of matching) pushDrawing(d);
      }
    }

    const zipName =
      selected.length === 1
        ? selected[0].label || selected[0].id
        : `archive-${selected.length}-sets`;
    return { drawings: collected, zipName };
  }, [getSelectedMiddleItems, drawings]);

  // Download selected drawings (or Top View selected collection/tag as .zip)
  const handleDownloadSelected = useCallback(async () => {
    if (viewLevel === 'top') {
      const { drawings: zipList, zipName } = resolveTopSelectedDrawings();
      if (zipList.length === 0) return;
      await downloadDrawingsAsZip(zipList, meta, zipName);
      return;
    }

    const selected = getSelectedMiddleItems();
    const toDownload = selected
      .map((it) => it.drawing)
      .filter((d): d is Drawing => Boolean(d));
    if (toDownload.length === 0) return;
    flashToast(`Downloading ${toDownload.length} image(s)…`);
    await downloadDrawings(toDownload, meta);
  }, [viewLevel, resolveTopSelectedDrawings, getSelectedMiddleItems, meta, flashToast]);

  // Toggle tag on selected drawings (Owner & Approved Editors only)
  const applyTagToggle = useCallback(
    async (tagId: string, forceRemove = false, explicitDrawingId?: string) => {
      if (!canEdit) return;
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
    [canEdit, drawings, getSelectedMiddleItems, pushUndo],
  );

  // Copy (yank: 'y' / Ctrl+C) — copies external gallery markup to system clipboard AND preserves internal clipboard
  const handleCopy = useCallback(() => {
    const selected = getSelectedMiddleItems();
    const selectedDrawings = selected
      .filter((s) => s.itemType === 'drawing' && s.drawing)
      .map((s) => s.drawing!);
    if (selectedDrawings.length > 0) {
      void copyDrawingsToExternalClipboard(selectedDrawings, meta);
      if (canEdit) {
        setClipboard({
          mode: 'copy',
          itemType: 'drawing',
          ids: selectedDrawings.map((d) => d.id),
          sourceCategory: activeCategory,
        });
      }
      flashToast(`Copied ${selectedDrawings.length} image(s)`);
      return;
    }

    const firstCat = selected.find((s) => s.itemType === 'collection' || s.itemType === 'tag');
    if (firstCat && (firstCat.itemType === 'collection' || firstCat.itemType === 'tag')) {
      const { drawings: catDrawings } = resolveTopSelectedDrawings();
      if (catDrawings.length > 0) {
        void copyDrawingsToExternalClipboard(catDrawings, meta);
      }
      if (canEdit) {
        setClipboard({
          mode: 'copy',
          itemType: firstCat.itemType,
          ids: [firstCat.id],
          sourceCategory: null,
        });
      }
      flashToast(`Yanked ${firstCat.label || firstCat.id}`);
    }
  }, [canEdit, getSelectedMiddleItems, resolveTopSelectedDrawings, meta, activeCategory, flashToast]);

  // Cut ('d' / Ctrl+X)
  const handleCut = useCallback(async () => {
    if (!canEdit) return;
    if (viewLevel === 'top') return;
    if (isLockedOriginal) {
      flashToast('original is locked (use y to copy)');
      return;
    }

    const selected = getSelectedMiddleItems();
    const selectedDrawings = selected
      .filter((s) => s.itemType === 'drawing' && s.drawing)
      .map((s) => s.drawing!);
    const drawingIds = selectedDrawings.map((d) => d.id);
    if (drawingIds.length === 0) return;

    void copyDrawingsToExternalClipboard(selectedDrawings, meta);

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
    canEdit,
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
  ]);

  // Paste ('p' / Ctrl+V) — pastes into active collection/tag (prepending when at index -1) OR into focused collection/tag at Top Level!
  const handlePaste = useCallback(async () => {
    if (!canEdit) return;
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
    canEdit,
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

  // Context-aware Delete (forceToTrash = true for Ctrl+Delete; photo trashing/deletion is owner-only)
  const handleDelete = useCallback(
    async (forceToTrash = false) => {
      if (!canEdit) return;
      const selected = getSelectedMiddleItems();
      if (selected.length === 0) return;

      // Top Level delete: Owner moves unlocked Collection(s)/Tag(s) to Trash; Approved Editors permanently delete them
      if (viewLevel === 'top') {
        const now = Date.now();
        let actedCount = 0;
        const removedKeys = new Set<string>();
        const firstIdx = middleItems.findIndex((it) => selected.some((s) => s.key === it.key));

        for (const item of selected) {
          if (item.itemType === 'collection') {
            if (item.collection?.locked || item.id === SYNTHETIC_ORIGINAL_ID) {
              flashToast('original collection is locked');
              continue;
            }
            const colId = item.id;
            removedKeys.add(item.key);
            if (isOwner) {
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
            } else {
              await permanentlyDeleteCollectionDoc(colId);
              setCollections((prev) => prev.filter((c) => c.id !== colId));
            }
            actedCount++;
          } else if (item.itemType === 'tag') {
            const tagId = item.id;
            removedKeys.add(item.key);
            if (isOwner) {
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
            } else {
              await permanentlyDeleteTagDoc(tagId);
              setTags((prev) => prev.filter((t) => t.id !== tagId));
              const affectedDrawings = drawings.filter((d) => !d.trashed && d.tagIds.includes(tagId));
              if (affectedDrawings.length > 0) {
                setDrawings((prev) =>
                  prev.map((d) =>
                    d.tagIds.includes(tagId)
                      ? { ...d, tagIds: d.tagIds.filter((t) => t !== tagId) }
                      : d,
                  ),
                );
                for (const d of affectedDrawings) {
                  await updateDrawingTags(
                    d.id,
                    d.tagIds.filter((t) => t !== tagId),
                  );
                }
              }
            }
            actedCount++;
          }
        }
        if (actedCount > 0) {
          if (!isOwner) {
            setUndoStack([]);
            setRedoStack([]);
          }
          const remaining = middleItems.filter((it) => !removedKeys.has(it.key));
          if (remaining.length > 0) {
            const nextIdx = Math.min(Math.max(0, firstIdx), remaining.length - 1);
            setMiddleCurrentIndex(nextIdx);
            setMiddleSelectedKeys(new Set([remaining[nextIdx].key]));
          } else {
            setMiddleCurrentIndex(-1);
            setMiddleSelectedKeys(new Set());
          }
          flashToast(isOwner ? `Moved ${actedCount} item(s) to trash` : `Deleted ${actedCount} item(s)`);
        }
        return;
      }

      const selectedKeySet = new Set(selected.map((s) => s.key));
      const firstIdx = middleItems.findIndex((it) => selectedKeySet.has(it.key));

      // Inside Trash: PERMANENT DELETION (Owner only)
      if (activeCategory.kind === 'trash') {
        if (!isOwner) return;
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
          if (!isOwner) return;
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
      canEdit,
      isOwner,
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
    if (!isOwner) return;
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
  }, [isOwner, drawings, collections, tags, meta, flashToast]);

  // Undo / Redo handlers
  const handleUndo = useCallback(async () => {
    if (!canEdit) return;
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    await last.undo();
    setRedoStack((prev) => [...prev, last]);
    flashToast(`Undid: ${last.label}`);
  }, [canEdit, undoStack, flashToast]);

  const handleRedo = useCallback(async () => {
    if (!canEdit) return;
    const last = redoStack[redoStack.length - 1];
    if (!last) return;
    setRedoStack((prev) => prev.slice(0, -1));
    await last.redo();
    setUndoStack((prev) => [...prev, last]);
    flashToast(`Redid: ${last.label}`);
  }, [canEdit, redoStack, flashToast]);

  // 'v' / View toggle: restores previous Middle View (and its saved current item); from Top View re-enters last Middle View
  const handleToggleLastMiddleView = useCallback(() => {
    if (viewLevel === 'top') {
      if (!hasVisitedMiddleRef.current) return;
      enterCategory(activeCategory, false, true);
      return;
    }
    if (!prevMiddleCategory) return;
    const target = prevMiddleCategory;
    setPrevMiddleCategory(activeCategory);
    enterCategory(target, false, true);
  }, [viewLevel, prevMiddleCategory, activeCategory, enterCategory]);

  // Create collection or tag (includes any selected drawings when created from Middle View)
  const handleMiddleCommitCreate = useCallback(
    async (kind: 'collection' | 'tag', name: string) => {
      if (!canEdit || !user) return;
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
    [canEdit, user, viewLevel, middleItems, middleSelectedKeys, activeCategory, enterCategory, drawings],
  );

  // Rename an unlocked collection or tag (Owner & Approved Editors)
  const handleCommitRename = useCallback(
    async (kind: 'collection' | 'tag', id: string, rawName: string) => {
      if (!canEdit) return;
      const trimmed = rawName.trim().slice(0, kind === 'collection' ? 160 : 120);
      setRenameTarget(null);
      if (!trimmed) return;

      if (kind === 'collection') {
        const col = collections.find((c) => c.id === id);
        if (!col || col.locked || col.name === trimmed) return;
        const prevName = col.name;
        setCollections((prev) =>
          prev.map((c) => (c.id === id ? { ...c, name: trimmed } : c)),
        );
        await updateCollectionField(id, { name: trimmed });
        pushUndo({
          label: `Rename collection to ${trimmed}`,
          undo: async () => {
            setCollections((prev) =>
              prev.map((c) => (c.id === id ? { ...c, name: prevName } : c)),
            );
            await updateCollectionField(id, { name: prevName });
          },
          redo: async () => {
            setCollections((prev) =>
              prev.map((c) => (c.id === id ? { ...c, name: trimmed } : c)),
            );
            await updateCollectionField(id, { name: trimmed });
          },
        });
      } else {
        const tag = tags.find((t) => t.id === id);
        if (!tag || tag.name === trimmed) return;
        const prevName = tag.name;
        setTags((prev) => prev.map((t) => (t.id === id ? { ...t, name: trimmed } : t)));
        await updateTagField(id, { name: trimmed });
        pushUndo({
          label: `Rename tag to ${trimmed}`,
          undo: async () => {
            setTags((prev) => prev.map((t) => (t.id === id ? { ...t, name: prevName } : t)));
            await updateTagField(id, { name: prevName });
          },
          redo: async () => {
            setTags((prev) => prev.map((t) => (t.id === id ? { ...t, name: trimmed } : t)));
            await updateTagField(id, { name: trimmed });
          },
        });
      }
    },
    [canEdit, collections, tags, pushUndo],
  );

  // Escape hierarchy: Tagging -> Modals -> Bottom -> Multi-Selection -> Middle to Top -> Top clear selection
  const handleEscape = useCallback(() => {
    if (taggingOpen) {
      setTaggingOpen(false);
      return;
    }
    if (renameTarget) {
      setRenameTarget(null);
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
    if (approvedUsersOpen) {
      setApprovedUsersOpen(false);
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
    renameTarget,
    showMiddleCreateModal,
    ingestOpen,
    cloudflareOpen,
    approvedUsersOpen,
    viewLevel,
    middleCurrentIndex,
    middleSelectedKeys.size,
    mobileCtrlArmed,
    mobileShiftArmed,
    middleItems,
    goTop,
  ]);

  // Browser Back & Forward navigation + reload level/position persistence
  const latestDataRef = useRef({ drawings, collections, tags, isOwner, canEdit });
  latestDataRef.current = { drawings, collections, tags, isOwner, canEdit };

  const currentNavRouteKey =
    viewLevel === 'top'
      ? 'top'
      : `${viewLevel}:${activeCategory.kind}:${activeCategory.id || ''}`;
  const currentNavItemKey =
    middleCurrentIndex >= 0 ? middleItems[middleCurrentIndex]?.key ?? null : null;

  const lastCommittedRouteKeyRef = useRef<string>('');
  const lastLiveSnapshotRef = useRef<NavSnapshot | null>(null);
  const navReplaceTimerRef = useRef<number | null>(null);

  // Sync view transitions to browser history (pushState) and scroll/index changes to replaceState + localStorage
  useEffect(() => {
    if (!archiveLoaded) return;

    const snapshot: NavSnapshot = {
      viewLevel,
      category: activeCategory,
      index: middleCurrentIndex,
      itemKey: currentNavItemKey,
    };

    const prevRouteKey = lastCommittedRouteKeyRef.current;
    const prevLiveSnapshot = lastLiveSnapshotRef.current;
    lastLiveSnapshotRef.current = snapshot;

    if (navReplaceTimerRef.current !== null) {
      window.clearTimeout(navReplaceTimerRef.current);
      navReplaceTimerRef.current = null;
    }

    if (suppressNextHistoryPushRef.current) {
      suppressNextHistoryPushRef.current = false;
      lastCommittedRouteKeyRef.current = currentNavRouteKey;
      try {
        window.history.replaceState({ archiveNav: snapshot }, '', window.location.href);
      } catch {
        // ignore restricted history environments
      }
      writeNavToStorage(snapshot);
      return;
    }

    if (!prevRouteKey) {
      lastCommittedRouteKeyRef.current = currentNavRouteKey;
      try {
        window.history.replaceState({ archiveNav: snapshot }, '', window.location.href);
      } catch {
        // ignore
      }
      writeNavToStorage(snapshot);
      return;
    }

    if (prevRouteKey !== currentNavRouteKey) {
      lastCommittedRouteKeyRef.current = currentNavRouteKey;
      try {
        // Lock the outgoing history entry to its exact latest item before pushing the new view
        if (prevLiveSnapshot) {
          window.history.replaceState({ archiveNav: prevLiveSnapshot }, '', window.location.href);
        }
        window.history.pushState({ archiveNav: snapshot }, '', window.location.href);
      } catch {
        // ignore
      }
      writeNavToStorage(snapshot);
      return;
    }

    // Same route/category — debounce replaceState & localStorage while scrolling
    navReplaceTimerRef.current = window.setTimeout(() => {
      navReplaceTimerRef.current = null;
      try {
        window.history.replaceState({ archiveNav: snapshot }, '', window.location.href);
      } catch {
        // ignore
      }
      writeNavToStorage(snapshot);
    }, 120);
  }, [
    archiveLoaded,
    currentNavRouteKey,
    viewLevel,
    activeCategory,
    middleCurrentIndex,
    currentNavItemKey,
  ]);

  // Flush latest live position immediately before page reload / tab hide
  useEffect(() => {
    const flushNow = () => {
      const snap = lastLiveSnapshotRef.current;
      if (!snap) return;
      writeNavToStorage(snap);
      try {
        window.history.replaceState({ archiveNav: snap }, '', window.location.href);
      } catch {
        // ignore
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Handle Browser Back and Forward (`popstate`) by restoring the exact saved NavSnapshot
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const snap = parseNavSnapshot(e.state?.archiveNav);
      if (!snap) return;

      const {
        drawings: latestDrawings,
        collections: latestCols,
        tags: latestTags,
        isOwner: ownerFlag,
        canEdit: canEditFlag,
      } = latestDataRef.current;

      const resolved = resolveNavSnapshotAgainstData(
        snap,
        latestDrawings,
        latestCols,
        latestTags,
        ownerFlag,
        canEditFlag,
      );

      suppressNextHistoryPushRef.current = true;
      middleDesiredColXRef.current = null;
      setTaggingOpen(false);
      setRenameTarget(null);
      setShowMiddleCreateModal(false);
      setIngestOpen(false);
      setCloudflareOpen(false);
      setApprovedUsersOpen(false);
      setShiftAnchorIndex(null);
      setMobileCtrlArmed(false);
      setMobileShiftArmed(false);
      setActiveCategory(resolved.category);
      setViewLevel(resolved.viewLevel);
      setMiddleCurrentIndex(resolved.index);
      setMiddleSelectedKeys(
        resolved.selectedKey ? new Set([resolved.selectedKey]) : new Set(),
      );
      setNavRestoreNonce((n) => n + 1);
      if (resolved.viewLevel !== 'top') {
        hasVisitedMiddleRef.current = true;
      }

      writeNavToStorage({
        viewLevel: resolved.viewLevel,
        category: resolved.category,
        index: resolved.index,
        itemKey: resolved.selectedKey,
      });
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
      .filter(
        (i) =>
          i.itemType !== 'create-collection' &&
          i.itemType !== 'create-tag' &&
          i.itemType !== 'trash-link' &&
          i.itemType !== 'tool-ingest' &&
          i.itemType !== 'tool-cloudflare' &&
          i.itemType !== 'tool-users',
      )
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
    if (!canEdit || !user || viewLevel === 'top') return;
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
  }, [canEdit, user, viewLevel, getSelectedMiddleItems, collections, pushUndo]);

  // 2-Finger Pinch-Zoom Navigation
  usePinchZoom({
    enabled:
      authReady &&
      roleResolved &&
      !ingestOpen &&
      !cloudflareOpen &&
      !approvedUsersOpen &&
      !showMiddleCreateModal &&
      !renameTarget,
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

  // Global keyboard handler (Navigation works for everyone; editing shortcuts require Owner or Approved Editor)
  useEffect(() => {
    if (!authReady || !roleResolved) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;

      // Never intercept Alt/Option+* browser or OS shortcuts, or dual Ctrl+Meta combos
      if (e.altKey || (e.ctrlKey && e.metaKey)) return;

      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('[contenteditable="true"], [role="textbox"]')));

      if (
        isEditingText ||
        ingestOpen ||
        cloudflareOpen ||
        approvedUsersOpen ||
        showMiddleCreateModal ||
        Boolean(renameTarget)
      ) {
        return;
      }

      const key = e.key;
      const lower = key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const shift = e.shiftKey;

      const hasNativeTextSelection = () => {
        const sel = window.getSelection();
        return Boolean(sel && sel.toString().length > 0);
      };

      const selectedItems = getSelectedMiddleItems();
      const hasSelectedDrawings = selectedItems.some((it) => it.itemType === 'drawing');
      const hasCopyableItem =
        viewLevel === 'top'
          ? selectedItems.some((it) => it.itemType === 'collection' || it.itemType === 'tag')
          : hasSelectedDrawings;
      const hasCuttableItem =
        canEdit &&
        viewLevel !== 'top' &&
        !isLockedOriginal &&
        activeCategory.kind !== 'trash' &&
        hasSelectedDrawings;
      const hasPasteTarget =
        canEdit &&
        Boolean(clipboard && clipboard.ids.length > 0) &&
        !(viewLevel === 'middle' && (isLockedOriginal || activeCategory.kind === 'trash'));
      const hasDeletableItem =
        canEdit &&
        (viewLevel === 'top'
          ? selectedItems.some(
              (it) =>
                (it.itemType === 'collection' &&
                  !it.collection?.locked &&
                  it.id !== SYNTHETIC_ORIGINAL_ID) ||
                it.itemType === 'tag',
            )
          : selectedItems.length > 0 &&
            !isLockedOriginal &&
            (isOwner || activeCategory.kind !== 'trash'));

      // Strict Ctrl/Cmd allowlist: never intercept browser/OS shortcuts (Ctrl+U/I/J/K/R/L/T/W/N/P/D/F/H/S, Ctrl+Shift+I/J/C/R/T/N, Cmd+Arrows, etc.)
      if (mod) {
        if (shift) {
          if (canEdit && lower === 'z' && redoStack.length > 0) {
            e.preventDefault();
            void handleRedo();
          }
          return;
        }

        if (canEdit && lower === 'z' && undoStack.length > 0) {
          e.preventDefault();
          void handleUndo();
          return;
        }

        if (
          lower === 'a' &&
          (viewLevel === 'top' || viewLevel === 'middle') &&
          middleItems.length > 0 &&
          !hasNativeTextSelection()
        ) {
          e.preventDefault();
          handleSelectAll();
          return;
        }

        if (lower === 'c' && hasCopyableItem && !hasNativeTextSelection()) {
          e.preventDefault();
          handleCopy();
          return;
        }

        if (lower === 'x' && hasCuttableItem && !hasNativeTextSelection()) {
          e.preventDefault();
          void handleCut();
          return;
        }

        if (lower === 'v' && hasPasteTarget && !hasNativeTextSelection()) {
          e.preventDefault();
          void handlePaste();
          return;
        }

        if (
          isOwner &&
          (key === 'Delete' || key === 'Backspace') &&
          (viewLevel === 'middle' || viewLevel === 'bottom') &&
          activeCategory.kind !== 'trash' &&
          hasSelectedDrawings
        ) {
          e.preventDefault();
          void handleDelete(true);
        }
        return;
      }

      // From here down, Ctrl, Meta, and Alt are guaranteed false.

      // Plain Delete / Backspace (only when current view has a deletable selection)
      if (!shift && (key === 'Delete' || key === 'Backspace') && hasDeletableItem) {
        e.preventDefault();
        void handleDelete(false);
        return;
      }

      // Escape (plain only, and only when an in-app layer/selection can be dismissed)
      if (!shift && key === 'Escape') {
        const hasEscapeAction =
          taggingOpen ||
          viewLevel === 'bottom' ||
          viewLevel === 'middle' ||
          middleSelectedKeys.size > 0 ||
          mobileCtrlArmed ||
          mobileShiftArmed;
        if (hasEscapeAction) {
          e.preventDefault();
          if (document.activeElement instanceof HTMLButtonElement) {
            document.activeElement.blur();
          }
          handleEscape();
        }
        return;
      }

      // Enter (plain only; never steal Enter from native links or when Bottom View is open)
      if (!shift && key === 'Enter') {
        if (target?.closest('a[href]')) return;
        const hasEnterAction =
          taggingOpen ||
          ((viewLevel === 'top' || viewLevel === 'middle') &&
            middleSelectedKeys.size <= 1 &&
            middleCurrentIndex >= 0);
        if (hasEnterAction) {
          e.preventDefault();
          if (document.activeElement instanceof HTMLButtonElement) {
            document.activeElement.blur();
          }
          handleEnter();
        }
        return;
      }

      // Overlaid Tagging Mode ('t' / Shift+T in Middle & Bottom views, editors only)
      if (canEdit && lower === 't' && (viewLevel === 'middle' || viewLevel === 'bottom')) {
        e.preventDefault();
        if (!taggingOpen) {
          setTaggingOpen(true);
        } else {
          setActiveTagIndex((idx) => idx + (shift ? -1 : 1));
        }
        return;
      }

      // 'v' toggle previous current Middle View (plain only, when a target exists)
      if (!shift && lower === 'v') {
        const canToggleV =
          viewLevel === 'top' ? hasVisitedMiddleRef.current : Boolean(prevMiddleCategory);
        if (canToggleV) {
          e.preventDefault();
          handleToggleLastMiddleView();
        }
        return;
      }

      // 'n' create new collection/tag (plain only, editors only)
      if (canEdit && !shift && lower === 'n' && (viewLevel === 'top' || viewLevel === 'middle')) {
        e.preventDefault();
        openCreateModal('collection');
        return;
      }

      // 'r' rename current/selected unlocked collection or tag (plain only, editors only)
      if (canEdit && !shift && lower === 'r' && !taggingOpen) {
        if (viewLevel === 'top') {
          const cur = middleItems[middleCurrentIndex];
          if (cur && cur.itemType === 'collection' && cur.collection && !cur.collection.locked) {
            e.preventDefault();
            openRenameModal('collection', cur.collection.id, cur.collection.name);
            return;
          }
          if (cur && cur.itemType === 'tag' && cur.tag) {
            e.preventDefault();
            openRenameModal('tag', cur.tag.id, cur.tag.name);
            return;
          }
        } else if (viewLevel === 'middle') {
          if (activeCategory.kind === 'collection' && activeCollectionObj && !activeCollectionObj.locked) {
            e.preventDefault();
            openRenameModal('collection', activeCollectionObj.id, activeCollectionObj.name);
            return;
          }
          if (activeCategory.kind === 'tag' && activeTagObj) {
            e.preventDefault();
            openRenameModal('tag', activeTagObj.id, activeTagObj.name);
            return;
          }
        }
      }

      // Vim-style clipboard shortcuts (plain only, editors only, when applicable)
      if (!shift && lower === 'y' && hasCopyableItem) {
        e.preventDefault();
        handleCopy();
        return;
      }
      if (!shift && lower === 'd' && hasCuttableItem) {
        e.preventDefault();
        void handleCut();
        return;
      }
      if (!shift && lower === 'p' && hasPasteTarget) {
        e.preventDefault();
        void handlePaste();
        return;
      }

      // Discrete 'l' shortcut: add current/selected drawing(s) to 'liked' collection (plain only, editors only)
      if (
        canEdit &&
        !shift &&
        lower === 'l' &&
        !taggingOpen &&
        (viewLevel === 'middle' || viewLevel === 'bottom') &&
        hasSelectedDrawings
      ) {
        e.preventDefault();
        void handleAddToLiked();
        return;
      }

      // Directional navigation (never Ctrl/Meta/Alt; Shift allowed in grid views for range selection)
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

      if (taggingOpen) {
        if (shift) return;
        e.preventDefault();
        const delta =
          lower === 'u' || lower === 'j' || key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
        setActiveTagIndex((idx) => idx + delta);
        return;
      }

      if (viewLevel === 'top' || viewLevel === 'middle') {
        e.preventDefault();
        const useShift = shift || mobileShiftArmed;
        const useCtrl = mobileCtrlArmed;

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
        if (shift) return;
        e.preventDefault();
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
    authReady,
    roleResolved,
    canEdit,
    isOwner,
    isLockedOriginal,
    ingestOpen,
    cloudflareOpen,
    approvedUsersOpen,
    showMiddleCreateModal,
    renameTarget,
    viewLevel,
    taggingOpen,
    middleItems,
    middleCurrentIndex,
    middleSelectedKeys,
    activeCategory,
    prevMiddleCategory,
    activeCollectionObj,
    activeTagObj,
    clipboard,
    undoStack.length,
    redoStack.length,
    mobileShiftArmed,
    mobileCtrlArmed,
    getSelectedMiddleItems,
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
    openRenameModal,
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

  // Initial auth/role/archive load gate (prevents flash before restoring remembered level & position)
  if (!authReady || !roleResolved || !archiveLoaded) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] text-xs font-mono">
        loading…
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
      ? resolveTopSelectedDrawings().drawings.length
      : getSelectedMiddleItems().filter((it) => it.itemType === 'drawing').length;

  const canCopy =
    viewLevel === 'top'
      ? getSelectedMiddleItems().some((it) => it.itemType === 'collection' || it.itemType === 'tag')
      : selectedDownloadCount > 0;
  const canCut =
    canEdit &&
    viewLevel === 'middle' &&
    canCopy &&
    !isLockedOriginal &&
    activeCategory.kind !== 'trash';
  const canPaste =
    canEdit &&
    Boolean(clipboard && clipboard.ids.length > 0) &&
    !(viewLevel === 'middle' && (isLockedOriginal || activeCategory.kind === 'trash'));
  const canDelete =
    canEdit &&
    (viewLevel === 'top'
      ? getSelectedMiddleItems().some(
          (it) =>
            (it.itemType === 'collection' &&
              !it.collection?.locked &&
              it.id !== SYNTHETIC_ORIGINAL_ID) ||
            it.itemType === 'tag',
        )
      : getSelectedMiddleItems().length > 0 &&
        !isLockedOriginal &&
        (isOwner || activeCategory.kind !== 'trash'));

  const hasPrevMiddleView = Boolean(prevMiddleCategory);

  const topBarNode = (
    <TopBar
      viewLevel={viewLevel}
      activeCategory={activeCategory}
      collections={collections}
      tags={tags}
      selectedCount={selectedDownloadCount}
      isDark={isDark}
      isSignedIn={Boolean(user)}
      isOwner={isOwner}
      canEdit={canEdit}
      shiftLeftForMobileViewKey={mobileKeyboardOpen && viewLevel === 'middle' && hasPrevMiddleView}
      onGoTop={() => goTop()}
      onSelectOriginal={openOriginalCollection}
      onSelectCategory={(cat) => enterCategory(cat)}
      onCreateCategory={(kind) => openCreateModal(kind)}
      onRenameCategory={(kind, id, currentName) => openRenameModal(kind, id, currentName)}
      onDownloadSelected={() => void handleDownloadSelected()}
      onToggleTheme={() => setIsDark((d) => !d)}
      onOpenIngest={() => setIngestOpen(true)}
      onOpenCloudflare={() => setCloudflareOpen(true)}
      onOpenApprovedUsers={() => setApprovedUsersOpen(true)}
      onSignIn={() => void handleSignIn()}
      onSignOut={() => void handleSignOut()}
    />
  );

  const gridInstanceKey =
    viewLevel === 'top'
      ? `top:${navRestoreNonce}`
      : `${activeCategory.kind}:${activeCategory.id || ''}:${navRestoreNonce}`;

  return (
    <div className="h-dvh w-screen flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden">
      {/* Top View Top Bar only */}
      {viewLevel === 'top' && topBarNode}

      {/* Middle View: no top bar, keep top-left Home icon and top-right Download icon */}
      {viewLevel === 'middle' && (
        <>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.blur();
              goTop();
            }}
            aria-label="Go to top view"
            className="fixed top-0 left-0 z-30 w-11 h-11 aspect-square flex items-center justify-center bg-transparent text-[var(--fg)] hover:opacity-60 active:opacity-40 cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none"
          >
            <House size={18} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.blur();
              void handleDownloadSelected();
            }}
            disabled={selectedDownloadCount === 0}
            aria-label="Download selected images"
            className="fixed top-0 right-0 z-30 w-11 h-11 aspect-square flex items-center justify-center bg-transparent text-[var(--fg)] hover:opacity-60 active:opacity-40 disabled:opacity-25 cursor-pointer disabled:cursor-default select-none outline-none focus:outline-none focus-visible:outline-none"
          >
            <Download size={18} />
          </button>
        </>
      )}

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
          renameTarget={renameTarget}
          onScrollCurrentIndex={handleMiddleScrollCurrent}
          onClickItem={handleMiddleClickItem}
          onDoubleClickItem={(idx) => {
            if (mobileShiftArmed || mobileCtrlArmed) return;
            enterBottomAtIndex(idx);
          }}
          onLongHoldItem={(idx) => enterBottomAtIndex(idx)}
          onClearSelection={handleClearSelection}
          onEmptyTrash={isOwner ? () => void handleEmptyTrash() : undefined}
          onPrunePermanentlyDeleted={(id) => {
            if (!isOwner) return;
            setPermanentlyDeleted((prev) => prev.filter((r) => r.id !== id));
            void removePermanentlyDeletedRecord(id);
          }}
          onCommitMiddleCreate={(kind, name) => void handleMiddleCommitCreate(kind, name)}
          onCancelMiddleCreate={() => setShowMiddleCreateModal(false)}
          onCommitRename={(kind, id, newName) => void handleCommitRename(kind, id, newName)}
          onCancelRename={() => setRenameTarget(null)}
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
          prevDrawing={drawingOnlyItems[bottomDrawingPos - 1]?.drawing ?? null}
          nextDrawing={drawingOnlyItems[bottomDrawingPos + 1]?.drawing ?? null}
          index={bottomDrawingPos}
          total={drawingOnlyItems.length}
          tags={tags}
          meta={meta}
          canEdit={canEdit}
          isOversize={Boolean(currentBottomDrawing && isOversizeDrawing(currentBottomDrawing))}
          onNavigate={navigateBottom}
          onClose={handleEscape}
          onDownload={() => void handleDownloadSelected()}
          onRemoveTag={(drawingId, tagId) => void applyTagToggle(tagId, true, drawingId)}
        />
      )}

      {/* 3-Tag Overlay ('t' in Middle & Bottom Views, editors only) */}
      <TaggingOverlay
        open={canEdit && taggingOpen && (viewLevel === 'middle' || viewLevel === 'bottom')}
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
        canEdit={canEdit}
        keyboardOpen={mobileKeyboardOpen}
        hasPrevMiddleView={hasPrevMiddleView}
        canUndo={canEdit && undoStack.length > 0}
        canRedo={canEdit && redoStack.length > 0}
        canSelectAll={middleItems.some(
          (i) =>
            i.itemType !== 'create-collection' &&
            i.itemType !== 'create-tag' &&
            i.itemType !== 'trash-link' &&
            i.itemType !== 'tool-ingest' &&
            i.itemType !== 'tool-cloudflare' &&
            i.itemType !== 'tool-users',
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
        onToggleTagMode={() => canEdit && setTaggingOpen((o) => !o)}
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

      {/* Owner-only Drawers: Import & AI, Cloudflare R2, Approved Users */}
      {isOwner && user && (
        <>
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
            onDataUpdated={() => loadArchive(true, user.uid)}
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

          <ApprovedUsersDrawer
            open={approvedUsersOpen}
            ownerUid={user.uid}
            onClose={() => setApprovedUsersOpen(false)}
          />
        </>
      )}
    </div>
  );
}
