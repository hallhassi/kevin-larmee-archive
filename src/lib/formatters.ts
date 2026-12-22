import { getLocalOriginalBlob, getPreview500Blob } from './idbCache';
import { getOriginalR2Url, getPreview500Url } from './r2Urls';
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

export async function downloadDrawings(drawings: Drawing[], meta: ArchiveMeta | null): Promise<void> {
  for (const drawing of drawings) {
    let blob: Blob | null = null;
    const localOrig = await getLocalOriginalBlob(drawing.id);
    if (localOrig?.blob) {
      blob = localOrig.blob;
    } else {
      const origUrl = getOriginalR2Url(drawing, meta);
      if (origUrl) {
        try {
          const res = await fetch(origUrl, { mode: 'cors' });
          if (res.ok) blob = await res.blob();
        } catch {
          // Fall back below
        }
      }
      if (!blob) {
        const local500 = await getPreview500Blob(drawing.id);
        if (local500?.blob) blob = local500.blob;
      }
      if (!blob) {
        const p500 = getPreview500Url(drawing, meta);
        if (p500) {
          try {
            const res = await fetch(p500, { mode: 'cors' });
            if (res.ok) blob = await res.blob();
          } catch {
            // Skip failed download
          }
        }
      }
    }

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
