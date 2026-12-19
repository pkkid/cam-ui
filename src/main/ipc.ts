/**
 * Both halves of the `window.cam` IPC protocol, ported from Mesh UI:
 *
 * - `registerIpc` (main): `cam:execute` and `cam:commands` call the engine,
 *   engine host events go out on `cam:event`, and `cam:titlebar` sets the
 *   native window controls' colours. Requests from anything but the app's
 *   own pages are refused.
 * - `createCamBridge` (preload): the `window.cam` object.
 *
 * Theme data and text exports have dedicated channels. Camera data crosses this
 * boundary through the engine. The engine never returns a token, key or `StreamSource`; as a
 * second line, main checks every result and event before it leaves and
 * withholds any that holds a secret field (`secretField`), so a bug in a
 * command can never hand one to the renderer
 * (docs/architecture/security.md#process-boundaries).
 *
 * Also here, because they are the window's boundary too: `caughtKey` (the
 * reload keys main stops) and `allowPermission` (the session's permission
 * policy). No Electron values are imported, so tests can drive both halves.
 */

import type { ThemeDownloadResult, ThemeSearchResult } from "../shared/vscode-theme";
import type { SaveFileResult } from "../shared/types";
import type { Engine, ExecuteOptions } from "../core/engine";
import type { ExecuteResult } from "../core/errors";
import { type HostEvent, STREAM_SOURCE_FIELDS } from "../core/model";
import { type CamApi, IPC, type TitlebarColors } from "../shared/types";

// ---------------------------------------------------------------------------
// Secret check

/**
 * Field names that only ever hold a secret: tokens, API keys, the password,
 * camera connection keys. Compared lower case with `_` and `-` removed, so
 * `access_token`, `accessToken` and `Access-Token` all match. Exact names
 * only: `keyIdLast4` (what `auth.status` shows) is not `keyId`.
 */
const SECRET_KEYS = new Set([
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
  "keyid",
  "password",
  "secret",
  "enr",
  "p2pid",
  "authorization",
  "cookie",
]);

const normKey = (k: string) => k.toLowerCase().replace(/[_-]/g, "");

/**
 * The path of the first field in `value` that holds a secret, or null. A
 * `StreamSource` is any object with a `camera` and one of its source fields
 * (`STREAM_SOURCE_FIELDS`); other objects may have a `url`.
 */
export function secretField(value: unknown, at = "", seen = new Set<object>()): string | null {
  if (!value || typeof value !== "object") return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = secretField(value[i], `${at}[${i}]`, seen);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.includes("camera")) {
    const source = STREAM_SOURCE_FIELDS.find((f) => keys.includes(f));
    if (source) return `${at}.${source}`;
  }
  for (const k of keys) {
    if (SECRET_KEYS.has(normKey(k))) return `${at}.${k}`;
    const hit = secretField(obj[k], `${at}.${k}`, seen);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main side

export type SenderEvent = {
  senderFrame?: { url: string; detached?: boolean; isDestroyed?(): boolean } | null;
  sender?: { isDestroyed(): boolean };
};

/** The parts of Electron's `ipcMain` used here. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: SenderEvent, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: SenderEvent, ...args: unknown[]) => void): void;
  removeHandler(channel: string): void;
  removeAllListeners(channel: string): void;
}

export type IpcOptions = {
  themes?: Pick<ReturnType<typeof import("./open-vsx").createOpenVsx>, "search" | "download">;
  saveFile?: {
    choosePath(name: string): Promise<string | null>;
    write(path: string, text: string): Promise<void>;
  };
  engine: Engine;
  microphone?: ReturnType<typeof microphoneGate>;
  /** True for URLs of the app's own pages. */
  isAppUrl(url: string): boolean;
  /** Sends a host event to every open window. */
  broadcast(channel: string, event: HostEvent): void;
  setTitlebarColors(colors: TitlebarColors): void;
  /** Told when main withholds a result or event that held a secret (the field path only, never the value). */
  onWithheld?(what: string, field: string): void;
};

const refused = (): ExecuteResult<never> => ({
  ok: false,
  error: { code: "network_error", message: "Request refused: not from the app window." },
});

const withheld = (): ExecuteResult<never> => ({
  ok: false,
  error: { code: "brand_error", message: "The app withheld this answer because it held a secret." },
});

const isColor = (v: unknown): v is string => typeof v === "string" && v.length <= 64;

