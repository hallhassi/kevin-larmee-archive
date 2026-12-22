import { useEffect, useRef, useState } from 'react';
import { getPreview500Blob, getThumbnailBlob } from '../lib/idbCache';
import { resolveThumbnailBlob } from '../lib/workerClient';

interface ThumbTileProps {
  drawingId: string | null;
  preview500Url: string | null;
  alt: string;
  fit: 'contain' | 'cover';
  className?: string;
  imgClassName?: string;
  emptyLabel?: string;
  /** Used for permanently deleted residual cache items: auto-prunes on 404 or missing cache */
  pruneOn404?: boolean;
  on404?: () => void;
}

export function ThumbTile({
  drawingId,
  preview500Url,
  alt,
  fit,
  className = '',
  imgClassName = '',
  emptyLabel = '',
  pruneOn404 = false,
  on404,
}: ThumbTileProps) {
  const [srcUrl, setSrcUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const on404Ref = useRef(on404);
  on404Ref.current = on404;

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;
    setFailed(false);
    setSrcUrl(null);

    if (!drawingId) {
      return;
    }

    const load = async () => {
      try {
        if (pruneOn404) {
          // For permanently deleted residual items, check IndexedDB first, else check cached URL
          const thumb = await getThumbnailBlob(drawingId);
          if (!active) return;
          if (thumb?.blob) {
            createdObjectUrl = URL.createObjectURL(thumb.blob);
            setSrcUrl(createdObjectUrl);
            return;
          }
          const prev = await getPreview500Blob(drawingId);
          if (!active) return;
          if (prev?.blob) {
            createdObjectUrl = URL.createObjectURL(prev.blob);
            setSrcUrl(createdObjectUrl);
            return;
          }
          if (preview500Url) {
            setSrcUrl(preview500Url);
            return;
          }
          on404Ref.current?.();
          return;
        }

        const blob = await resolveThumbnailBlob(drawingId, preview500Url);
        if (!active) return;
        if (blob) {
          createdObjectUrl = URL.createObjectURL(blob);
          setSrcUrl(createdObjectUrl);
        } else if (preview500Url) {
          setSrcUrl(preview500Url);
        } else {
          setFailed(true);
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof Error && err.message === 'HTTP_404' && pruneOn404) {
          on404Ref.current?.();
          return;
        }
        if (preview500Url) {
          setSrcUrl(preview500Url);
        } else {
          setFailed(true);
        }
      }
    };

    void load();

    return () => {
      active = false;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [drawingId, preview500Url, pruneOn404]);

  if (!drawingId || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-[var(--surface)] text-[var(--muted)] text-xs select-none overflow-hidden ${className}`}
      >
        <span className="truncate px-2">{emptyLabel || '—'}</span>
      </div>
    );
  }

  if (!srcUrl) {
    return (
      <div
        className={`bg-[var(--surface)] animate-pulse select-none overflow-hidden ${className}`}
        aria-label={alt}
      />
    );
  }

  return (
    <div className={`overflow-hidden flex items-center justify-center bg-[var(--surface)] ${className}`}>
      <img
        src={srcUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => {
          if (pruneOn404) {
            on404Ref.current?.();
          } else {
            setFailed(true);
          }
        }}
        className={`w-full h-full ${fit === 'cover' ? 'object-cover' : 'object-contain'} ${imgClassName}`}
      />
    </div>
  );
}
