/**
 * The audit log: one JSON line per CLI or MCP command (time, surface, id,
 * effect, ok or error code, params with secrets removed by field name and
 * by value shape), appended to `audit.jsonl` in the config dir and capped at
 * AUDIT_MAX_LINES. Results are never logged, so no token, key or picture can
 * reach it. Ported from Mesh UI; see docs/architecture/security.md#audit-log.
 *
 * The engine writes it through its `onExecuted` hook: hosts pass
 * `auditHook(fileAudit(join(configDir, "audit.jsonl")))` for live CLI and
 * MCP engines. The window, demo runs and hosts without a config dir are not
 * audited.
 */

import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { EngineOptions, ExecutedRecord } from "./engine";
import type { ErrorCode } from "./errors";
import type { Effect } from "./model";
import type { Surface } from "./spec";

/** The file keeps the newest this many lines. */
export const AUDIT_MAX_LINES = 1_000;

/** One line of audit.jsonl. */
export type AuditEntry = {
  /** ISO time the command finished. */
  time: string;
  surface: Surface;
  id: string;
  /** null for an unknown command. */
  effect: Effect | null;
  ok: boolean;
  /** The error code when not ok. */
  code?: ErrorCode;
  /** The params as given, secrets removed. */
  params: unknown;
};

/** One audited call as Settings lists it: never params or results. */
export type AuditListEntry = {
  at: string;
  surface: "cli" | "mcp";
  id: string;
  /** null for an unknown command id. */
  effect: Effect | null;
  ok: boolean;
  code: string | null;
};

/** `app.audit.list`: the audit log summarised for Settings, Command line and agents. */
export type AuditList = {
  /** Newest first, at most `limit`. */
  entries: AuditListEntry[];
  /** The last 7 local days, oldest first, `date` as YYYY-MM-DD. */
  week: { date: string; count: number }[];
  /** Commands this week (the sum of `week`). */
  weekTotal: number;
  /** Commands this week refused with `needs_confirm`. */
  needsConfirm: number;
  /** Newest MCP command, or null when MCP was never used. */
  mcpLastAt: string | null;
};

export interface AuditLog {
  append(entry: AuditEntry): Promise<void>;
}

/**
 * Keys whose values are secrets: passwords, codes, tokens, API keys and the
 * camera connection keys (`enr`, `p2pId`) and detection masks. Matched case-insensitively.
 */
const SECRET_KEY = /^mask$|password|passphrase|passcode|secret|token|cookie|credential|^code$|^otp$|^(api_?)?key$|^key_?id$|^enr$|^p2p_?id$/i;
// Rejected calls are audited too. Drop entire private collections before
// walking their contents, including names or vendor fields we don't know.
const PRIVATE_SETTING_KEY = /^(?:access_?history|face_?identities|property_?list)$/i;
const REMOVED = "[removed]";
const MAX_DEPTH = 6;

/**
 * Values that are secrets whatever field holds them, found anywhere in a
 * string: stream sources (`wyze://`, `kvs:`, RTSP and the like carry camera
 * keys or signed signaling), websocket URLs (KVS signaling is a signed
 * `wss://`), TURN servers (their credentials travel with them), AWS
 * signatures, access key ids and session tokens, a URL with a user and
 * password, a JWT and a bearer token.
 */
const SECRET_VALUE = [
  /\b(?:wyze|kvs|tutk|rtsps?|rtmps?|webrtc|wss?|turns?):\S/i,
  /X-Amz-(?:Signature|Credential|Security-Token)/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\./,
  /\bBearer\s+[\w.~+/-]{8,}/i,
];

const TURN_URL = /^\s*turns?:\S/i;