/** Wires the channels. Returns a function that removes them again. */
export function registerIpc(ipcMain: IpcMainLike, opts: IpcOptions): () => void {
  const trusted = (e: SenderEvent) => {
    try {
      const url = e.senderFrame?.url;
      return typeof url === "string" && opts.isAppUrl(url);
    } catch {
      return false;
    }
  };

  ipcMain.handle(IPC.execute, async (e, id, params, options) => {
    if (!trusted(e)) return refused();
    // Only the known option crosses: `fresh`, and only as a real boolean.
    const fresh = !!options && typeof options === "object" && (options as { fresh?: unknown }).fresh === true;
    const name = typeof id === "string" ? id : String(id);
    // Invalidate immediately, even if a start is still waiting for the speaker.
    const grant = name === "stream.talk.start" ? opts.microphone?.begin() : undefined;
    if (name === "stream.talk.stop") opts.microphone?.cancel();
    let res: ExecuteResult;
    try {
      const frame = name === "camera.sd.format" ? e.senderFrame : undefined;
      const sender = e.sender;
      const route = frame?.url;
      const guard = name === "camera.sd.format" ? (camera?: string) => {
        try {
          if (!frame || !route || e.senderFrame !== frame || frame.detached || frame.isDestroyed?.() ||
              !sender || e.sender !== sender || sender.isDestroyed() || frame.url !== route || !trusted(e)) return false;
          const match = /^#\/camera\/([^/?]+)(?:\?.*)?$/.exec(new URL(route).hash);
          return !!match?.[1] && decodeURIComponent(match[1]) === camera;
        } catch {
          return false;
        }
      } : undefined;
      res = await opts.engine.execute(name, params, fresh ? { fresh } : undefined, guard);
    } catch {
      // execute never throws; this guards the IPC boundary anyway.
      return { ok: false, error: { code: "network_error", message: "The app could not run that command." } };
    }
    const leak = secretField(res);
    if (leak) {
      opts.onWithheld?.(name, leak);
      return withheld();
    }
    if (res.ok) grant?.();
    return res;
  });

  ipcMain.handle(IPC.commands, (e) => (trusted(e) ? opts.engine.commands() : []));

  const saver = opts.saveFile;
  ipcMain.handle(IPC.saveFile, async (e, name, text): Promise<SaveFileResult> => {
    if (!trusted(e) || !saver || typeof name !== "string" || !/^[a-z0-9-]{1,64}\.json$/.test(name)
        || typeof text !== "string" || text.length > 512 * 1024) {
      return { status: "failed", message: "Expected a theme JSON file up to 512 KB." };
    }
    try {
      const chosen = await saver.choosePath(name);
      if (!chosen) return { status: "canceled" };
      await saver.write(chosen, text);
      return { status: "saved", name: chosen.split(/[\\/]/).pop() ?? name };
    } catch {
      return { status: "failed", message: "The file could not be saved." };
    }
  });

  const themes = opts.themes;
  const unavailable = { ok: false, message: "Theme search is not available here." } as const;
  ipcMain.handle(IPC.themeSearch, async (e, query, sort): Promise<ThemeSearchResult> => {
    if (!trusted(e)) return { ok: false, message: "Request refused: not from the app window." };
    return themes ? themes.search(query, sort) : unavailable;
  });
  ipcMain.handle(IPC.themeDownload, async (e, id): Promise<ThemeDownloadResult> => {
    if (!trusted(e)) return { ok: false, message: "Request refused: not from the app window." };
    return themes ? themes.download(id) : unavailable;
  });

  ipcMain.on(IPC.titlebar, (e, colors) => {
    if (!trusted(e) || !colors || typeof colors !== "object") return;
    const { color, symbolColor } = colors as Partial<TitlebarColors>;
    if (isColor(color) && isColor(symbolColor)) opts.setTitlebarColors({ color, symbolColor });
  });

  const unsubscribe = opts.engine.onEvent((event) => {
    const leak = secretField(event);
    if (leak) {
      opts.onWithheld?.(`event ${event.type}`, leak);
      return;
    }
    opts.broadcast(IPC.event, event);
  });

  return () => {
    unsubscribe();
    ipcMain.removeHandler(IPC.themeSearch);
    ipcMain.removeHandler(IPC.themeDownload);
    ipcMain.removeHandler(IPC.saveFile);
    ipcMain.removeHandler(IPC.execute);
    ipcMain.removeHandler(IPC.commands);
    ipcMain.removeAllListeners(IPC.titlebar);
  };
}

/** The parts of Electron's `Input` (before-input-event) the reload keys check reads. */
export type KeyInput = { type: string; key: string; control: boolean; meta: boolean; alt: boolean; shift: boolean };

