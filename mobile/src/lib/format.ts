export function formatWeight(grams: number | null | undefined): string {
  if (grams == null || Number.isNaN(grams)) return "Not set";
  if (grams >= 1000) {
    const kg = grams / 1000;
    return `${kg % 1 === 0 ? kg.toFixed(0) : kg.toFixed(1)} kg`;
  }
  return `${Math.round(grams)} g`;
}

export function percent(
  remaining: number,
  total: number | null | undefined,
): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
}

export function formatPrice(value: number | null | undefined): string {
  if (value == null) return "Not set";
  const rounded = value % 1 === 0 ? value.toFixed(0) : value.toFixed(2);
  return `€${rounded}/kg`;
}

export function formatTraySlot(
  amsId: number | null | undefined,
  trayId: number | null | undefined,
): string | null {
  if (amsId == null || trayId == null) return null;
  if (amsId < 0) return "External";
  return `AMS ${amsId + 1} · Slot ${trayId + 1}`;
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

export function formatDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not set";
  return dateFormatter.format(date);
}

export function getInitials(name: string | null | undefined, email = ""): string {
  const source = (name || email).trim();
  if (!source) return "?";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const HEX3_RE = /^[0-9a-fA-F]{3}$/;
const HEX6_RE = /^[0-9a-fA-F]{6}$/;

export function normalizeHex(value: string): string | null {
  const trimmed = value.trim();
  const raw = trimmed.charCodeAt(0) === 35 ? trimmed.slice(1) : trimmed;
  if (raw.length === 3 && HEX3_RE.test(raw)) {
    const upper = raw.toUpperCase();
    const c0 = upper[0];
    const c1 = upper[1];
    const c2 = upper[2];
    return `#${c0}${c0}${c1}${c1}${c2}${c2}`;
  }
  if (raw.length === 6 && HEX6_RE.test(raw)) {
    return `#${raw.toUpperCase()}`;
  }
  return null;
}

export function isLightColor(hex: string): boolean {
  const normalized = normalizeHex(hex);
  if (!normalized) return false;
  const rgb = parseInt(normalized.slice(1), 16);
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
}

export function formatError(error: unknown): string {
  if (error instanceof Error) {
    if (
      error.message === "Network request failed" ||
      error.message === "Failed to fetch"
    ) {
      return "Can't reach the server. Check the URL and your connection.";
    }
    return error.message;
  }
  return "Something went wrong. Try again.";
}
