/**
 * Live frames for `camera.snapshot` (src/core/commands/snapshot.ts), with no
 * new binary (open question 3, answered 2026-12-05):
 *
 * - `windowLive`: in the window's process, grabs the camera's frame from the
 *   window's own playing `<video>` at its full size (the wall tile's
 *   `data-camera-video`), as a JPEG. Main runs a fixed script in the page;
 *   the page needs no extra bridge call and nothing is grabbed until asked.
 * - `startFrameServer`: also in the window's process, lets a CLI or MCP run
 *   ask for that frame. HTTP on 127.0.0.1 only, a random port and a random
 *   bearer token, both in `window-frames.json` (mode 600) in the config dir
 *   while the window runs. It answers only while Allow camera images is on.
 * - `frameClient`: in a CLI or MCP process, asks the open window over that
 *   connection; no window, a window in the other mode, or a camera it is not
 *   playing answers null and the command falls back to the brand thumbnail.
 *
 * Frames stay in memory: nothing here writes a picture to disk.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Picture } from "../core/backend";
import type { CameraId } from "../core/model";

/** In the config dir while a window runs: its frame server's port and token. */
export const FRAMES_FILE = "window-frames.json";
export const framesFile = (configDir: string): string => path.join(configDir, FRAMES_FILE);

/** JPEG quality for a grabbed frame. */
export const FRAME_QUALITY = 0.92;
/** How long a grab or a request for one may take before it counts as no frame. */
export const FRAME_TIMEOUT_MS = 4_000;
/** A 4K JPEG is a few MB; anything far larger is not ours. */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;

type Live = (camera: CameraId) => Promise<Picture | null>;

/** What `frameClient` reads from FRAMES_FILE. */
export type FramesInfo = { port: number; token: string; demo: boolean; pid: number };

/**
 * The script main runs in the window to grab one camera's frame: the largest
 * playing `<video>` for the camera, drawn at its own size and encoded as a
 * JPEG data URL, or null when none plays. Plain browser JavaScript; the
 * camera id is passed as JSON, never spliced into code.
 */
export function grabScript(camera: CameraId, quality = FRAME_QUALITY): string {
  return `(() => {
  const id = ${JSON.stringify(camera)};
  const playing = Array.from(document.querySelectorAll("video[data-camera-video]")).filter(
    (v) => v.dataset.cameraVideo === id && v.srcObject && !v.paused && !v.ended && v.readyState >= 2 && v.videoWidth > 0,
  );
  if (playing.length === 0) return null;
  const v = playing.reduce((a, b) => (b.videoWidth * b.videoHeight > a.videoWidth * a.videoHeight ? b : a));
  const c = document.createElement("canvas");
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  const g = c.getContext("2d");
  if (!g) return null;
  g.drawImage(v, 0, 0);
  return { url: c.toDataURL("image/jpeg", ${JSON.stringify(quality)}), width: c.width, height: c.height };
})()`;
}

/** The part of Electron's `webContents` this uses. */
export type ScriptTarget = { executeJavaScript(code: string): Promise<unknown>; isDestroyed?(): boolean };

const JPEG_URL = "data:image/jpeg;base64,";

/** A grab's answer to a picture, or null when it is not one. */
export function pictureFromGrab(value: unknown, takenAt: number): Picture | null {
  if (!value || typeof value !== "object") return null;
  const { url, width, height } = value as { url?: unknown; width?: unknown; height?: unknown };
  if (typeof url !== "string" || !url.startsWith(JPEG_URL)) return null;
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0) return null;
  const data = new Uint8Array(Buffer.from(url.slice(JPEG_URL.length), "base64"));
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  return { data, mimeType: "image/jpeg", takenAt, width, height };
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => resolve(v),
      () => resolve(fallback),
    ).finally(() => clearTimeout(timer));
  });

/** The window's own live frames: `target()` is the window's web contents, or null when it is closed. */
export function windowLive(target: () => ScriptTarget | null, clock: () => number = Date.now, timeoutMs = FRAME_TIMEOUT_MS): Live {
  return async (camera) => {
    const t = target();
    if (!t || t.isDestroyed?.()) return null;
    const grabbed = await withTimeout(t.executeJavaScript(grabScript(camera)), timeoutMs, null);
    return pictureFromGrab(grabbed, clock());
  };
}

// ---------------------------------------------------------------------------
// The window's frame server

