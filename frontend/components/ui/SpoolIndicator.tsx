"use client";

import { useEffect, useId, useState } from "react";

import { cn } from "cn";
import { useReducedMotion } from "@/lib/use-reduced-motion";

interface Props {
  remaining: number;
  total: number;
  color: string;
  size?: number;
  className?: string;
  /** The printer found the spool but not its weight. */
  unknown?: boolean;
}

export function SpoolIndicator({
  remaining,
  total,
  color,
  size = 120,
  className,
  unknown = false,
}: Props) {
  const reduced = useReducedMotion();
  const idPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const fillGradientId = `spool-fill-${idPrefix}`;
  const bodyGradientId = `spool-body-${idPrefix}`;
  const [mounted, setMounted] = useState(false);
  const pct = unknown
    ? 0
    : Math.max(0, Math.min(1, remaining / (total || 1)));
  const outerR = size / 2 - 4;
  const hubR = size * 0.18;
  // Start empty and fill on mount. Polls only change the target radius, so
  // the CSS transition interpolates without replaying from zero.
  const shownPct = mounted ? pct : 0;
  const filamentR = hubR + (outerR - hubR - 6) * shownPct;
  const lowStock = pct < 0.15;

  useEffect(() => {
    if (reduced) {
      setMounted(true);
      return;
    }
    // Two frames: the first paints the empty radius, the second changes the
    // target so the transition has a before-change style.
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setMounted(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [reduced]);

  return (
    <div
      role="img"
      aria-label={
        unknown
          ? "Spool with unknown remaining weight"
          : `Spool ${Math.round(pct * 100)} percent full`
      }
      className={cn("relative inline-flex", className)}
      style={{ width: size, height: size }}
      data-spool-fill="true"
      data-fill-pct={Math.round(pct * 100)}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <radialGradient id={fillGradientId} cx="40%" cy="35%" r="65%">
            <stop offset="0%" stopColor={color} stopOpacity="0.95" />
            <stop offset="100%" stopColor={color} stopOpacity="0.55" />
          </radialGradient>
          <radialGradient id={bodyGradientId} cx="50%" cy="30%" r="70%">
            <stop offset="0%" stopColor="var(--muted)" />
            <stop offset="100%" stopColor="var(--card)" />
          </radialGradient>
        </defs>

        {/* outer flange */}
        <circle
          cx={size / 2} cy={size / 2} r={outerR}
          fill={`url(#${bodyGradientId})`}
          stroke="var(--border)"
          strokeWidth="1.5"
        />

        {/* filament wound — smooth CSS transition only */}
        <circle
          data-spool-fill-circle="true"
          cx={size / 2} cy={size / 2}
          r={filamentR}
          fill={`url(#${fillGradientId})`}
          stroke={color}
          strokeWidth="0.5"
          style={{
            transition: reduced
              ? "none"
              : "r var(--motion-spool) var(--motion-ease-out)",
          }}
        />

        {/* hub body */}
        <circle cx={size / 2} cy={size / 2} r={hubR} fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
        {/* hub inner ring */}
        <circle cx={size / 2} cy={size / 2} r={hubR * 0.5} fill="var(--muted)" stroke="var(--border)" strokeWidth="0.8" />
        {/* center bolt */}
        <circle cx={size / 2} cy={size / 2} r={hubR * 0.18} fill="var(--border)" />

        {/* spoke marks */}
        {Array.from({ length: 6 }).map((_, i) => {
          const a = (i / 6) * Math.PI * 2 - Math.PI / 6;
          const x1 = size / 2 + Math.cos(a) * hubR * 0.55;
          const y1 = size / 2 + Math.sin(a) * hubR * 0.55;
          const x2 = size / 2 + Math.cos(a) * hubR * 0.9;
          const y2 = size / 2 + Math.sin(a) * hubR * 0.9;
          return (
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2}
              stroke="var(--border)" strokeWidth="1.5" strokeLinecap="round" />
          );
        })}
      </svg>
      {unknown && (
        <span
          className="absolute inset-0 flex items-center justify-center font-semibold text-muted-foreground"
          style={{ fontSize: Math.max(12, size * 0.18) }}
        >
          ?
        </span>
      )}
      {lowStock && !unknown && (
        <span className="absolute -top-1 -right-1 rounded-sm bg-red-500/90 text-white text-[8px] font-bold uppercase tracking-wider px-1 py-0.5 animate-pulse">
          LOW
        </span>
      )}
    </div>
  );
}
