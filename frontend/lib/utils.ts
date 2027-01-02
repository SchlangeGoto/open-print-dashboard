export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatWeight(grams: number | null | undefined): string {
  if (grams == null) return "—";
  if (grams >= 1000) return `${(grams / 1000).toFixed(2)} kg`;
  return `${Math.round(grams)} g`;
}

export function formatDate(
  date: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...options,
  });
}

export function formatDateTime(date: string | null | undefined): string {
  if (!date) return "—";
  return new Date(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatCurrency(amount: number | null | undefined): string {
  if (amount == null) return "—";
  return `€${amount.toFixed(2)}`;
}

export function formatTraySlot(
  amsId: number | null | undefined,
  trayId: number | null | undefined,
): string | null {
  if (amsId == null || trayId == null) return null;
  if (amsId < 0) return "External";
  return `AMS ${amsId + 1} · Slot ${trayId + 1}`;
}

export function getStatusLabel(status: number | null | undefined): string {
  switch (status) {
    case 1: return "Unknown";
    case 2: return "Finished";
    case 3: return "Canceled";
    case 4: return "Running";
    default: return "Unknown";
  }
}

export function formatEstimatedEnd(minutes: number | null | undefined): string {
  if (!minutes) return "—";
  return new Date(Date.now() + minutes * 60 * 1000).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function isPrintingStatus(status: any): boolean {
  const state = status?.gcode_state ?? status?.print_status;
  return typeof state === "string" && state.toUpperCase() === "RUNNING";
}

export function getStatusVariant(
  status: number | null | undefined,
): "default" | "success" | "warning" | "destructive" | "info" {
  switch (status) {
    case 2: return "success";
    case 3: return "destructive";
    case 4: return "info";
    default: return "default";
  }
}



/**
 * Chart bars always use the filament color. Very dark colors are lightened
 * just enough to stay visible on the dark chart background.
 */
export function chartColor(color?: string | null): string {
  if (!color) return "var(--chart-1)";

  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return color;

  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const luminance = (0.2126 * r + 0.587 * g + 0.114 * b) / 255;

  if (luminance >= 0.2) return color;

  const mix = 0.4;
  const lighten = (channel: number) =>
    Math.round(channel + (255 - channel) * mix)
      .toString(16)
      .padStart(2, "0");

  return `#${lighten(r)}${lighten(g)}${lighten(b)}`;
}

function lookupPrintFilament(
  print:
    | { spool_id?: string | null; filament_id?: string | null }
    | null
    | undefined,
  getSpool: (id: string) => any | undefined,
  getFilament: (id: string) => any | undefined,
): any | null {
  if (!print) return null;
  // Prefer the denormalised field so a deleted spool does not lose the
  // attribution; fall back to the spool join for legacy rows.
  if (print.filament_id) {
    const direct = getFilament(print.filament_id);
    if (direct) return direct;
  }
  if (!print.spool_id) return null;
  const spool = getSpool(print.spool_id);
  if (!spool?.filament_id) return null;
  return getFilament(spool.filament_id) ?? null;
}

/**
 * Resolve the filament a print job was printed with using pre-indexed maps.
 */
export function resolvePrintFilament(
  print:
    | { spool_id?: string | null; filament_id?: string | null }
    | null
    | undefined,
  spoolsById: Map<string, any>,
  filamentsById: Map<string, any>,
): any | null {
  return lookupPrintFilament(
    print,
    (id) => spoolsById.get(id),
    (id) => filamentsById.get(id),
  );
}

/**
 * Resolve the filament a print job was printed with through its spool.
 */
export function getPrintFilament(
  print:
    | { spool_id?: string | null; filament_id?: string | null }
    | null
    | undefined,
  spools: any[],
  filaments: any[],
): any | null {
  return lookupPrintFilament(
    print,
    (id) => spools.find((item) => item.id === id),
    (id) => filaments.find((item) => item.id === id),
  );
}
