import { zipSync } from 'fflate';
import { getLocalOriginalBlob, getPreview500Blob } from './idbCache';
import { getOriginalR2Url, getPreview500Url, getThumbUrl } from './r2Urls';
import type { ArchiveMeta, Drawing } from '../types/archive';

export const R2_FREE_TIER_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 2 ? 2 : 0)} ${units[idx]}`;
}

export function formatDateShort(ms: number): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '—';
  }
}

export function splitArchivePath(rawPath: string): {
  directoryPath: string;
  originalFilename: string;
} {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) {
    return { directoryPath: '', originalFilename: normalized };
  }
  return {
    directoryPath: normalized.slice(0, lastSlash),
    originalFilename: normalized.slice(lastSlash + 1),
  };
}

export function hammingDistanceHex(hexA: string, hexB: string): number {
  if (!hexA || !hexB || hexA.length !== hexB.length) return 64;
  let dist = 0;
  for (let i = 0; i < hexA.length; i++) {
    const xor = parseInt(hexA[i], 16) ^ parseInt(hexB[i], 16);
    dist += (xor & 1) + ((xor >> 1) & 1) + ((xor >> 2) & 1) + ((xor >> 3) & 1);
  }
  return dist;
}

export function seededShuffle<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  let s = seed | 0;
  const nextRand = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function pickRandomCoverId(ids: string[], seedKey: string): string | null {
  if (ids.length === 0) return null;
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i++) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = Math.abs(hash) % ids.length;
  return ids[idx];
}

async function resolveDownloadBlob(drawing: Drawing, meta: ArchiveMeta | null): Promise<Blob | null> {
  const localOrig = await getLocalOriginalBlob(drawing.id);
  if (localOrig?.blob) return localOrig.blob;

  const origUrl = getOriginalR2Url(drawing, meta);
  if (origUrl) {
    try {
      const res = await fetch(origUrl, { mode: 'cors' });
      if (res.ok) return await res.blob();
    } catch {
      // Fall back below
    }
  }

  const local500 = await getPreview500Blob(drawing.id);
  if (local500?.blob) return local500.blob;

  const p500 = getPreview500Url(drawing, meta);
  if (p500) {
    try {
      const res = await fetch(p500, { mode: 'cors' });
      if (res.ok) return await res.blob();
    } catch {
      // Skip failed download
    }
  }

  return null;
}

export async function downloadDrawings(drawings: Drawing[], meta: ArchiveMeta | null): Promise<void> {
  for (const drawing of drawings) {
    const blob = await resolveDownloadBlob(drawing, meta);
    if (!blob) continue;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // Sanitize filename only for OS download safety while keeping readability
    a.download = drawing.originalFilename.replace(/[\\/:*?"<>|]/g, '_') || `${drawing.id}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    if (drawings.length > 1) {
      await new Promise((r) => setTimeout(r, 180));
    }
  }
}

export async function downloadDrawingsAsZip(
  drawings: Drawing[],
  meta: ArchiveMeta | null,
  zipBaseName: string,
): Promise<void> {
  if (drawings.length === 0) return;
  const files: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>();

  const CONCURRENCY = 4;
  for (let i = 0; i < drawings.length; i += CONCURRENCY) {
    const batch = drawings.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (drawing) => {
        const blob = await resolveDownloadBlob(drawing, meta);
        if (!blob) return;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const baseClean =
          drawing.originalFilename.replace(/[\\/:*?"<>|]/g, '_').trim() || `${drawing.id}.jpg`;
        let entryName = baseClean;
        if (usedNames.has(entryName)) {
          const dotIdx = baseClean.lastIndexOf('.');
          const stem = dotIdx > 0 ? baseClean.slice(0, dotIdx) : baseClean;
          const ext = dotIdx > 0 ? baseClean.slice(dotIdx) : '';
          let n = 2;
          while (usedNames.has(`${stem}_${n}${ext}`)) n++;
          entryName = `${stem}_${n}${ext}`;
        }
        usedNames.add(entryName);
        files[entryName] = bytes;
      }),
    );
  }

  if (Object.keys(files).length === 0) return;

  // Store mode (level: 0) is near-instant since images are already compressed
  const zipped = zipSync(files, { level: 0 });
  const zipBytes = new Uint8Array(zipped.byteLength);
  zipBytes.set(zipped);
  const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
  const safeZipName =
    zipBaseName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'archive-selection';
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeZipName}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildExternalGalleryMarkup(
  drawings: Drawing[],
  meta: ArchiveMeta | null,
): string | null {
  const imgLines: string[] = [];
  for (const d of drawings) {
    const fullUrl = getPreview500Url(d, meta) || getOriginalR2Url(d, meta);
    const thumbUrl = getThumbUrl(d, meta) || fullUrl;
    if (!fullUrl || !thumbUrl) continue;
    const filenameAttr = d.originalFilename
      ? ` data-filename="${escapeHtmlAttr(d.originalFilename)}"`
      : '';
    imgLines.push(
      `  <img src="${escapeHtmlAttr(fullUrl)}" data-thumb-src="${escapeHtmlAttr(thumbUrl)}" data-full-src="${escapeHtmlAttr(fullUrl)}"${filenameAttr}>`,
    );
  }
  if (imgLines.length === 0) return null;
  return `<div data-external-gallery="gallery">\n${imgLines.join('\n')}\n</div>`;
}

export async function copyDrawingsToExternalClipboard(
  drawings: Drawing[],
  meta: ArchiveMeta | null,
): Promise<boolean> {
  const markup = buildExternalGalleryMarkup(drawings, meta);
  if (!markup) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    try {
      if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
        const item = new ClipboardItem({
          'text/plain': new Blob([markup], { type: 'text/plain' }),
          'text/html': new Blob([markup], { type: 'text/html' }),
        });
        await navigator.clipboard.write([item]);
        return true;
      }
    } catch {
      // Fall through to writeText / execCommand fallback
    }
    try {
      if (typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(markup);
        return true;
      }
    } catch {
      // Fall through to execCommand fallback
    }
  }

  try {
    const onCopy = (ev: ClipboardEvent) => {
      ev.preventDefault();
      ev.clipboardData?.setData('text/plain', markup);
      ev.clipboardData?.setData('text/html', markup);
    };
    document.addEventListener('copy', onCopy, { once: true });
    const ta = document.createElement('textarea');
    ta.value = markup;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    document.removeEventListener('copy', onCopy);
    return ok;
  } catch {
    return false;
  }
}
