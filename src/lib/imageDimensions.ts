/**
 * Zero-dependency binary header dimension parser for JPEG, PNG, WebP, GIF, and BMP.
 * Uses HTTP Range requests (first 64 KB) to read exact pixel width & height directly
 * from R2 originals with zero Cloudflare Image Transformations and zero pixel decoding.
 */

export const CLOUDFLARE_MAX_PIXEL_AREA = 100_000_000;

export interface ImageDimensions {
  width: number;
  height: number;
}

function readU16BE(buf: Uint8Array, offset: number): number {
  return (buf[offset] << 8) | buf[offset + 1];
}

function readU16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) >>> 0) +
    (buf[offset + 1] << 16) +
    (buf[offset + 2] << 8) +
    buf[offset + 3]
  );
}

function readI32LE(buf: Uint8Array, offset: number): number {
  return (
    buf[offset] |
    (buf[offset + 1] << 8) |
    (buf[offset + 2] << 16) |
    (buf[offset + 3] << 24)
  );
}

export function parseImageDimensions(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 16) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = readU32BE(buf, 16);
    const height = readU32BE(buf, 20);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // GIF: "GIF87a" or "GIF89a", width@6, height@8 (LE)
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46
  ) {
    const width = readU16LE(buf, 6);
    const height = readU16LE(buf, 8);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // BMP: "BM", width@18, height@22 (signed LE)
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    const width = Math.abs(readI32LE(buf, 18));
    const height = Math.abs(readI32LE(buf, 22));
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // WebP: "RIFF"...."WEBP"
  if (
    buf.length >= 30 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    const c0 = buf[12];
    const c1 = buf[13];
    const c2 = buf[14];
    const c3 = buf[15];
    // VP8X (extended)
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    }
    // VP8L (lossless)
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c && buf[20] === 0x2f) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { width, height };
    }
    // VP8  (lossy)
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
      if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        const width = readU16LE(buf, 26) & 0x3fff;
        const height = readU16LE(buf, 28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      }
    }
    return null;
  }

  // JPEG: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];

      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      // Start of Scan (compressed image data begins; SOF must appear before SOS)
      if (marker === 0xda) break;

      if (offset + 2 > buf.length) break;
      const segLen = readU16BE(buf, offset);
      if (segLen < 2) break;

      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSof) {
        if (offset + 7 <= buf.length) {
          const height = readU16BE(buf, offset + 3);
          const width = readU16BE(buf, offset + 5);
          if (width > 0 && height > 0) return { width, height };
        }
        break;
      }

      offset += segLen;
    }
  }

  return null;
}

/**
 * Probes exact pixel dimensions via minimal HTTP Range requests (64 KB -> 256 KB -> 1 MB).
 * Returns null if unreachable or unsupported format.
 */
export async function probeRemoteImageDimensions(url: string): Promise<ImageDimensions | null> {
  const ranges = [65_535, 262_143, 1_048_575];
  for (const endByte of ranges) {
    try {
      const res = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        headers: { Range: `bytes=0-${endByte}` },
      });
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      const dims = parseImageDimensions(buf);
      if (dims) return dims;
      // If server returned full file (200 OK or smaller than requested range), no need to retry
      if (res.status === 200 || buf.length < endByte) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return null;
}
