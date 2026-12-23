import {
  getPreview500Blob,
  getThumbnailBlob,
  putPreview500Blob,
  putThumbnailBlob,
} from './idbCache';
import type { WorkerProcessRequest, WorkerProcessResponse } from '../workers/imageWorker';

type PendingJob = {
  resolve: (res: WorkerProcessResponse) => void;
  reject: (err: Error) => void;
};

let workerInstance: Worker | null = null;
const pendingJobs = new Map<string, PendingJob>();
let jobSeq = 0;

function getWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/imageWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance.onmessage = (event: MessageEvent<WorkerProcessResponse>) => {
      const res = event.data;
      const pending = pendingJobs.get(res.jobId);
      if (!pending) return;
      pendingJobs.delete(res.jobId);
      if (res.ok) {
        pending.resolve(res);
      } else {
        pending.reject(new Error(res.error || 'Image worker failed'));
      }
    };
    workerInstance.onerror = (err) => {
      for (const [, job] of pendingJobs) {
        job.reject(new Error(err.message || 'Worker crashed'));
      }
      pendingJobs.clear();
      workerInstance?.terminate();
      workerInstance = null;
    };
  }
  return workerInstance;
}

export const THUMB_TARGET_WIDTH = 300;
export const PREVIEW_TARGET_WIDTH = 3000;

export function runImageWorker(
  blob: Blob,
  mode: 'ingest' | 'thumbFromPreview',
  thumbMaxPx = THUMB_TARGET_WIDTH,
  previewMaxWidth = PREVIEW_TARGET_WIDTH,
): Promise<WorkerProcessResponse> {
  const jobId = `job_${++jobSeq}_${Date.now()}`;
  const req: WorkerProcessRequest = {
    jobId,
    mode,
    blob,
    thumbMaxPx,
    previewMaxWidth,
  };
  return new Promise((resolve, reject) => {
    pendingJobs.set(jobId, { resolve, reject });
    getWorker().postMessage(req);
  });
}

// Strict concurrency limiters so opening a page of large drawings never spikes RAM or freezes the tab
const MAX_CONCURRENT_FETCH = 8;
const MAX_CONCURRENT_DECODE = 1;

class AsyncSemaphore {
  private active = 0;
  private queue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  constructor(private readonly max: number) {}

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(() => this.release());
    }
    return new Promise((resolve, reject) => {
      const entry: {
        resolve: () => void;
        reject: (err: Error) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      } = {
        resolve: () => {
          if (entry.signal && entry.onAbort) {
            entry.signal.removeEventListener('abort', entry.onAbort);
          }
          this.active++;
          resolve(() => this.release());
        },
        reject,
        signal,
      };
      if (signal) {
        entry.onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx !== -1) this.queue.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    while (this.active < this.max && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) {
        next.resolve();
        break;
      }
    }
  }
}

const fetchSemaphore = new AsyncSemaphore(MAX_CONCURRENT_FETCH);
const decodeSemaphore = new AsyncSemaphore(MAX_CONCURRENT_DECODE);

// Bounded in-memory Object URL LRU caches (with strict URL.revokeObjectURL on eviction)
// Keeps ~300 tiny 150px WebP thumbs and ~40 1280px WebP previews instant on reopen.
class ObjectUrlLru {
  private map = new Map<string, string>();
  constructor(private readonly maxEntries: number) {}

  get(key: string): string | null {
    const val = this.map.get(key);
    if (!val) return null;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  setBlob(key: string, blob: Blob): string {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
      this.map.set(key, existing);
      return existing;
    }
    const url = URL.createObjectURL(blob);
    this.map.set(key, url);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
    }
    return url;
  }

  delete(key: string): void {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
      URL.revokeObjectURL(existing);
    }
  }
}

const thumbUrlLru = new ObjectUrlLru(2000);
const preview500UrlLru = new ObjectUrlLru(60);

export function getMemoryThumbUrl(drawingId: string): string | null {
  return thumbUrlLru.get(drawingId);
}

