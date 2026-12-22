import { useEffect, useRef } from 'react';

interface UsePinchZoomOptions {
  enabled: boolean;
  onZoomOut: () => void;
  onZoomIn: (targetElement: HTMLElement | null) => void;
}

/**
 * Unified 2-finger pinch-zoom gesture hook for BOTH touchscreens and desktop trackpads/wheels.
 * - 2-finger zoom-out escapes up a level (Bottom -> Middle -> Top).
 * - 2-finger zoom-in resolves the element at the gesture midpoint and enters it.
 */
export function usePinchZoom({ enabled, onZoomOut, onZoomIn }: UsePinchZoomOptions): void {
  const callbacksRef = useRef({ onZoomOut, onZoomIn });
  callbacksRef.current = { onZoomOut, onZoomIn };

  useEffect(() => {
    if (!enabled) return;

    let lastTriggerAt = 0;
    const COOLDOWN_MS = 420;

    // Touch pinch tracking
    let initialDist = 0;
    let pinchActive = false;
    let focalX = 0;
    let focalY = 0;

    // Trackpad wheel pinch accumulator
    let wheelAccum = 0;
    let wheelTimer: number | null = null;

    const canTrigger = () => Date.now() - lastTriggerAt > COOLDOWN_MS;
    const markTriggered = () => {
      lastTriggerAt = Date.now();
    };

    const resolveTargetAt = (x: number, y: number): HTMLElement | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      return el?.closest<HTMLElement>('[data-zoom-target]') ?? el;
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        initialDist = Math.hypot(dx, dy);
        focalX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        focalY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        pinchActive = true;
      } else {
        pinchActive = false;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!pinchActive || e.touches.length !== 2) return;
      e.preventDefault();
      if (!canTrigger()) return;

      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = dist / Math.max(1, initialDist);

      if (ratio > 1.24) {
        pinchActive = false;
        markTriggered();
        callbacksRef.current.onZoomIn(resolveTargetAt(focalX, focalY));
      } else if (ratio < 0.78) {
        pinchActive = false;
        markTriggered();
        callbacksRef.current.onZoomOut();
      }
    };

    const handleTouchEnd = () => {
      pinchActive = false;
    };

    // Trackpad pinch gestures fire wheel events with ctrlKey = true on Chrome/Firefox/Edge/macOS
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (!canTrigger()) return;

      wheelAccum += e.deltaY;
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        wheelAccum = 0;
      }, 160);

      // Negative deltaY = pinch outward (zoom in); positive deltaY = pinch inward (zoom out)
      if (wheelAccum < -36) {
        wheelAccum = 0;
        markTriggered();
        callbacksRef.current.onZoomIn(resolveTargetAt(e.clientX, e.clientY));
      } else if (wheelAccum > 36) {
        wheelAccum = 0;
        markTriggered();
        callbacksRef.current.onZoomOut();
      }
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('wheel', handleWheel);
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
    };
  }, [enabled]);
}
