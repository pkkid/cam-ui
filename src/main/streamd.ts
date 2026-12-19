/**
 * The host side of the stream server (docs/architecture/stream-server.md#process-contract).
 *
 * - Finds `cam-ui-streamd`: `<app>/resources/bin/` in a dev checkout,
 *   `<resources>/bin/` when packaged (electron-builder `extraResources`).
 * - Hands each engine a stream server over `createStreamClient`
 *   (src/core/streams), which starts the binary on first use only: a window
 *   that never shows video, or a CLI command that never asks for a stream,
 *   never starts it.
 * - Stops every server it handed out when the app quits or the CLI exits.
 *   The server also watches `--parent-pid`, so a crashed app never leaves
 *   it running.
 *
 * - Keeps each camera's unsaved quality (the wall's tile-size choice,
 *   `stream.quality.set { save: false }`) and puts it in every camera list
 *   it sends, so a resend (a path or settings change) never undoes it
 *   (`keepQuality`).
 *
 * In demo mode each demo camera goes to the server as a `demo:` source, and
 * the server gets the clips folder with `--clips` (`demoClipsDir`). A
 * dev checkout without Go has no binary: demo then shows M1's simulated
 * stream status, with one log line when a stream is first asked for, never
 * an error dialog.
 *
 * In live mode (`liveStreams`) the camera list comes from every signed-in
 * backend's sources through the live session (src/core/session.ts), which
 * stops the server when the last account signs out; the next sign-in
 * starts a new one. Under
 * `pnpm dev:fake` (`fakeSources`) each fake Wyze source is rewritten to a
 * `demo:` clip and the server gets `--clips`, except `kvs:` sources (the fake
 * KVS peer plays those) and a source to a loopback address (the fake's
 * unreachable camera); the server also gets `--dev-loopback-signaling`, so
 * it takes the fake's loopback signaling URL. Never in a packaged app: main
 * sets `fakeSources` only with `CAM_UI_FAKE_ORIGIN`, unpackaged.
 *
 * No Electron imports, so tests drive it with plain objects.
 */

import { existsSync } from "node:fs";
import path from "node:path";

import type { Backend } from "../core/backend";
import { createDemoStreams, DEMO_CLIPS, type DemoBackend, type RealStreamServer } from "../core/demo";
import type { AppSettings, CameraId, Quality, StreamSource } from "../core/model";
import { createLiveStreams, type LiveStreams } from "../core/session";
import { noStreams, type StreamCamera, type StreamServer } from "../core/streams";
import { createStreamClient, type StreamClient } from "../core/streams/client";
import type { StreamdOptions } from "../core/streams/process";

export const STREAMD_NAME = "cam-ui-streamd";

export type BinaryInputs = {
  /** `app.isPackaged`. */
  packaged: boolean;
  /** `process.resourcesPath` (packaged). */
  resourcesPath: string;
  /** The checkout root in dev (two up from out/main). Unused when packaged. */
  appPath: string;
  platform: NodeJS.Platform;
};

/** Where the binary should be for this run. */
export function streamdPath({ packaged, resourcesPath, appPath, platform }: BinaryInputs): string {
  const file = platform === "win32" ? `${STREAMD_NAME}.exe` : STREAMD_NAME;
  return packaged ? path.join(resourcesPath, "bin", file) : path.join(appPath, "resources", "bin", file);
}

/**
 * The demo clips (M2.7's layout): `<resources>/demo` when packaged,
 * `test/fixtures/demo` in a checkout. The host passes it as `--clips`.
 */
export function demoClipsDir({ packaged, resourcesPath, appPath }: Omit<BinaryInputs, "platform">): string {
  return packaged ? path.join(resourcesPath, "demo") : path.join(appPath, "test", "fixtures", "demo");
}

/** The binary, or null when it is not there (a dev checkout without Go). */
export function findStreamd(inputs: BinaryInputs, exists: (file: string) => boolean = existsSync): string | null {
  const file = streamdPath(inputs);
  return exists(file) ? file : null;
}

export const MISSING_STREAMD = "stream server not found; demo shows simulated stream status (run pnpm streamd to build it)";
export const MISSING_STREAMD_LIVE = "stream server not found; cameras show no video (run pnpm streamd to build it)";

/** streamd's dev flag: loopback `ws://` signaling and loopback candidates (stream-server.md, kvs source as built). */
export const DEV_LOOPBACK_SIGNALING = "--dev-loopback-signaling";