export function cacheMemoryThumbBlob(drawingId: string, blob: Blob): string {
  return thumbUrlLru.setBlob(drawingId, blob);
}

export function getMemoryPreview500Url(drawingId: string): string | null {
  return preview500UrlLru.get(drawingId);
}

export function cacheMemoryPreview500Blob(drawingId: string, blob: Blob): string {
  return preview500UrlLru.setBlob(drawingId, blob);
}

// Deduped in-flight fetches so scrolling rapidly doesn't fetch the same thumb twice
const inFlightThumbs = new Map<string, Promise<Blob | null>>();
const inFlightPreviews = new Map<string, Promise<Blob | null>>();

// If a remote image origin blocks CORS fetch() from the current app origin, stop firing
// doomed CORS fetches and let <img> tags load the URL directly without CORS errors.
const corsBlockedOrigins = new Set<string>();

function getOriginKey(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Resolves a 300w thumbnail blob for a drawing:
 * 1. Check IndexedDB `thumbnails` (auto-upgrading pre-300w entries once if remote URL exists)
 * 2. Fetch remote `format=auto,width=300` URL under strict concurrency cap (max 3).
 *    If already compact (<= 350 KB, true for Cloudflare 300w transforms), cache directly with zero decode cost;
 *    otherwise downscale 1 at a time in the Web Worker to 300px WebP.
 */
export async function resolveThumbnailBlob(
  drawingId: string,
  thumbUrl: string | null,
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (signal?.aborted) return null;

  const cachedThumb = await getThumbnailBlob(drawingId).catch(() => undefined);
  if (
    cachedThumb?.blob &&
    (cachedThumb.targetWidth === THUMB_TARGET_WIDTH || !thumbUrl)
  ) {
    thumbUrlLru.setBlob(drawingId, cachedThumb.blob);
    return cachedThumb.blob;
  }
  if (signal?.aborted) return null;

  const existing = inFlightThumbs.get(drawingId);
  if (existing) return existing;

  const task = (async (): Promise<Blob | null> => {
    try {
      if (!thumbUrl) return cachedThumb?.blob ?? null;
      const originKey = getOriginKey(thumbUrl);
      if (originKey && corsBlockedOrigins.has(originKey)) {
        return cachedThumb?.blob ?? null;
      }

      let remoteBlob: Blob;
      const releaseFetch = await fetchSemaphore.acquire(signal);
      try {
        const res = await fetch(thumbUrl, {
          mode: 'cors',
          credentials: 'omit',
          signal,
        });
        if (!res.ok) {
          if (res.status === 404) {
            throw new Error('HTTP_404');
          }
          return cachedThumb?.blob ?? null;
        }
        remoteBlob = await res.blob();
      } catch (fetchErr) {
        if (fetchErr instanceof TypeError && originKey) {
          corsBlockedOrigins.add(originKey);
          return cachedThumb?.blob ?? null;
        }
        throw fetchErr;
      } finally {
        releaseFetch();
      }

      if (signal?.aborted) return null;

      // Fast path: Cloudflare format=auto,width=300 returns tiny (~10-40KB) WebP/AVIF blobs directly
      if (remoteBlob.size <= 350_000) {
        thumbUrlLru.delete(drawingId);
        thumbUrlLru.setBlob(drawingId, remoteBlob);
        await putThumbnailBlob({
          id: drawingId,
          blob: remoteBlob,
          width: THUMB_TARGET_WIDTH,
          height: THUMB_TARGET_WIDTH,
          targetWidth: THUMB_TARGET_WIDTH,
          cachedAt: Date.now(),
        }).catch(() => {});
        return remoteBlob;
      }

      // Fallback when R2 returned an un-transformed large original: downscale 1 at a time in Worker
      const releaseDecode = await decodeSemaphore.acquire(signal);
      try {
        const processed = await runImageWorker(
          remoteBlob,
          'thumbFromPreview',
          THUMB_TARGET_WIDTH,
          1280,
        );
        if (processed.thumbBlob) {
          thumbUrlLru.delete(drawingId);
          thumbUrlLru.setBlob(drawingId, processed.thumbBlob);
          await putThumbnailBlob({
            id: drawingId,
            blob: processed.thumbBlob,
            width: processed.width || THUMB_TARGET_WIDTH,
            height: processed.height || THUMB_TARGET_WIDTH,
            targetWidth: THUMB_TARGET_WIDTH,
            dHash: processed.dHash,
            cachedAt: Date.now(),
          }).catch(() => {});
          return processed.thumbBlob;
        }
        return remoteBlob;
      } finally {
        releaseDecode();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      throw err;
    } finally {
      inFlightThumbs.delete(drawingId);
    }
  })();

  inFlightThumbs.set(drawingId, task);
  return task;
}

/**
 * Resolves a crisp 3000w preview blob for Bottom View:
 * Checks IndexedDB first (upgrading pre-3000w entries once); if missing, fetches
 * `format=auto,width=3000` and caches in IndexedDB + bounded memory LRU.
 */
export async function resolvePreview500Blob(
  drawingId: string,
  previewUrl: string | null,
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (signal?.aborted) return null;

  const cachedPreview = await getPreview500Blob(drawingId).catch(() => undefined);
  if (
    cachedPreview?.blob &&
    (cachedPreview.targetWidth === PREVIEW_TARGET_WIDTH || !previewUrl)
  ) {
    preview500UrlLru.setBlob(drawingId, cachedPreview.blob);
    return cachedPreview.blob;
  }
  if (signal?.aborted || !previewUrl) return cachedPreview?.blob ?? null;

  const existing = inFlightPreviews.get(drawingId);
  if (existing) return existing;

  const task = (async (): Promise<Blob | null> => {
    try {
      const originKey = getOriginKey(previewUrl);
      if (originKey && corsBlockedOrigins.has(originKey)) {
        return cachedPreview?.blob ?? null;
      }
      let res: Response;
      try {
        res = await fetch(previewUrl, {
          mode: 'cors',
          credentials: 'omit',
          signal,
        });
      } catch (fetchErr) {
        if (fetchErr instanceof TypeError && originKey) {
          corsBlockedOrigins.add(originKey);
        }
        return cachedPreview?.blob ?? null;
      }
      if (!res.ok) return cachedPreview?.blob ?? null;
      const remoteBlob = await res.blob();
      if (signal?.aborted) return null;

      // Cloudflare format=auto,width=3000 returns optimized WebP/AVIF directly — cache without re-encoding
      if (remoteBlob.size <= 3_000_000) {
        preview500UrlLru.delete(drawingId);
        preview500UrlLru.setBlob(drawingId, remoteBlob);
        await putPreview500Blob({
          id: drawingId,
          blob: remoteBlob,
          width: PREVIEW_TARGET_WIDTH,
          height: PREVIEW_TARGET_WIDTH,
          targetWidth: PREVIEW_TARGET_WIDTH,
          cachedAt: Date.now(),
        }).catch(() => {});
        return remoteBlob;
      }

      // Fallback for huge >3MB un-transformed originals: resize cleanly to max 3000w WebP in Worker
      const processed = await runImageWorker(
        remoteBlob,
        'thumbFromPreview',
        THUMB_TARGET_WIDTH,
        PREVIEW_TARGET_WIDTH,
      );
      const compactPreview = processed.preview500Blob || remoteBlob;

      preview500UrlLru.delete(drawingId);
      preview500UrlLru.setBlob(drawingId, compactPreview);
      await putPreview500Blob({
        id: drawingId,
        blob: compactPreview,
        width: processed.width || PREVIEW_TARGET_WIDTH,
        height: processed.height || PREVIEW_TARGET_WIDTH,
        targetWidth: PREVIEW_TARGET_WIDTH,
        dHash: processed.dHash,
        cachedAt: Date.now(),
      }).catch(() => {});

      return compactPreview;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      return cachedPreview?.blob ?? null;
    } finally {
      inFlightPreviews.delete(drawingId);
    }
  })();

  inFlightPreviews.set(drawingId, task);
  return task;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
