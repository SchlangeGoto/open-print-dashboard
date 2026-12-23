"use client";

import { AlertCircle, Check } from "lucide-react";
import { cn } from "cn";

/**
 * Transient confirmation pill anchored inside a card without affecting
 * layout. The outer wrapper is absolutely positioned and centered with flex
 * so the animated pill's transform never has to fight a centering transform.
 */
export function ActionConfirmationBadge({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 z-20 flex justify-center px-3",
        className ?? "bottom-12",
      )}
    >
      <span
        data-slot="action-confirmation"
        role="status"
        aria-live="polite"
        className="opd-confirm-badge inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm dark:border-emerald-400/30 dark:bg-emerald-500 dark:text-emerald-950"
      >
        <Check aria-hidden="true" className="size-3" />
        {label}
      </span>
    </div>
  );
}

/**
 * Inline error banner that plays a one-shot shake/fade for each new error.
 * `errorKey` remounts the node so a repeated failure replays once, never loops.
 */
export function ErrorAlert({
  message,
  errorKey,
  className,
}: {
  message: string;
  errorKey?: number | string;
  className?: string;
}) {
  return (
    <div
      key={errorKey}
      role="alert"
      data-slot="error-alert"
      className={cn(
        "opd-error-once flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive",
        className,
      )}
    >
      <AlertCircle aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}
