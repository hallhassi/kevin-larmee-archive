import { useEffect, useRef, useState } from 'react';
import { getPreview500Blob, getThumbnailBlob } from '../lib/idbCache';
import { cacheMemoryThumbBlob, getMemoryThumbUrl, resolveThumbnailBlob } from '../lib/workerClient';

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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const initialMemUrl = drawingId && !pruneOn404 ? getMemoryThumbUrl(drawingId) : null;
  const [inView, setInView] = useState(Boolean(initialMemUrl));
  const [srcUrl, setSrcUrl] = useState<string | null>(initialMemUrl);
  const [failed, setFailed] = useState(false);
  const on404Ref = useRef(on404);
  on404Ref.current = on404;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      { rootMargin: '600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [drawingId, pruneOn404]);

  useEffect(() => {
    let active = true;
    let ephemeralObjectUrl: string | null = null;
    const controller = new AbortController();
    setFailed(false);

    if (!drawingId || !inView) {
      setSrcUrl(null);
      return;
    }

    if (!pruneOn404) {
      const memUrl = getMemoryThumbUrl(drawingId);
      if (memUrl) {
        setSrcUrl(memUrl);
        return;
      }
    }

    setSrcUrl(null);

    const load = async () => {
      try {
        if (pruneOn404) {
          const thumb = await getThumbnailBlob(drawingId);
          if (!active) return;
          if (thumb?.blob) {
            ephemeralObjectUrl = URL.createObjectURL(thumb.blob);
            setSrcUrl(ephemeralObjectUrl);
            return;
          }
          const prev = await getPreview500Blob(drawingId);
          if (!active) return;
          if (prev?.blob) {
            ephemeralObjectUrl = URL.createObjectURL(prev.blob);
            setSrcUrl(ephemeralObjectUrl);
            return;
          }
          if (preview500Url) {
            setSrcUrl(preview500Url);
            return;
          }
          on404Ref.current?.();
          return;
        }

        const blob = await resolveThumbnailBlob(drawingId, preview500Url, controller.signal);
        if (!active) return;
        if (blob) {
          const cachedUrl = cacheMemoryThumbBlob(drawingId, blob);
          setSrcUrl(cachedUrl);
        } else if (preview500Url && !controller.signal.aborted) {
          setSrcUrl(preview500Url);
        } else if (!controller.signal.aborted) {
          setFailed(true);
        }
      } catch (err) {
        if (!active || controller.signal.aborted) return;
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
      controller.abort();
      if (ephemeralObjectUrl) {
        URL.revokeObjectURL(ephemeralObjectUrl);
      }
    };
  }, [drawingId, preview500Url, pruneOn404, inView]);

  if (!drawingId || failed) {
    return (
      <div
        ref={containerRef}
        className={`flex items-center justify-center bg-[var(--surface)] text-[var(--muted)] text-xs select-none overflow-hidden ${className}`}
      >
        <span className="truncate px-2">{emptyLabel || '—'}</span>
      </div>
    );
  }

  if (!inView || !srcUrl) {
    return (
      <div
        ref={containerRef}
        className={`bg-[var(--surface)] select-none overflow-hidden ${className}`}
        aria-label={alt}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={`overflow-hidden flex items-center justify-center bg-[var(--surface)] ${className}`}
    >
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
