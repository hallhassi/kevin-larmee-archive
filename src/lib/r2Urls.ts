import { auth } from './firebase';
import type { ArchiveMeta, Drawing } from '../types/archive';

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function buildSafeR2Key(sha256Prefix: string, originalFilename: string): string {
  const dotIdx = originalFilename.lastIndexOf('.');
  let ext = dotIdx >= 0 ? originalFilename.slice(dotIdx + 1).toLowerCase() : 'jpg';
  ext = ext.replace(/[^a-z0-9]/g, '').slice(0, 8) || 'jpg';
  return `drawings/${sha256Prefix}.${ext}`;
}

/**
 * Grid thumbnail Cloudflare Image Transformation URL:
 * /cdn-cgi/image/format=auto,width=300,onerror=redirect/<r2Key>
 */
export function getThumbUrl(drawing: Pick<Drawing, 'r2Key'>, meta: ArchiveMeta | null): string | null {
  if (!meta?.r2PublicBaseUrl || !drawing.r2Key) return null;
  const base = trimTrailingSlash(meta.r2PublicBaseUrl.trim());
  const cleanKey = drawing.r2Key.replace(/^\/+/, '');
  if (meta.useCfTransform) {
    return `${base}/cdn-cgi/image/format=auto,width=300,onerror=redirect/${cleanKey}`;
  }
  return `${base}/${cleanKey}`;
}

/**
 * Bottom View high-resolution Cloudflare Image Transformation URL:
 * /cdn-cgi/image/format=auto,width=3000,onerror=redirect/<r2Key>
 */
export function getPreview500Url(drawing: Pick<Drawing, 'r2Key'>, meta: ArchiveMeta | null): string | null {
  if (!meta?.r2PublicBaseUrl || !drawing.r2Key) return null;
  const base = trimTrailingSlash(meta.r2PublicBaseUrl.trim());
  const cleanKey = drawing.r2Key.replace(/^\/+/, '');
  if (meta.useCfTransform) {
    return `${base}/cdn-cgi/image/format=auto,width=3000,onerror=redirect/${cleanKey}`;
  }
  return `${base}/${cleanKey}`;
}

export function getOriginalR2Url(drawing: Pick<Drawing, 'r2Key'>, meta: ArchiveMeta | null): string | null {
  if (!meta?.r2PublicBaseUrl || !drawing.r2Key) return null;
  const base = trimTrailingSlash(meta.r2PublicBaseUrl.trim());
  const cleanKey = drawing.r2Key.replace(/^\/+/, '');
  return `${base}/${cleanKey}`;
}

export async function uploadBlobToR2Worker(
  workerUploadUrl: string,
  r2Key: string,
  blob: Blob,
  originalPath: string,
  originalFilename: string,
): Promise<void> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('Must be signed in to upload to R2 Worker');

  const endpoint = `${trimTrailingSlash(workerUploadUrl)}/${r2Key.replace(/^\/+/, '')}`;
  const res = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': blob.type || 'application/octet-stream',
      'X-Original-Path': encodeURIComponent(originalPath),
      'X-Original-Filename': encodeURIComponent(originalFilename),
    },
    body: blob,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`R2 Worker upload failed (${res.status}): ${text.slice(0, 200)}`);
  }
}

export async function deleteFromR2Worker(
  workerUploadUrl: string,
  r2Key: string,
): Promise<void> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) return;

  const endpoint = `${trimTrailingSlash(workerUploadUrl)}/${r2Key.replace(/^\/+/, '')}`;
  const res = await fetch(endpoint, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '');
    throw new Error(`R2 Worker delete failed (${res.status}): ${text.slice(0, 200)}`);
  }
}
