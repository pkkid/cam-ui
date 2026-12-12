/**
 * Output for `cam-ui`, ported from Mesh UI: JSON (exactly what
 * `engine.execute` returned) and tables for people at a terminal. Values use
 * the shared formatters in src/core/format.ts so a quantity reads the same as
 * in the app. See docs/architecture/cli-and-mcp.md.
 */

import { settingsSnapshot } from "../core/settings-groups";
import type { ExecuteError } from "../core/errors";
import { formatBytes, formatDuration, formatFps, formatKbps, formatRelative, MISSING } from "../core/format";

export type Style = { color: boolean };

const ansi = (code: string) => (s: string, style: Style) => (style.color ? `\u001b[${code}m${s}\u001b[0m` : s);
export const bold = ansi("1");
export const dim = ansi("2");
export const red = ansi("31");

export const MASK = "********";

/** Keys that hold a credential in a `sensitive: "secret"` command's result. */
const SECRET_KEY = /pass(word|phrase)?|secret|token|key$/i;

/** Masks credential fields, recursively. Only used for table output. */
export function maskSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSensitive);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) && v !== null && v !== undefined && typeof v !== "object" ? MASK : maskSensitive(v),
      ]),
    );
  }
  return value;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const isScalar = (v: unknown) => v === null || v === undefined || typeof v !== "object";

/** One value as a table cell. Small flat objects (up to eight fields: a camera's settings) show inline; other nested values are summarised; use json for detail. */
export function cell(key: string, value: unknown, now: number): string {
  if (value === null || value === undefined || value === "") return MISSING;
  // A picture's base64 (event.get with Allow camera images on): its size only; --format json has the bytes.
  if (key === "data" && typeof value === "string") return `${formatBytes(Math.floor((value.length * 3) / 4))} picture (in --format json)`;
  if (Array.isArray(value)) {
    // A short list of words (capabilities, groups) reads inline.
    if (value.length > 0 && value.length <= 4 && value.every((v) => typeof v === "string" && v.length <= 24)) return value.join(", ");
    return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 0 && entries.length <= 8 && entries.every(([, v]) => isScalar(v))) {
      return entries.map(([k, v]) => `${k} ${cell(k, v, now)}`).join(", ");
    }
    const n = entries.length;
    return `${n} ${n === 1 ? "field" : "fields"}`;
  }
  if (typeof value === "number") {
    if (/kbps$/i.test(key)) return formatKbps(value);
    if (/fps$/i.test(key)) return formatFps(value);
    if (/bytes$/i.test(key)) return formatBytes(value);
    if (/Sec$/.test(key)) return formatDuration(value);
    return String(value);
  }
  if (typeof value === "string" && ISO_TIME.test(value) && (/(At|Seen|Time)$/.test(key) || key === "at" || key === "since")) {
    return formatRelative(value, now);
  }
  return String(value);
}

/** Header text from a camelCase key: `firmwareVersion` to `FIRMWARE VERSION`. */
const header = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toUpperCase();

function columns(rows: Record<string, unknown>[], max = 6): string[] {
  const keys: string[] = [];
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (keys.length >= max) return keys;
      if (!keys.includes(k) && isScalar(v)) keys.push(k);
    }
  }
  return keys;
}

/** Left-aligned columns separated by two spaces; numbers right-aligned. */
export function renderGrid(head: string[], rows: string[][], style: Style, rightAlign: boolean[] = []): string {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (rightAlign[i] ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0)))
      .join("  ")
      .trimEnd();
  const out = head.length ? [bold(line(head), style)] : [];
  for (const r of rows) out.push(line(r));
  return `${out.join("\n")}\n`;
}

