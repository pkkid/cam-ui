/**
 * The engine's settings.json: groups, wall order, hidden cameras, local
 * names, stream path overrides, the snapshot folder and the CLI and MCP
 * access levels. Never a secret: tokens, keys and camera keys live only in
 * the host's SecretStore. Ported from Mesh UI's `fileSettings`.
 *
 * The window, the CLI and the MCP server share the file, so `update` and
 * `reload` read it again first: one process never writes back another's
 * stale copy. `get` reads it again when the file changed on disk (its
 * modified time, size or inode), so the window sees what the CLI saved and
 * a long-running MCP server sees an access level changed in the window.
 * Writes are atomic (a temp file renamed over the old one, mode
 * 600) and one at a time.
 */

import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { levelOf } from "./access";
import { DEFAULT_SETTINGS } from "./engine";
import type { AppSettings, CameraPrefs } from "./model";
import type { SettingsStore } from "./spec";

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** One camera's prefs from the file, keeping only known fields of the right type. */
function cleanPrefs(raw: unknown): CameraPrefs | null {
  if (!isRecord(raw)) return null;
  const out: CameraPrefs = {};
  if (typeof raw.hidden === "boolean") out.hidden = raw.hidden;
  if (typeof raw.group === "string" || raw.group === null) out.group = raw.group;
  if ((typeof raw.order === "number" && Number.isFinite(raw.order)) || raw.order === null) out.order = raw.order;
  if (typeof raw.name === "string" || raw.name === null) out.name = raw.name;
  if (typeof raw.path === "string" || raw.path === null) out.path = raw.path;
  if (raw.quality === "hd" || raw.quality === "sd") out.quality = raw.quality;
  return out;
}

/**
 * Settings from parsed JSON over the defaults. Unknown keys and values of the
 * wrong type are dropped, so a hand-edited file can never smuggle a field
 * (or a secret) through, and a bad value falls back to its default.
 */
export function cleanSettings(raw: unknown, base: AppSettings = DEFAULT_SETTINGS): AppSettings {
  const out: AppSettings = { ...base, cameras: { ...base.cameras }, groups: [...base.groups] };
  if (!isRecord(raw)) return out;
  if (Array.isArray(raw.groups)) out.groups = [...new Set(raw.groups.filter((g): g is string => typeof g === "string" && g.trim() !== ""))];
  if (isRecord(raw.cameras)) {
    out.cameras = {};
    for (const [id, prefs] of Object.entries(raw.cameras)) {
      const clean = cleanPrefs(prefs);
      if (clean) out.cameras[id] = clean;
    }
  }
  if (typeof raw.autoUpdate === "boolean") out.autoUpdate = raw.autoUpdate;
  if (raw.updateChannel === "latest" || raw.updateChannel === "beta") out.updateChannel = raw.updateChannel;
  if (typeof raw.snapshotDir === "string" || raw.snapshotDir === null) out.snapshotDir = raw.snapshotDir;
  out.cliAccess = levelOf(raw.cliAccess, base.cliAccess);
  out.mcpAccess = levelOf(raw.mcpAccess, base.mcpAccess);
  if (typeof raw.revealSecrets === "boolean") out.revealSecrets = raw.revealSecrets;
  if (typeof raw.allowImages === "boolean") out.allowImages = raw.allowImages;
  return out;
}

/** A file's modified time, size and inode, or "missing". A rename over the file (every save) changes it. */
async function stampOf(path: string): Promise<string> {
  try {
    const s = await stat(path, { bigint: true });
    return `${s.mtimeNs}:${s.size}:${s.ino}`;
  } catch {
    return "missing";
  }
}

/**
 * Writes a file atomically: a temp file next to it, then a rename over it. Mode 600.
 * Answers the written file's stamp, taken from the temp file before the rename (a rename
 * keeps it), so a save by another process right after ours still reads as a change.
 */
async function writeAtomic(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  const stamp = await stampOf(tmp);
  await rename(tmp, path);
  return stamp;
}

/**
 * settings.json at `path`. `initial` fills fields the file does not have.
 * A missing or unreadable file reads as the defaults (or what this process
 * last had); a failed write keeps the new settings in memory.
 */
export function fileSettings(path: string, initial: Partial<AppSettings> = {}): SettingsStore {
  const base = cleanSettings(initial, DEFAULT_SETTINGS);
  let current: Promise<AppSettings> | null = null;
  /** The settings this process last read or wrote, for when the file is missing. */
  let last: AppSettings | null = null;
  let writing: Promise<unknown> = Promise.resolve();
  /** The file's stamp when `current` was read or written: a different stamp means another process saved it. */
  let seen: string | null = null;


  /** The file, or null when it is missing or not JSON. */
  const readDisk = async (): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as unknown;
    } catch {
      return null;
    }
  };

  const load = async (): Promise<AppSettings> => {
    // Stamped before the read: a save landing between the two shows as a change next time.
    seen = await stampOf(path);
    const disk = await readDisk();
    last = isRecord(disk) ? cleanSettings(disk, base) : (last ?? base);
    return last;
  };

  return {
    get: async () => {
      if (current && (await stampOf(path)) === seen) return current;
      current = load();
      return current;
    },
    reload: () => {
      const next = load();
      current = next;
      return next;
    },
    update: (patch) => {
      // One update at a time, each on a fresh read, so none is lost.
      const run = writing.then(async () => {
        const next = cleanSettings({ ...(await load()), ...patch }, base);
        last = next;
        current = Promise.resolve(next);
        const wrote = await writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => null);
        // Our own save is not a change to read back; a failed one leaves the file (and its stamp) as it was.
        if (wrote !== null) seen = wrote;
        return next;
      });
      writing = run.catch(() => undefined);
      return run;
    },
  };
}

/**
 * Moves saved camera prefs (quality, path, name, group, order, hidden) from
 * old ids to new ones, for a brand whose camera ids changed. Brand-neutral:
 * the brand says which id became which. Prefs already saved under a new id
 * win over the old ones field by field; the old entry is dropped, so a move
 * happens once. Writes only when something moved. Answers how many moved.
 */
export async function moveCameraPrefs(store: SettingsStore, moves: Readonly<Record<string, string>>): Promise<number> {
  const pending = Object.entries(moves).filter(([from, to]) => from !== to);
  if (pending.length === 0) return 0;
  // A fresh read: the CLI or another window may have saved prefs since this process last looked.
  const next = { ...(await (store.reload?.() ?? store.get())).cameras };
  let moved = 0;
  for (const [from, to] of pending) {
    const old = next[from];
    if (!old) continue;
    next[to] = { ...old, ...next[to] };
    delete next[from];
    moved++;
  }
  if (moved > 0) await store.update({ cameras: next });
  return moved;
}
