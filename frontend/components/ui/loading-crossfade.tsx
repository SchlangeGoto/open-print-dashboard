"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ReactNode,
} from "react";
import { cn } from "cn";

import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * Crossfades from a skeleton to loaded content on the initial load only.
 *
 * The skeleton is overlaid on top of the content while it fades out, so the
 * swap never shifts layout and never blocks interaction with the content.
 * Background refreshes do not toggle `loading`, so they update in place.
 */
interface LoadingCrossfadeProps {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
  className?: string;
}

type Phase = "loading" | "revealing" | "ready";

// Mirrors --motion-normal (200ms) with a small buffer; onAnimationEnd normally
// unmounts the overlay first. The timer is the fallback for skipped animations.
const REVEAL_FALLBACK_MS = 280;

function LoadingCrossfade({
  loading,
  skeleton,
  children,
  className,
}: LoadingCrossfadeProps) {
  const reducedMotion = useReducedMotion();
  const [prevLoading, setPrevLoading] = useState(loading);
  const [phase, setPhase] = useState<Phase>(loading ? "loading" : "ready");
  const timerRef = useRef<number | null>(null);

  // Derive loading -> revealing during render so the content reveals on the
  // very first frame without a one-frame skeleton lag or effect-driven state.
  if (loading !== prevLoading) {
    setPrevLoading(loading);
    if (loading) {
      setPhase("loading");
    } else if (reducedMotion) {
      setPhase("ready");
    } else {
      setPhase("revealing");
    }
  }

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const revealing = !loading && phase === "revealing" && !reducedMotion;

  useEffect(() => {
    clearTimer();
    if (!revealing) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setPhase("ready");
    }, REVEAL_FALLBACK_MS);
    return clearTimer;
  }, [revealing, clearTimer]);

  function handleOverlayAnimationEnd(event: AnimationEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (event.animationName !== "opd-crossfade-out") return;
    clearTimer();
    setPhase("ready");
  }

  if (loading) {
    return <div className={className}>{skeleton}</div>;
  }

  return (
    <div className={cn("relative", className)}>
      <div className={revealing ? "opd-crossfade-in" : undefined}>
        {children}
      </div>
      {revealing ? (
        <div
          aria-hidden="true"
          inert
          data-slot="loading-crossfade-skeleton"
          className="opd-crossfade-out pointer-events-none absolute inset-0 z-10 overflow-hidden"
          onAnimationEnd={handleOverlayAnimationEnd}
        >
          {skeleton}
        </div>
      ) : null}
    </div>
  );
}

export { LoadingCrossfade };
