"use client";

import { useEffect, useRef, useState } from "react";

import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * Count from the current value to `value` once, on mount.
 *
 * Later changes are applied in place: polling must not replay the animation
 * on every refresh.
 */
export function useCountUp(
  value: number,
  duration = 600,
  enabled = true,
): number {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(!enabled || reduced ? value : 0);
  const finishedRef = useRef(reduced);
  const currentRef = useRef(display);

  useEffect(() => {
    if (!enabled) return;

    if (reduced || finishedRef.current || duration <= 0 || !Number.isFinite(value)) {
      finishedRef.current = true;
      if (currentRef.current !== value) {
        currentRef.current = value;
        setDisplay(value);
      }
      return;
    }

    const from = currentRef.current;
    if (from === value) {
      finishedRef.current = true;
      return;
    }

    const started = performance.now();
    let frame = 0;
    let last = from;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      // easeOutCubic matches the CSS ease-out used for the spool fill.
      const eased = 1 - (1 - progress) ** 3;
      const next =
        progress < 1 ? Math.round(from + (value - from) * eased) : value;
      if (next !== last) {
        last = next;
        currentRef.current = next;
        setDisplay(next);
      }
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        finishedRef.current = true;
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced, duration, enabled]);

  return enabled ? display : value;
}