/**
 * The key combination when a key press is one main must catch: `Cmd+R` on
 * macOS, `Ctrl+R` elsewhere, or a bare `F5`. The default menu's Reload would
 * reload the window on the first, so main stops all of them before the page
 * and the menu see them and hands the combination to the renderer
 * (`window.cam.onCaughtKey`), whose shortcut registry runs whatever is bound
 * to it (Refresh by default is `F5`). The text is the shortcut format of
 * src/shared/shortcuts.ts (`ctrl+KeyR`). `Ctrl+Shift+R` (force reload) is
 * left alone. Null for every other key.
 */
export function caughtKey(input: KeyInput, platform: string): string | null {
  if (input.type !== "keyDown" || input.alt || input.shift) return null;
  if (input.key === "F5") return !input.control && !input.meta ? "F5" : null;
  const mac = platform === "darwin";
  const mod = mac ? input.meta && !input.control : input.control && !input.meta;
  if (!mod || input.key.toLowerCase() !== "r") return null;
  return mac ? "meta+KeyR" : "ctrl+KeyR";
}

// ---------------------------------------------------------------------------
// Permissions

/** At most one audio request, only after a successful Talk start on this hold. */
export function microphoneGate(now = Date.now) {
  let generation = 0;
  let expires = 0;
  const cancel = () => { generation++; expires = 0; };
  return {
    cancel,
    begin() {
      cancel();
      const hold = generation;
      return () => { if (hold === generation) expires = now() + 5000; };
    },
    allowed: () => now() < expires,
  };
}

/** What a permission request carries that the policy reads (Electron's `details`). */
export type PermissionRequest = {
  permission: string;
  /** The page asking. */
  requestingUrl: string;
  /** For `media`: what it wants ("audio", "video"). */
  mediaTypes?: readonly string[];
};

/**
 * The session's permission policy (docs/architecture/security.md#window-lockdown):
 * every permission is denied, except the microphone for the app's own page
 * while Talk is held on a camera.
 */
export function allowPermission(req: PermissionRequest, ctx: { isAppUrl(url: string): boolean; talking(): boolean }): boolean {
  if (req.permission !== "media") return false;
  const types = req.mediaTypes ?? [];
  if (types.length === 0 || types.some((t) => t !== "audio")) return false;
  return ctx.isAppUrl(req.requestingUrl) && ctx.talking();
}

// ---------------------------------------------------------------------------
// Preload side

/** The parts of Electron's `ipcRenderer` used here. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

export function createCamBridge(ipc: IpcRendererLike, platform: string): CamApi {
  const execute = async <R>(id: string, params?: unknown, options?: ExecuteOptions): Promise<ExecuteResult<R>> => {
    try {
      const args: unknown[] = options?.fresh === true ? [id, params, { fresh: true }] : [id, params];
      return (await ipc.invoke(IPC.execute, ...args)) as ExecuteResult<R>;
    } catch {
      return { ok: false, error: { code: "network_error", message: "Lost contact with the app." } };
    }
  };

  return {
    platform,
    execute,
    commands: async () => {
      try {
        return (await ipc.invoke(IPC.commands)) as Awaited<ReturnType<CamApi["commands"]>>;
      } catch {
        return [];
      }
    },
    on(listener) {
      const wrapped = (_e: unknown, event: unknown) => listener(event as HostEvent);
      ipc.on(IPC.event, wrapped);
      return () => void ipc.removeListener(IPC.event, wrapped);
    },
    setTitlebarColors: (colors) => ipc.send(IPC.titlebar, { color: colors.color, symbolColor: colors.symbolColor }),
    saveFile: async (name, text) => {
      // Refuse non-text here too, so nothing else is ever sent.
      if (typeof name !== "string" || typeof text !== "string") return { status: "failed", message: "Only text can be saved." };
      try {
        return (await ipc.invoke(IPC.saveFile, name, text)) as SaveFileResult;
      } catch {
        return { status: "failed", message: "Lost contact with the app." };
      }
    },
    searchThemes: async (query, sort) => {
      if (typeof query !== "string" || typeof sort !== "string") return { ok: false, message: "Bad search." };
      try {
        return (await ipc.invoke(IPC.themeSearch, query, sort)) as ThemeSearchResult;
      } catch {
        return { ok: false, message: "Lost contact with the app." };
      }
    },
    downloadThemes: async (extensionId) => {
      if (typeof extensionId !== "string") return { ok: false, message: "That is not an extension id." };
      try {
        return (await ipc.invoke(IPC.themeDownload, extensionId)) as ThemeDownloadResult;
      } catch {
        return { ok: false, message: "Lost contact with the app." };
      }
    },
    onCaughtKey(listener) {
      const wrapped = (_e: unknown, combo: unknown) => {
        if (typeof combo === "string") listener(combo);
      };
      ipc.on(IPC.caughtKey, wrapped);
      return () => void ipc.removeListener(IPC.caughtKey, wrapped);
    },
  };
}
