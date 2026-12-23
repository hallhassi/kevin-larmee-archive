import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  ApprovedUser,
  ArchiveCollection,
  ArchiveMeta,
  ArchiveTag,
  Drawing,
} from '../types/archive';

export const ORIGINAL_COLLECTION_ID = 'original';
export const OWNER_EMAIL = 'blaise.larmee@gmail.com';
const EMAIL_KEY_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export function isOwnerEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === OWNER_EMAIL);
}

export function normalizeEmailKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmailAddress(raw: string): boolean {
  const clean = normalizeEmailKey(raw);
  return clean.length >= 3 && clean.length <= 254 && EMAIL_KEY_RE.test(clean);
}

export async function checkIsApprovedUser(email: string): Promise<boolean> {
  const emailKey = normalizeEmailKey(email);
  if (!isValidEmailAddress(emailKey)) return false;
  try {
    const snap = await getDoc(doc(db, 'approvedUsers', emailKey));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function fetchApprovedUsers(): Promise<ApprovedUser[]> {
  try {
    const snap = await getDocs(query(collection(db, 'approvedUsers'), limit(200)));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          email: String(data.email ?? d.id),
          addedBy: String(data.addedBy ?? ''),
          createdAtMs: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => a.email.localeCompare(b.email));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'approvedUsers');
  }
}

