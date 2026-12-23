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
  const useDirectBrowserCache = Boolean(preview500Url && !pruneOn404);
  const initialMemUrl =
    drawingId && !pruneOn404 && !useDirectBrowserCache ? getMemoryThumbUrl(drawingId) : null;

  // Latch once a tile comes within 1600px of viewport so scrolled images stay mounted & cached by the browser
  const [hasEnteredView, setHasEnteredView] = useState(Boolean(initialMemUrl));
  const [fallbackSrcUrl, setFallbackSrcUrl] = useState<string | null>(initialMemUrl);
  const [failed, setFailed] = useState(false);
  const on404Ref = useRef(on404);
  on404Ref.current = on404;

  useEffect(() => {
    setFailed(false);
  }, [drawingId, preview500Url]);

  useEffect(() => {
    if (hasEnteredView) return;
    const el = containerRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setHasEnteredView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setHasEnteredView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '1600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasEnteredView, drawingId, pruneOn404]);

  // IndexedDB / Worker fallback ONLY for local-only drawings (no R2 URL) or Trash pruneOn404 check
  useEffect(() => {
    if (useDirectBrowserCache) {
      setFallbackSrcUrl(null);
      return;
    }

    let active = true;
    let ephemeralObjectUrl: string | null = null;
    const controller = new AbortController();

    if (!drawingId || !hasEnteredView) {
      setFallbackSrcUrl(null);
      return;
    }

    if (!pruneOn404) {
      const memUrl = getMemoryThumbUrl(drawingId);
      if (memUrl) {
        setFallbackSrcUrl(memUrl);
        return;
      }
    }

    setFallbackSrcUrl(null);

    const load = async () => {
      try {
        if (pruneOn404) {
          const thumb = await getThumbnailBlob(drawingId);
          if (!active) return;
          if (thumb?.blob) {
            ephemeralObjectUrl = URL.createObjectURL(thumb.blob);
            setFallbackSrcUrl(ephemeralObjectUrl);
            return;
          }
          const prev = await getPreview500Blob(drawingId);
          if (!active) return;
          if (prev?.blob) {
            ephemeralObjectUrl = URL.createObjectURL(prev.blob);
            setFallbackSrcUrl(ephemeralObjectUrl);
            return;
          }
          if (preview500Url) {
            setFallbackSrcUrl(preview500Url);
            return;
          }
          on404Ref.current?.();
          return;
        }

        const blob = await resolveThumbnailBlob(drawingId, preview500Url, controller.signal);
        if (!active) return;
        if (blob) {
          const cachedUrl = cacheMemoryThumbBlob(drawingId, blob);
          setFallbackSrcUrl(cachedUrl);
        } else if (!controller.signal.aborted) {
          setFailed(true);
        }
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        if (err instanceof Error && err.message === 'HTTP_404' && pruneOn404) {
          on404Ref.current?.();
          return;
        }
        setFailed(true);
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
  }, [useDirectBrowserCache, drawingId, preview500Url, pruneOn404, hasEnteredView]);

  const effectiveSrc = useDirectBrowserCache
    ? hasEnteredView
      ? preview500Url
      : null
    : fallbackSrcUrl;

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

  if (!hasEnteredView || !effectiveSrc) {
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
        src={effectiveSrc}
        alt={alt}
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