/** True for a source URL whose host is a loopback IP literal (the fake's unreachable camera). */
function loopbackSource(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * `pnpm dev:fake` only: the fake Wyze's sources play the demo clips, in turn.
 * A source marked `ptz=true` keeps the mark, so the fake's Pan camera pans
 * the stream server's demo position, and a `settings=` list is kept, so
 * the settings it offers keep their demo values there. A `kvs:` source
 * (the fake KVS peer, streamd/cmd/fake-kvs) and a source to a loopback
 * address (the fake's unreachable camera, which answers discovery and
 * nothing after) go to the server as they are.
 */
export function fakeSource(source: StreamSource, index: number): string {
  if (source.url.startsWith("kvs:") || loopbackSource(source.url)) return source.url;
  const clips = Object.values(DEMO_CLIPS);
  const q = source.url.indexOf("?");
  const params = new URLSearchParams(q >= 0 ? source.url.slice(q + 1) : "");
  const keep = new URLSearchParams();
  // src/core/brands/wyze/sources.ts adds ptz=true for `ptz` cameras.
  if (params.getAll("ptz").includes("true")) keep.set("ptz", "true");
  const settings = params.getAll("settings");
  if (settings.length === 1 && settings[0]) keep.set("settings", settings[0]);
  const query = keep.toString().replaceAll("%2C", ",");
  return `demo:${clips[index % clips.length]}${query ? `?${query}` : ""}`;
}

export type LiveStreamsHostOptions = {
  autoRetry?: boolean;
  onDemand?: boolean;
  /** The engine's settings: saved paths and qualities. */
  settings?: () => Promise<AppSettings>;
  /**
   * `pnpm dev:fake` and tests only: play the fake's sources as demo clips
   * (`fakeSource`), and start the server with `--dev-loopback-signaling`.
   * Main sets it only with `CAM_UI_FAKE_ORIGIN`.
   */
  fakeSources?: boolean;
};

export type StreamdHostOptions = {
  /** The binary from `findStreamd`, or null when missing. */
  command: string | null;
  /** The demo clips folder (`demoClipsDir`), passed as `--clips`. Without it the server looks beside its binary. */
  clips?: string;
  /** One line for the host's log (main: stderr). Never carries a token or source. */
  log: (line: string) => void;
  /** Extra client options (tests: the fake server's args and backoff). */
  client?: Omit<StreamdOptions, "command">;
};

export type StreamdHost = {
  /** The stream server for a demo engine: the real one over `demo:` sources, or the simulated fallback. */
  demoStreams(backend: DemoBackend, settings?: () => Promise<AppSettings>): StreamServer;
  /**
   * The stream server for a live engine: every signed-in backend's sources,
   * started on first need. Without the binary, no video (one log line).
   * Pass the engine's `onExecuted` to `afterExecute` so sign-in, sign-out
   * and imports resend the list.
   */
  liveStreams(backends: readonly Backend[], opts?: LiveStreamsHostOptions): LiveStreams;
  /** Every client handed out, running or not. */
  readonly clients: readonly StreamClient[];
  /** Stops every server handed out. Safe to call twice. */
  stopAll(): Promise<void>;
};

/** Logs once, on the first stream call, then behaves as `inner`. */
function logOnFirstUse(inner: StreamServer, log: () => void): StreamServer {
  let logged = false;
  const once = () => {
    if (logged) return;
    logged = true;
    log();
  };
  return {
    status: (camera) => (once(), inner.status(camera)),
    connect: (camera, offer) => (once(), inner.connect(camera, offer)),
    restart: (...args) => (once(), inner.restart(...args)),
    setQuality: (camera, quality) => (once(), inner.setQuality(camera, quality)),
    ...(inner.ptz ? { ptz: (camera, action) => (once(), (inner.ptz as NonNullable<StreamServer["ptz"]>)(camera, action)) } : {}),
    ...(inner.setting ? { setting: (camera, setting) => (once(), (inner.setting as NonNullable<StreamServer["setting"]>)(camera, setting)) } : {}),
  };
}

/**
 * Keeps each camera's quality set in this process and puts it in every
 * camera list sent through `server`, so resending the list (a path or
 * settings change) never undoes it. A quality saved in settings wins again
 * once `settings` shows it changed after the choice (`stream.quality.set`
 * saves after calling here). The command never calls here with
 * `save: false` while a quality is saved.
 */
export function keepQuality(server: RealStreamServer & { stop?(): Promise<void> }, settings?: () => Promise<AppSettings>): RealStreamServer & { stop?(): Promise<void> } {
  /** Camera to its quality set here and the saved quality at that moment. */
  const chosen = new Map<CameraId, { quality: Quality; saved: Quality | undefined }>();
  /** The list as the engine built it, and as last sent. */
  let built: StreamCamera[] | null = null;
  let sent: StreamCamera[] = [];
  const savedQuality = async (): Promise<Map<CameraId, Quality | undefined>> => {
    const prefs = settings ? (await settings()).cameras : {};
    return new Map(Object.entries(prefs).map(([id, p]) => [id, p?.quality]));
  };
  const send = async (cameras: StreamCamera[]): Promise<void> => {
    const saved = await savedQuality();
    sent = cameras.map((c) => {
      const pick = chosen.get(c.id);
      if (!pick) return c;
      // Settings changed since the choice: they win from now on.
      if (saved.get(c.id) !== pick.saved) {
        chosen.delete(c.id);
        return c;
      }
      return { ...c, quality: pick.quality };
    });
    await server.setCameras(sent);
  };
  return {
    status: (camera) => server.status(camera),
    talk: server.talk?.bind(server),
    connect: (camera, offer) => server.connect(camera, offer),
    restart: (...args) => server.restart(...args),
    ...(server.revive ? { revive: () => (server.revive as () => Promise<void>)() } : {}),
    ...(server.ptz ? { ptz: (camera, action) => (server.ptz as NonNullable<StreamServer["ptz"]>)(camera, action) } : {}),
    ...(server.setting ? { setting: (camera, setting) => (server.setting as NonNullable<StreamServer["setting"]>)(camera, setting) } : {}),
    ...(server.stop ? { stop: () => (server.stop as () => Promise<void>)() } : {}),
    setCameras: (cameras) => {
      built = cameras;
      return send(cameras);
    },
    setQuality: async (camera, quality) => {
      chosen.set(camera, { quality, saved: (await savedQuality()).get(camera) });
      // The list carries it too (a server without live switching takes it from there, and a restarted one starts with it).
      if (built && sent.some((c) => c.id === camera && c.quality !== quality)) await send(built);
      await server.setQuality(camera, quality);
    },
  };
}

export function createStreamdHost(opts: StreamdHostOptions): StreamdHost {
  const clients: StreamClient[] = [];
  return {
    clients,
    demoStreams(backend, settings) {
      if (!opts.command) return logOnFirstUse(createDemoStreams(backend), () => opts.log(`[cam-ui] ${MISSING_STREAMD}`));
      const args = [...(opts.client?.args ?? []), ...(opts.clips ? ["--clips", opts.clips] : [])];
      const client = createStreamClient({ ...opts.client, args, command: opts.command });
      clients.push(client);
      return createDemoStreams(backend, { server: keepQuality(client, settings), ...(settings ? { settings } : {}) });
    },
    liveStreams(backends, live = {}) {
      if (!opts.command) {
        const none = logOnFirstUse(noStreams, () => opts.log(`[cam-ui] ${MISSING_STREAMD_LIVE}`));
        return { ...none, resync: async () => {}, afterExecute: () => {}, idle: async () => {} };
      }
      const clips = live.fakeSources && opts.clips ? ["--clips", opts.clips] : [];
      const dev = live.fakeSources ? [DEV_LOOPBACK_SIGNALING] : [];
      const client = createStreamClient({ ...opts.client, args: [...(opts.client?.args ?? []), ...clips, ...dev], command: opts.command });
      clients.push(client);
      return createLiveStreams({
        backends,
        server: keepQuality(client, live.settings),
        autoRetry: live.autoRetry,
        onDemand: live.onDemand,
        ...(live.settings ? { settings: live.settings } : {}),
        log: opts.log,
        ...(live.fakeSources ? { rewriteSource: fakeSource } : {}),
      });
    },
    async stopAll() {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
    },
  };
}

/** The bits of Electron's `app` that quitting touches. */
export type QuitApp = {
  on(event: "will-quit", listener: (event: { preventDefault(): void }) => void): unknown;
  quit(): void;
};

/**
 * Stops the stream servers when the app quits: holds the first `will-quit`
 * until they have stopped (at most the process's own stop timeout), then
 * quits again.
 */
export function stopOnQuit(app: QuitApp, host: Pick<StreamdHost, "stopAll" | "clients">): void {
  let stopped = false;
  app.on("will-quit", (event) => {
    if (stopped) return;
    if (!host.clients.some((c) => c.process.pid !== undefined)) {
      stopped = true;
      return;
    }
    event.preventDefault();
    stopped = true;
    void host.stopAll().finally(() => app.quit());
  });
}