/** A URL's query parameter named like a secret (`?token=`, `&enr=`, `&signature=`). */
const SECRET_QUERY = /[?&]([^=&#\s]+)=/g;
const SECRET_QUERY_NAME = /signature|^sig$|^enr$|^uid$|^p2p_?id$|password|secret|token|credential|^(api_?)?key$|^key_?id$/i;

/** Whether a string holds a secret by its shape, whatever field it is in. */
export function secretShaped(text: string): boolean {
  if (SECRET_VALUE.some((re) => re.test(text))) return true;
  for (const [, name] of text.matchAll(SECRET_QUERY)) {
    let key = name ?? "";
    try {
      key = decodeURIComponent(key);
    } catch {}
    if (SECRET_QUERY_NAME.test(key)) return true;
  }
  return false;
}

/**
 * A copy of `value` with secrets replaced by "[removed]": fields named like
 * a secret, any string (value or array item) shaped like one, and the
 * username beside a TURN URL (an ICE server's credential).
 */
export function redactParams(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return secretShaped(value) ? REMOVED : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return REMOVED;
  if (Array.isArray(value)) return value.map((v) => redactParams(v, depth + 1));
  const entries = Object.entries(value as Record<string, unknown>);
  // An ICE server: its username is half of the TURN credential.
  const turn = entries.some(([, v]) => (Array.isArray(v) ? v : [v]).some((u) => typeof u === "string" && TURN_URL.test(u)));
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    const secret = SECRET_KEY.test(k) || PRIVATE_SETTING_KEY.test(k) || (turn && /^user(_?name)?$/i.test(k));
    out[k] = secret && v !== null && v !== undefined ? REMOVED : redactParams(v, depth + 1);
  }
  return out;
}

/** The audit line for one finished `execute`. Never the result. */
export function auditEntry(e: ExecutedRecord): AuditEntry {
  return {
    time: new Date(e.time).toISOString(),
    surface: e.surface,
    id: e.id,
    effect: e.effect,
    ok: e.outcome.ok,
    ...(e.outcome.ok ? {} : { code: e.outcome.error.code }),
    params: redactParams(e.params ?? {}),
  };
}

/** The engine's `onExecuted` hook for a log. Only CLI and MCP calls are written; a failed write never fails the command. */
export function auditHook(log: AuditLog): NonNullable<EngineOptions["onExecuted"]> {
  return async (record) => {
    if (record.surface === "ui") return;
    await log.append(auditEntry(record)).catch(() => undefined);
  };
}

/** Appends to a JSONL file (mode 600), keeping only the newest `maxLines` lines. */
export function fileAudit(path: string, maxLines = AUDIT_MAX_LINES): AuditLog {
  let lines: number | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const countLines = async () => {
    try {
      return (await readFile(path, "utf8")).split("\n").filter(Boolean).length;
    } catch {
      return 0;
    }
  };

  const write = async (entry: AuditEntry) => {
    await mkdir(dirname(path), { recursive: true });
    lines ??= await countLines();
    await appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    lines++;
    if (lines > maxLines) {
      const kept = (await readFile(path, "utf8")).split("\n").filter(Boolean).slice(-maxLines);
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, `${kept.join("\n")}\n`, { mode: 0o600 });
      await rename(tmp, path);
      lines = kept.length;
    }
  };

  return {
    append(entry) {
      const next = queue.then(() => write(entry));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

/** Keeps entries in memory (tests). */
export function memoryAudit(): AuditLog & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = [];
  return {
    entries,
    append: async (entry) => {
      entries.push(entry);
    },
  };
}

/** A local day as YYYY-MM-DD. */
const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The 7 local days ending today, oldest first, as YYYY-MM-DD. */
export function weekDays(nowMs: number): string[] {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(nowMs);
    d.setDate(d.getDate() - i);
    days.push(localDay(d.getTime()));
  }
  return days;
}

const EFFECTS: readonly Effect[] = ["query", "write", "disruptive", "destructive"];

/** One audit line as Settings lists it, or null when it is malformed. Params are never read. */
function parseLine(line: string): (AuditListEntry & { ms: number }) | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  const ms = typeof e.time === "string" ? Date.parse(e.time) : Number.NaN;
  if (!Number.isFinite(ms) || (e.surface !== "cli" && e.surface !== "mcp") || typeof e.id !== "string" || !e.id || typeof e.ok !== "boolean") return null;
  const effect = typeof e.effect === "string" && (EFFECTS as readonly unknown[]).includes(e.effect) ? (e.effect as Effect) : null;
  return { at: new Date(ms).toISOString(), ms, surface: e.surface, id: e.id, effect, ok: e.ok, code: typeof e.code === "string" ? e.code : null };
}

/**
 * Reads `audit.jsonl` into the Settings summary (`app.audit.list`):
 * this week's commands newest first (at most `limit`), the count per local
 * day, how many were refused with `needs_confirm`, and the newest MCP
 * command at any age. Reads only the newest AUDIT_MAX_LINES lines, skips
 * malformed ones and never reads params or results. `path` is null when the
 * host has no config dir; a missing file is an empty log.
 */
export async function readAudit(path: string | null, opts: { now: number; limit: number }): Promise<AuditList> {
  const days = weekDays(opts.now);
  const counts = new Map(days.map((d) => [d, 0]));
  let text = "";
  if (path) {
    try {
      text = await readFile(path, "utf8");
    } catch {
      text = "";
    }
  }
  const lines = text
    .split("\n")
    .filter((l) => l.trim())
    .slice(-AUDIT_MAX_LINES);
  const week: (AuditListEntry & { ms: number })[] = [];
  let mcpLast: number | null = null;
  for (const line of lines) {
    const e = parseLine(line);
    if (!e) continue;
    if (e.surface === "mcp" && (mcpLast === null || e.ms > mcpLast)) mcpLast = e.ms;
    const day = localDay(e.ms);
    const n = counts.get(day);
    if (n === undefined) continue;
    counts.set(day, n + 1);
    week.push(e);
  }
  week.sort((a, b) => b.ms - a.ms);
  return {
    entries: week.slice(0, opts.limit).map(({ ms: _ms, ...e }) => e),
    week: days.map((date) => ({ date, count: counts.get(date) ?? 0 })),
    weekTotal: week.length,
    needsConfirm: week.filter((e) => e.code === "needs_confirm").length,
    mcpLastAt: mcpLast === null ? null : new Date(mcpLast).toISOString(),
  };
}