export type FrameServerOptions = {
  /** FRAMES_FILE in the config dir. */
  file: string;
  demo: boolean;
  live: Live;
  /** Allow camera images, read fresh for each request (the CLI or MCP engine checks it too). */
  allowImages(): Promise<boolean>;
  pid?: number;
};

export type FrameServer = {
  port: number;
  /** Stops serving and removes FRAMES_FILE while it is still this server's. */
  close(): Promise<void>;
  /** The same, synchronous, for app quit. */
  closeSync(): void;
};

function sameToken(header: string | undefined, token: string): boolean {
  const want = Buffer.from(`Bearer ${token}`);
  const got = Buffer.from(header ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

function answer(res: ServerResponse, status: number, headers: Record<string, string> = {}, body?: Uint8Array): void {
  res.writeHead(status, { "Cache-Control": "no-store", ...headers });
  res.end(body);
}

export async function startFrameServer(opts: FrameServerOptions): Promise<FrameServer> {
  const token = randomBytes(32).toString("hex");
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // The token first, before anything about the request is looked at.
    if (!sameToken(req.headers.authorization, token)) return answer(res, 401);
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const camera = url.searchParams.get("camera");
    if (req.method !== "GET" || url.pathname !== "/frame" || !camera) return answer(res, 404);
    if (!(await opts.allowImages().catch(() => false))) return answer(res, 403);
    const picture = await opts.live(camera).catch(() => null);
    if (!picture) return answer(res, 204);
    answer(
      res,
      200,
      {
        "Content-Type": picture.mimeType,
        "X-Taken-At": String(picture.takenAt),
        "X-Width": String(picture.width ?? ""),
        "X-Height": String(picture.height ?? ""),
      },
      picture.data,
    );
  };
  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) answer(res, 500);
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const info: FramesInfo = { port, token, demo: opts.demo, pid: opts.pid ?? process.pid };
  const tmp = `${opts.file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(info), { mode: 0o600 });
  await rename(tmp, opts.file);

  let closed = false;
  const stop = (): Promise<void> => {
    const done = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    // Only remove the file while it is still ours (another window may have started since).
    try {
      if (readFileSync(opts.file, "utf8").includes(token)) unlinkSync(opts.file);
    } catch {
      // Already gone.
    }
    return done;
  };
  return {
    port,
    async close() {
      if (closed) return;
      closed = true;
      await stop();
    },
    closeSync() {
      if (closed) return;
      closed = true;
      void stop();
    },
  };
}

// ---------------------------------------------------------------------------
// The CLI and MCP side

export type FrameClientOptions = {
  /** FRAMES_FILE in this run's config dir. */
  file: string;
  /** Only a window in the same mode answers: a demo run never asks a live window, and back. */
  demo: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function readInfo(text: string): FramesInfo | null {
  try {
    const v = JSON.parse(text) as Partial<FramesInfo>;
    if (typeof v.port !== "number" || typeof v.token !== "string" || typeof v.demo !== "boolean") return null;
    return { port: v.port, token: v.token, demo: v.demo, pid: typeof v.pid === "number" ? v.pid : 0 };
  } catch {
    return null;
  }
}

const header = (res: Response, name: string): number | null => {
  const v = Number(res.headers.get(name));
  return Number.isFinite(v) && v > 0 ? v : null;
};

/** Live frames from the open window, or null. Never throws. */
export function frameClient(opts: FrameClientOptions): Live {
  const fetchFn = opts.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? FRAME_TIMEOUT_MS;
  return async (camera) => {
    const text = await readFile(opts.file, "utf8").catch(() => null);
    const info = text ? readInfo(text) : null;
    if (!info || info.demo !== opts.demo) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`http://127.0.0.1:${info.port}/frame?camera=${encodeURIComponent(camera)}`, {
        headers: { Authorization: `Bearer ${info.token}` },
        redirect: "error",
        signal: controller.signal,
      });
      if (res.status !== 200) return null;
      const data = new Uint8Array(await res.arrayBuffer());
      if (data.length === 0 || data.length > MAX_FRAME_BYTES) return null;
      return {
        data,
        mimeType: res.headers.get("content-type") ?? "image/jpeg",
        takenAt: header(res, "x-taken-at") ?? Date.now(),
        width: header(res, "x-width"),
        height: header(res, "x-height"),
      };
    } catch {
      // A stale file (the window crashed), a refused connection or a timeout: no live frame.
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