export async function addApprovedUser(email: string, addedByUid: string): Promise<ApprovedUser> {
  const emailKey = normalizeEmailKey(email);
  if (!isValidEmailAddress(emailKey)) {
    throw new Error('Please enter a valid Google email address.');
  }
  const path = `approvedUsers/${emailKey}`;
  try {
    await setDoc(doc(db, 'approvedUsers', emailKey), {
      email: emailKey,
      addedBy: addedByUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { email: emailKey, addedBy: addedByUid, createdAtMs: Date.now() };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function removeApprovedUser(email: string): Promise<void> {
  const emailKey = normalizeEmailKey(email);
  if (!isValidEmailAddress(emailKey)) return;
  const path = `approvedUsers/${emailKey}`;
  try {
    await deleteDoc(doc(db, 'approvedUsers', emailKey));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

function tsToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

export function makeId(prefix: string): string {
  const rand = crypto.getRandomValues(new Uint8Array(6));
  const hex = Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
  return sanitizeDocId(`${prefix}_${Date.now().toString(36)}_${hex}`);
}

export async function fetchAllArchiveData(options: {
  isOwner: boolean;
  uid: string | null;
}): Promise<{
  drawings: Drawing[];
  collections: ArchiveCollection[];
  tags: ArchiveTag[];
  meta: ArchiveMeta;
}> {
  const { isOwner, uid } = options;
  let drawings: Drawing[] = [];
  let collections: ArchiveCollection[] = [];
  let tags: ArchiveTag[] = [];
  let meta: ArchiveMeta = {
    ownerId: uid || 'public',
    totalImages: 0,
    totalBytes: 0,
    r2PublicBaseUrl: '',
    useCfTransform: true,
    workerUploadUrl: '',
  };

  const drawingsQuery = isOwner
    ? query(collection(db, 'drawings'), limit(2500))
    : query(collection(db, 'drawings'), where('trashed', '==', false), limit(2500));

  const collectionsQuery = isOwner
    ? query(collection(db, 'collections'), limit(500))
    : query(collection(db, 'collections'), where('trashed', '==', false), limit(500));

  const tagsQuery = isOwner
    ? query(collection(db, 'tags'), limit(500))
    : query(collection(db, 'tags'), where('trashed', '==', false), limit(500));

  const metaRef = isOwner && uid ? doc(db, 'archiveMeta', uid) : null;

  const [dSnap, cSnap, tSnap, metaDocSnap, metaListSnap] = await Promise.all([
    getDocs(drawingsQuery).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'drawings'),
    ),
    getDocs(collectionsQuery).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'collections'),
    ),
    getDocs(tagsQuery).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'tags'),
    ),
    metaRef
      ? getDoc(metaRef).catch(() => null)
      : Promise.resolve(null),
    !metaRef
      ? getDocs(query(collection(db, 'archiveMeta'), limit(1))).catch((err) => {
          console.error('Failed to load public archiveMeta:', err);
          return null;
        })
      : Promise.resolve(null),
  ]);

  drawings = dSnap.docs.map((snap) => {
    const d = snap.data();
    return {
      id: snap.id,
      ownerId: String(d.ownerId ?? ''),
      r2Key: String(d.r2Key ?? ''),
      originalPath: String(d.originalPath ?? ''),
      originalFilename: String(d.originalFilename ?? ''),
      directoryPath: String(d.directoryPath ?? ''),
      sizeBytes: Number(d.sizeBytes ?? 0),
      width: Number(d.width ?? 0),
      height: Number(d.height ?? 0),
      mimeType: String(d.mimeType ?? 'image/jpeg'),
      dHash: String(d.dHash ?? ''),
      tagIds: Array.isArray(d.tagIds) ? d.tagIds.map(String) : [],
      trashed: Boolean(d.trashed),
      trashedAt: Number(d.trashedAt ?? 0),
      aiAnalyzed: Boolean(d.aiAnalyzed),
      createdAtMs: tsToMs(d.createdAt),
      updatedAtMs: tsToMs(d.updatedAt),
    };
  });

  collections = cSnap.docs.map((snap) => {
    const c = snap.data();
    return {
      id: snap.id,
      ownerId: String(c.ownerId ?? ''),
      name: String(c.name ?? 'Untitled'),
      drawingIds: Array.isArray(c.drawingIds) ? c.drawingIds.map(String) : [],
      locked: Boolean(c.locked),
      isAiSuggested: Boolean(c.isAiSuggested),
      trashed: Boolean(c.trashed),
      trashedAt: Number(c.trashedAt ?? 0),
      lastViewedAt: Number(c.lastViewedAt ?? 0),
      createdAtMs: tsToMs(c.createdAt),
      updatedAtMs: tsToMs(c.updatedAt),
    };
  });

  tags = tSnap.docs.map((snap) => {
    const t = snap.data();
    return {
      id: snap.id,
      ownerId: String(t.ownerId ?? ''),
      name: String(t.name ?? 'tag'),
      trashed: Boolean(t.trashed),
      trashedAt: Number(t.trashedAt ?? 0),
      lastViewedAt: Number(t.lastViewedAt ?? 0),
      createdAtMs: tsToMs(t.createdAt),
      updatedAtMs: tsToMs(t.updatedAt),
    };
  });

  const totalBytes = drawings.reduce((s, d) => s + d.sizeBytes, 0);
  const resolvedMetaSnap =
    metaDocSnap && metaDocSnap.exists()
      ? metaDocSnap
      : metaListSnap && metaListSnap.docs.length > 0
        ? metaListSnap.docs[0]
        : null;

  if (resolvedMetaSnap) {
    const m = resolvedMetaSnap.data();
    meta = {
      ownerId: String(m.ownerId ?? resolvedMetaSnap.id),
      totalImages: Number(m.totalImages ?? drawings.length),
      totalBytes: Number(m.totalBytes ?? totalBytes),
      r2PublicBaseUrl: String(m.r2PublicBaseUrl ?? ''),
      useCfTransform: m.useCfTransform !== false,
      workerUploadUrl: String(m.workerUploadUrl ?? ''),
    };
  } else if (isOwner && uid && metaRef) {
    meta = {
      ownerId: uid,
      totalImages: drawings.length,
      totalBytes,
      r2PublicBaseUrl: '',
      useCfTransform: true,
      workerUploadUrl: '',
    };
    void setDoc(metaRef, {
      ownerId: uid,
      totalImages: drawings.length,
      totalBytes,
      r2PublicBaseUrl: '',
      useCfTransform: true,
      workerUploadUrl: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      console.error('Failed to bootstrap archiveMeta:', err);
    });
  } else {
    meta = {
      ownerId: 'public',
      totalImages: drawings.length,
      totalBytes,
      r2PublicBaseUrl: '',
      useCfTransform: true,
      workerUploadUrl: '',
    };
  }

  // Ensure locked 'original' collection exists when owner signs in
  if (isOwner && uid) {
    const originalDocId = sanitizeDocId(`${ORIGINAL_COLLECTION_ID}_${uid.slice(0, 12)}`);
    const hasOriginal = collections.some((c) => c.locked && c.name === 'original');
    if (!hasOriginal) {
      const now = Date.now();
      collections.unshift({
        id: originalDocId,
        ownerId: uid,
        name: 'original',
        drawingIds: [],
        locked: true,
        isAiSuggested: false,
        trashed: false,
        trashedAt: 0,
        lastViewedAt: now,
        createdAtMs: now,
        updatedAtMs: now,
      });
      void setDoc(doc(db, 'collections', originalDocId), {
        ownerId: uid,
        name: 'original',
        drawingIds: [],
        locked: true,
        isAiSuggested: false,
        trashed: false,
        trashedAt: 0,
        lastViewedAt: now,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch((err) => {
        console.error('Failed to bootstrap original collection:', err);
      });
    }
  }

  return { drawings, collections, tags, meta };
}

export async function createDrawingDoc(drawing: Omit<Drawing, 'createdAtMs' | 'updatedAtMs'>): Promise<void> {
  const path = `drawings/${drawing.id}`;
  try {
    await setDoc(doc(db, 'drawings', drawing.id), {
      ownerId: drawing.ownerId,
      r2Key: drawing.r2Key.slice(0, 300),
      originalPath: drawing.originalPath.slice(0, 1000),
      originalFilename: drawing.originalFilename.slice(0, 400),
      directoryPath: drawing.directoryPath.slice(0, 800),
      sizeBytes: Math.max(0, Math.round(drawing.sizeBytes)),
      width: Math.max(0, Math.round(drawing.width)),
      height: Math.max(0, Math.round(drawing.height)),
      mimeType: drawing.mimeType.slice(0, 120),
      dHash: drawing.dHash.slice(0, 64),
      tagIds: drawing.tagIds.slice(0, 100),
      trashed: Boolean(drawing.trashed),
      trashedAt: Math.max(0, Math.round(drawing.trashedAt)),
      aiAnalyzed: Boolean(drawing.aiAnalyzed),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function createDrawingDocsBatch(
  drawingsList: Array<Omit<Drawing, 'createdAtMs' | 'updatedAtMs'>>,
  onProgress?: (written: number, total: number) => void,
): Promise<void> {
  if (drawingsList.length === 0) return;
  try {
    const CHUNK = 400;
    for (let i = 0; i < drawingsList.length; i += CHUNK) {
      const slice = drawingsList.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      for (const drawing of slice) {
        batch.set(doc(db, 'drawings', drawing.id), {
          ownerId: drawing.ownerId,
          r2Key: drawing.r2Key.slice(0, 300),
          originalPath: drawing.originalPath.slice(0, 1000),
          originalFilename: drawing.originalFilename.slice(0, 400),
          directoryPath: drawing.directoryPath.slice(0, 800),
          sizeBytes: Math.max(0, Math.round(drawing.sizeBytes)),
          width: Math.max(0, Math.round(drawing.width)),
          height: Math.max(0, Math.round(drawing.height)),
          mimeType: drawing.mimeType.slice(0, 120),
          dHash: drawing.dHash.slice(0, 64),
          tagIds: drawing.tagIds.slice(0, 100),
          trashed: Boolean(drawing.trashed),
          trashedAt: Math.max(0, Math.round(drawing.trashedAt)),
          aiAnalyzed: Boolean(drawing.aiAnalyzed),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      onProgress?.(Math.min(drawingsList.length, i + slice.length), drawingsList.length);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'drawings');
  }
}

export async function updateDrawingTags(drawingId: string, tagIds: string[], aiAnalyzed?: boolean): Promise<void> {
  const path = `drawings/${drawingId}`;
  try {
    const payload: Record<string, unknown> = {
      tagIds: Array.from(new Set(tagIds)).slice(0, 100),
      updatedAt: serverTimestamp(),
    };
    if (typeof aiAnalyzed === 'boolean') {
      payload.aiAnalyzed = aiAnalyzed;
    }
    await updateDoc(doc(db, 'drawings', drawingId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateDrawingDimensionsBatch(
  entries: Array<{ id: string; width: number; height: number }>,
): Promise<void> {
  if (entries.length === 0) return;
  try {
    for (let i = 0; i < entries.length; i += 400) {
      const batch = writeBatch(db);
      for (const entry of entries.slice(i, i + 400)) {
        batch.update(doc(db, 'drawings', entry.id), {
          width: Math.max(0, Math.round(entry.width)),
          height: Math.max(0, Math.round(entry.height)),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'drawings');
  }
}

export async function updateDrawingsTrashState(
  drawingIds: string[],
  trashed: boolean,
  trashedAt: number,
): Promise<void> {
  if (drawingIds.length === 0) return;
  try {
    for (let i = 0; i < drawingIds.length; i += 400) {
      const batch = writeBatch(db);
      for (const id of drawingIds.slice(i, i + 400)) {
        batch.update(doc(db, 'drawings', id), {
          trashed,
          trashedAt,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'drawings');
  }
}

export async function permanentlyDeleteDrawingDoc(drawingId: string): Promise<void> {
  const path = `drawings/${drawingId}`;
  try {
    await deleteDoc(doc(db, 'drawings', drawingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createCollectionDoc(
  col: Omit<ArchiveCollection, 'createdAtMs' | 'updatedAtMs'>,
): Promise<void> {
  const path = `collections/${col.id}`;
  try {
    await setDoc(doc(db, 'collections', col.id), {
      ownerId: col.ownerId,
      name: col.name.trim().slice(0, 160) || 'untitled',
      drawingIds: col.drawingIds.slice(0, 5000),
      locked: Boolean(col.locked),
      isAiSuggested: Boolean(col.isAiSuggested),
      trashed: Boolean(col.trashed),
      trashedAt: Math.max(0, Math.round(col.trashedAt)),
      lastViewedAt: Math.max(0, Math.round(col.lastViewedAt)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateCollectionField(
  collectionId: string,
  fields: Partial<Pick<ArchiveCollection, 'name' | 'drawingIds' | 'trashed' | 'trashedAt' | 'lastViewedAt'>>,
): Promise<void> {
  const path = `collections/${collectionId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (fields.name !== undefined) payload.name = fields.name.trim().slice(0, 160) || 'untitled';
    if (fields.drawingIds !== undefined) payload.drawingIds = fields.drawingIds.slice(0, 5000);
    if (fields.trashed !== undefined) payload.trashed = fields.trashed;
    if (fields.trashedAt !== undefined) payload.trashedAt = Math.max(0, Math.round(fields.trashedAt));
    if (fields.lastViewedAt !== undefined) payload.lastViewedAt = Math.max(0, Math.round(fields.lastViewedAt));
    await updateDoc(doc(db, 'collections', collectionId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function permanentlyDeleteCollectionDoc(collectionId: string): Promise<void> {
  const path = `collections/${collectionId}`;
  try {
    await deleteDoc(doc(db, 'collections', collectionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createTagDoc(tag: Omit<ArchiveTag, 'createdAtMs' | 'updatedAtMs'>): Promise<void> {
  const path = `tags/${tag.id}`;
  try {
    await setDoc(doc(db, 'tags', tag.id), {
      ownerId: tag.ownerId,
      name: tag.name.trim().slice(0, 120) || 'tag',
      trashed: Boolean(tag.trashed),
      trashedAt: Math.max(0, Math.round(tag.trashedAt)),
      lastViewedAt: Math.max(0, Math.round(tag.lastViewedAt)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateTagField(
  tagId: string,
  fields: Partial<Pick<ArchiveTag, 'name' | 'trashed' | 'trashedAt' | 'lastViewedAt'>>,
): Promise<void> {
  const path = `tags/${tagId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (fields.name !== undefined) payload.name = fields.name.trim().slice(0, 120) || 'tag';
    if (fields.trashed !== undefined) payload.trashed = fields.trashed;
    if (fields.trashedAt !== undefined) payload.trashedAt = Math.max(0, Math.round(fields.trashedAt));
    if (fields.lastViewedAt !== undefined) payload.lastViewedAt = Math.max(0, Math.round(fields.lastViewedAt));
    await updateDoc(doc(db, 'tags', tagId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function permanentlyDeleteTagDoc(tagId: string): Promise<void> {
  const path = `tags/${tagId}`;
  try {
    await deleteDoc(doc(db, 'tags', tagId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateArchiveMetaDoc(
  fields: Partial<Pick<ArchiveMeta, 'totalImages' | 'totalBytes' | 'r2PublicBaseUrl' | 'useCfTransform' | 'workerUploadUrl'>>,
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const path = `archiveMeta/${uid}`;
  const ref = doc(db, 'archiveMeta', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        totalImages: Math.max(0, Math.round(fields.totalImages ?? 0)),
        totalBytes: Math.max(0, Math.round(fields.totalBytes ?? 0)),
        r2PublicBaseUrl: (fields.r2PublicBaseUrl ?? '').trim().slice(0, 400),
        useCfTransform: fields.useCfTransform !== false,
        workerUploadUrl: (fields.workerUploadUrl ?? '').trim().slice(0, 400),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    }
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (fields.totalImages !== undefined) payload.totalImages = Math.max(0, Math.round(fields.totalImages));
    if (fields.totalBytes !== undefined) payload.totalBytes = Math.max(0, Math.round(fields.totalBytes));
    if (fields.r2PublicBaseUrl !== undefined) payload.r2PublicBaseUrl = fields.r2PublicBaseUrl.trim().slice(0, 400);
    if (fields.useCfTransform !== undefined) payload.useCfTransform = Boolean(fields.useCfTransform);
    if (fields.workerUploadUrl !== undefined) payload.workerUploadUrl = fields.workerUploadUrl.trim().slice(0, 400);
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
