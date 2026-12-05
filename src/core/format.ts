/**
 * Shared formatters, so the same quantity looks the same on every surface
 * (the window, CLI tables, MCP text). Pure functions with no Node or DOM
 * imports: the renderer may import this file. A missing value is always
 * "-", never "0" or blank. Ported from Mesh UI's format.ts, with the stream
 * figures cameras need (kbps, fps, resolution).
 */

export const MISSING = "-";

type Num = number | null | undefined;

const isNum = (n: Num): n is number => typeof n === "number" && Number.isFinite(n);

/** Rounds to 1 decimal below `decimalsBelow`, else to a whole number. */
function round(n: number, decimalsBelow: number): string {
  const digits = Math.abs(n) < decimalsBelow && n !== 0 ? 1 : 0;
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export type Parts = { value: string; unit: string };

/**
 * A stream bitrate in kbps split into value and unit: "640 kbps", and from
 * 1000 kbps up "1.4 Mbps" (one decimal below 10, whole above).
 */
export function kbpsParts(kbps: Num): Parts {
  if (!isNum(kbps)) return { value: MISSING, unit: "" };
  if (Math.abs(kbps) >= 999.5) return { value: round(kbps / 1000, 10), unit: "Mbps" };
  return { value: String(Math.round(kbps)), unit: "kbps" };
}

/** "640 kbps", "1.4 Mbps", "12 Mbps", "0 kbps", "-". */
export function formatKbps(kbps: Num): string {
  const p = kbpsParts(kbps);
  return p.unit ? `${p.value} ${p.unit}` : p.value;
}

/** Frames per second, whole: "20 fps", "-". */
export function formatFps(fps: Num): string {
  return isNum(fps) ? `${Math.round(fps)} fps` : MISSING;
}

/** The full frame size: "1920 x 1080", "-". */
export function formatResolution(width: Num, height: Num): string {
  return isNum(width) && isNum(height) ? `${Math.round(width)} x ${Math.round(height)}` : MISSING;
}

/** The short frame size people know, from the height: "1080p", "360p", "-". */
export function formatLines(height: Num): string {
  return isNum(height) ? `${Math.round(height)}p` : MISSING;
}

/** The subtitle's video figures: "1080p, 20 fps", "1080p", "-". */
export function formatVideo(height: Num, fps: Num): string {
  if (!isNum(height)) return MISSING;
  return isNum(fps) ? `${formatLines(height)}, ${formatFps(fps)}` : formatLines(height);
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** A size in bytes (decimal units) split into value and unit. */
export function bytesParts(bytes: Num): Parts {
  if (!isNum(bytes)) return { value: MISSING, unit: "" };
  let n = bytes;
  let i = 0;
  while (Math.abs(n) >= 1000 && i < BYTE_UNITS.length - 1) {
    n /= 1000;
    i++;
  }
  return { value: i === 0 ? String(Math.round(n)) : round(n, 100), unit: BYTE_UNITS[i] ?? "B" };
}

/** "412 GB", "41.2 GB", "4.1 MB", "0 B", "-". */
export function formatBytes(bytes: Num): string {
  const p = bytesParts(bytes);
  return p.unit ? `${p.value} ${p.unit}` : p.value;
}

/** Percent 0 to 100: "42%", "<1%" for small non-zero values, "-". */
export function formatPercent(pct: Num, digits = 0): string {
  if (!isNum(pct)) return MISSING;
  if (pct > 0 && pct < 1 && digits === 0) return "<1%";
  return `${pct.toFixed(digits)}%`;
}

/** A plain count with separators: "1,284", "-". */
export function formatCount(n: Num): string {
  return isNum(n) ? Math.round(n).toLocaleString("en-US") : MISSING;
}

/** Wi-Fi signal: "-58 dBm", "-". */
export function formatDbm(dbm: Num): string {
  return isNum(dbm) ? `${Math.round(dbm)} dBm` : MISSING;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A duration in seconds, units right after the number: "45s", "12m", "3h 20m", "5d 3h", "-". */
export function formatDuration(seconds: Num): string {
  if (!isNum(seconds) || seconds < 0) return MISSING;
  const s = Math.floor(seconds);
  if (s < MINUTE) return `${s}s`;
  if (s < HOUR) return `${Math.floor(s / MINUTE)}m`;
  if (s < DAY) {
    const h = Math.floor(s / HOUR);
    const m = Math.floor((s % HOUR) / MINUTE);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(s / DAY);
  const h = Math.floor((s % DAY) / HOUR);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/**
 * Time relative to `now` (epoch ms): "just now", "5m ago", "3h ago",
 * "2d ago", "in 5m", and a short date ("Nov 3") beyond a week.
 */
export function formatRelative(iso: string | null | undefined, now: number, timeZone = "UTC"): string {
  if (!iso) return MISSING;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return MISSING;
  const diff = Math.round((now - at) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return "just now";
  if (abs >= 7 * DAY) {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(at);
  }
  const text = abs < HOUR ? `${Math.max(1, Math.round(abs / MINUTE))}m` : abs < DAY ? `${Math.round(abs / HOUR)}h` : `${Math.round(abs / DAY)}d`;
  return diff >= 0 ? `${text} ago` : `in ${text}`;
}

/** Names for a confirm message: "Nursery", "Nursery and Garage", "Nursery, Garage and 3 more". */
export function nameList(names: ReadonlyArray<string>): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}
