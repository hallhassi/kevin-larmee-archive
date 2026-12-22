/// <reference lib="webworker" />

export interface WorkerProcessRequest {
  jobId: string;
  mode: 'ingest' | 'thumbFromPreview';
  blob: Blob;
  thumbMaxPx: number;
  previewMaxWidth: number;
}

export interface WorkerProcessResponse {
  jobId: string;
  ok: boolean;
  error?: string;
  sha256Prefix?: string;
  dHash?: string;
  width?: number;
  height?: number;
  thumbBlob?: Blob;
  preview500Blob?: Blob;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function computeDHash(bitmap: ImageBitmap): string {
  // 9x8 grayscale gradient -> 64-bit difference hash
  const canvas = new OffscreenCanvas(9, 8);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '';
  ctx.drawImage(bitmap, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);
  let bits = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const idxL = (y * 9 + x) * 4;
      const idxR = (y * 9 + x + 1) * 4;
      const lumL = data[idxL] * 0.299 + data[idxL + 1] * 0.587 + data[idxL + 2] * 0.114;
      const lumR = data[idxR] * 0.299 + data[idxR + 1] * 0.587 + data[idxR + 2] * 0.114;
      bits += lumL > lumR ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

async function renderContainedBlob(
  bitmap: ImageBitmap,
  maxWidth: number,
  maxHeight: number,
  quality: number,
): Promise<Blob> {
  const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(targetW, targetH);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);

  try {
    return await canvas.convertToBlob({ type: 'image/webp', quality });
  } catch {
    return await canvas.convertToBlob({ type: 'image/jpeg', quality });
  }
}

self.onmessage = async (event: MessageEvent<WorkerProcessRequest>) => {
  const { jobId, mode, blob, thumbMaxPx, previewMaxWidth } = event.data;
  try {
    if (mode === 'thumbFromPreview') {
      let bitmap: ImageBitmap;
      if (blob.size > 450_000) {
        try {
          bitmap = await createImageBitmap(blob, {
            resizeWidth: previewMaxWidth,
            resizeQuality: 'high',
          });
        } catch {
          bitmap = await createImageBitmap(blob);
        }
      } else {
        bitmap = await createImageBitmap(blob);
      }

      const width = bitmap.width;
      const height = bitmap.height;
      const dHash = computeDHash(bitmap);
      const previewScale = Math.min(1, previewMaxWidth / width);
      const previewH = Math.max(1, Math.round(height * previewScale));
      const preview500Blob =
        blob.size > 450_000 || width > previewMaxWidth
          ? await renderContainedBlob(bitmap, previewMaxWidth, previewH, 0.86)
          : blob;
      const thumbBlob = await renderContainedBlob(bitmap, thumbMaxPx, thumbMaxPx, 0.8);
      bitmap.close();
      const response: WorkerProcessResponse = {
        jobId,
        ok: true,
        dHash,
        width,
        height,
        thumbBlob,
        preview500Blob,
      };
      self.postMessage(response);
      return;
    }

    const bitmap = await createImageBitmap(blob);
    const width = bitmap.width;
    const height = bitmap.height;
    const dHash = computeDHash(bitmap);

    // Ingest mode: compute SHA-256, build width=500 preview, then build 150px thumb from preview
    const buffer = await blob.arrayBuffer();
    const shaHex = await computeSha256Hex(buffer);
    const sha256Prefix = shaHex.slice(0, 20);

    const previewScale = Math.min(1, previewMaxWidth / width);
    const previewH = Math.max(1, Math.round(height * previewScale));
    const preview500Blob = await renderContainedBlob(
      bitmap,
      previewMaxWidth,
      previewH,
      0.85,
    );
    bitmap.close();

    // Generate 150px thumb blob directly from the width=500 preview blob
    const previewBitmap = await createImageBitmap(preview500Blob);
    const thumbBlob = await renderContainedBlob(previewBitmap, thumbMaxPx, thumbMaxPx, 0.8);
    previewBitmap.close();

    const response: WorkerProcessResponse = {
      jobId,
      ok: true,
      sha256Prefix,
      dHash,
      width,
      height,
      thumbBlob,
      preview500Blob,
    };
    self.postMessage(response);
  } catch (err) {
    const response: WorkerProcessResponse = {
      jobId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
