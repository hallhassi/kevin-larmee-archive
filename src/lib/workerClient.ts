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

export function runImageWorker(
  blob: Blob,
  mode: 'ingest' | 'thumbFromPreview',
  thumbMaxPx = 150,
  previewMaxWidth = 500,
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

// Deduped in-flight fetches so scrolling rapidly doesn't fetch the same thumb twice
const inFlightThumbs = new Map<string, Promise<Blob | null>>();

/**
 * Resolves a 150px thumbnail blob for a drawing:
 * 1. Check IndexedDB `thumbnails`
 * 2. Check IndexedDB `previews500` and downsample via Web Worker
 * 3. Fetch remote `format=auto,width=500` preview URL, cache preview + downsample to 150px via Web Worker
 */
export function resolveThumbnailBlob(
  drawingId: string,
  preview500Url: string | null,
): Promise<Blob | null> {
  const existing = inFlightThumbs.get(drawingId);
  if (existing) return existing;

  const task = (async (): Promise<Blob | null> => {
    try {
      const cachedThumb = await getThumbnailBlob(drawingId);
      if (cachedThumb?.blob) return cachedThumb.blob;

      const cachedPreview = await getPreview500Blob(drawingId);
      if (cachedPreview?.blob) {
        const processed = await runImageWorker(cachedPreview.blob, 'thumbFromPreview', 150, 500);
        if (processed.thumbBlob) {
          await putThumbnailBlob({
            id: drawingId,
            blob: processed.thumbBlob,
            width: processed.width || 150,
            height: processed.height || 150,
            dHash: processed.dHash,
            cachedAt: Date.now(),
          });
          return processed.thumbBlob;
        }
      }

      if (!preview500Url) return null;

      const res = await fetch(preview500Url, { mode: 'cors', credentials: 'omit' });
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error('HTTP_404');
        }
        return null;
      }
      const remoteBlob = await res.blob();
      const processed = await runImageWorker(remoteBlob, 'thumbFromPreview', 150, 500);

      await putPreview500Blob({
        id: drawingId,
        blob: remoteBlob,
        width: processed.width || 500,
        height: processed.height || 500,
        dHash: processed.dHash,
        cachedAt: Date.now(),
      });

      if (processed.thumbBlob) {
        await putThumbnailBlob({
          id: drawingId,
          blob: processed.thumbBlob,
          width: processed.width || 150,
          height: processed.height || 150,
          dHash: processed.dHash,
          cachedAt: Date.now(),
        });
        return processed.thumbBlob;
      }

      return remoteBlob;
    } finally {
      inFlightThumbs.delete(drawingId);
    }
  })();

  inFlightThumbs.set(drawingId, task);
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
