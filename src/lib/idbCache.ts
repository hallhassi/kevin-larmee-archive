import type { PermanentlyDeletedRecord } from '../types/archive';

const DB_NAME = 'drawing-archive-cache';
const DB_VERSION = 1;

const STORE_THUMBS = 'thumbnails';
const STORE_PREVIEWS = 'previews500';
const STORE_ORIGINALS = 'localOriginals';
const STORE_PERM_DELETED = 'permanentlyDeleted';

export interface CachedBlobEntry {
  id: string;
  blob: Blob;
  width: number;
  height: number;
  targetWidth?: number;
  dHash?: string;
  cachedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let persistRequested = false;

export async function requestPersistentStorage(): Promise<boolean> {
  if (persistRequested) return true;
  persistRequested = true;
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported storage persistence errors
  }
  return false;
}

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  void requestPersistentStorage();
  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(new Error('IndexedDB open timed out'));
      }
    }, 3000);

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_THUMBS)) {
        database.createObjectStore(STORE_THUMBS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_PREVIEWS)) {
        database.createObjectStore(STORE_PREVIEWS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_ORIGINALS)) {
        database.createObjectStore(STORE_ORIGINALS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_PERM_DELETED)) {
        database.createObjectStore(STORE_PERM_DELETED, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(request.result);
      }
    };
    request.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        dbPromise = null;
        reject(request.error);
      }
    };
    request.onblocked = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        dbPromise = null;
        reject(new Error('IndexedDB open blocked'));
      }
    };
  });
  return dbPromise;
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const database = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const database = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const database = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const database = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function putThumbnailBlob(entry: CachedBlobEntry): Promise<void> {
  await idbPut(STORE_THUMBS, entry);
}

export async function getThumbnailBlob(id: string): Promise<CachedBlobEntry | undefined> {
  return idbGet<CachedBlobEntry>(STORE_THUMBS, id);
}

export async function putPreview500Blob(entry: CachedBlobEntry): Promise<void> {
  await idbPut(STORE_PREVIEWS, entry);
}

export async function getPreview500Blob(id: string): Promise<CachedBlobEntry | undefined> {
  return idbGet<CachedBlobEntry>(STORE_PREVIEWS, id);
}

export async function putLocalOriginalBlob(entry: CachedBlobEntry): Promise<void> {
  await idbPut(STORE_ORIGINALS, entry);
}

export async function getLocalOriginalBlob(id: string): Promise<CachedBlobEntry | undefined> {
  return idbGet<CachedBlobEntry>(STORE_ORIGINALS, id);
}

export async function addPermanentlyDeletedRecord(record: PermanentlyDeletedRecord): Promise<void> {
  await idbPut(STORE_PERM_DELETED, record);
}

export async function getAllPermanentlyDeletedRecords(): Promise<PermanentlyDeletedRecord[]> {
  const records = await idbGetAll<PermanentlyDeletedRecord>(STORE_PERM_DELETED);
  return records.sort((a, b) => b.deletedAt - a.deletedAt);
}

export async function removePermanentlyDeletedRecord(id: string): Promise<void> {
  await Promise.all([
    idbDelete(STORE_PERM_DELETED, id),
    idbDelete(STORE_THUMBS, id),
    idbDelete(STORE_PREVIEWS, id),
    idbDelete(STORE_ORIGINALS, id),
  ]);
}