const isRow = (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isRows = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.length > 0 && v.every(isRow);

function grid(rows: Record<string, unknown>[], style: Style, now: number): string {
  const keys = columns(rows);
  const cells = rows.map((r) => keys.map((k) => cell(k, r[k], now)));
  const numeric = keys.map((k) => rows.every((r) => typeof r[k] === "number" || r[k] == null));
  return renderGrid(keys.map(header), cells, style, numeric);
}

function keyValues(entries: [string, unknown][], style: Style, now: number): string {
  if (entries.length === 0) return "No fields.\n";
  const width = Math.max(...entries.map(([k]) => k.length));
  return `${entries.map(([k, v]) => `${dim(k.padEnd(width), style)}  ${cell(k, v, now)}`).join("\n")}\n`;
}

/** A camera control's answer (`CameraChange`): its message is the whole story for people. */
const CHANGE_KEYS = ["camera", "message", "name", "setting", "value"];
const isCameraChange = (v: unknown): v is { message: string } =>
  isRow(v) && Object.keys(v as object).sort().join() === CHANGE_KEYS.join() && typeof (v as { message?: unknown }).message === "string";

/** `event.list` rows: the fields every `EventView` has. */
const EVENT_KEYS = ["at", "camera", "durationSec", "hasClip", "id", "name", "type"];
const isEventRows = (v: unknown[]): v is Record<string, unknown>[] => v.every((r) => isRow(r) && EVENT_KEYS.every((k) => k in (r as object)));

/** Events for people: when, which camera (its display name), type, length, clip, then the id to pass to event.get. */
function eventGrid(rows: Record<string, unknown>[], style: Style, now: number): string {
  const cells = rows.map((r) => [cell("at", r.at, now), String(r.name), String(r.type), cell("durationSec", r.durationSec, now), r.hasClip ? "yes" : "no", String(r.id)]);
  return renderGrid(["TIME", "CAMERA", "TYPE", "LENGTH", "CLIP", "ID"], cells, style, [false, false, false, true, false, false]);
}

/**
 * A command result as a table: arrays of objects as columns, objects as key
 * value rows, and a camera control's answer as its message. An object
 * holding arrays of objects (`{ cameras, summary }`) prints each array as its own grid, its other object fields as key value
 * blocks and its scalars first, each section under a heading.
 */
export function renderTable(result: unknown, style: Style, now: number): string {
  if (Array.isArray(result)) {
    if (result.length === 0) return "No results.\n";
    if (isEventRows(result)) return eventGrid(result, style, now);
    if (result.every(isRow)) return grid(result as Record<string, unknown>[], style, now);
    return `${result.map((v) => cell("", v, now)).join("\n")}\n`;
  }
  // A camera control prints its one line ("Night vision on for Driveway."); --format json has the fields.
  if (isCameraChange(result)) return `${result.message}\n`;
  if (result && typeof result === "object") {
    if ("fields" in result) {
      const parsed = settingsSnapshot.safeParse(result);
      if (parsed.success) {
        const { fields, ...metadata } = parsed.data;
        if (parsed.data.group === "zone" && "value" in parsed.data.fields.mask) {
          const { mask, enabled } = parsed.data.fields;
          return keyValues(Object.entries({
            ...metadata, enabled: "value" in enabled ? enabled.value : enabled.availability,
            selected: `${mask.value.split("1").length - 1} / ${mask.value.length}`,
          }), style, now);
        }
        return keyValues(Object.entries(metadata), style, now) + Object.entries(fields)
          .map(([key, field]) => {
            const rows = Object.entries(field).map(([name, value]): [string, unknown] =>
              [name, (metadata.group === "rules" || metadata.group === "lights") && Array.isArray(value) ? value.join(", ") || "none" : value]);
            return `\n${bold(header(key), style)}\n${keyValues(rows, style, now)}`;
          }).join("");
      }
    }
    const entries = Object.entries(result as Record<string, unknown>);
    if (!entries.some(([, v]) => isRows(v))) return keyValues(entries, style, now);
    const sections: string[] = [];
    const scalars = entries.filter(([, v]) => !isRows(v) && !isRow(v));
    if (scalars.length) sections.push(keyValues(scalars, style, now));
    for (const [k, v] of entries) {
      if (isRows(v)) sections.push(`${bold(`${header(k)} (${v.length})`, style)}\n${grid(v, style, now)}`);
      else if (isRow(v)) sections.push(`${bold(header(k), style)}\n${keyValues(Object.entries(v as object), style, now)}`);
    }
    return sections.join("\n");
  }
  if (result === undefined) return "Done.\n";
  return `${cell("", result, now)}\n`;
}

/** One line on stderr for table output: `error needs_confirm: ...`. */
export function errorLine(error: ExecuteError, style: Style): string {
  return `${red("error", style)} ${error.code}: ${error.message}\n`;
}

export const json = (value: unknown) => `${JSON.stringify(value)}\n`;
export const prettyJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
