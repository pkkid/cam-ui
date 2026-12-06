/**
 * The live stream session: what the live engine's `stream.*` commands call.
 * It builds the stream server's camera list from every signed-in backend's
 * `sources()` (secret: only this file and the stream client touch them),
 * sends it on first need, resends it when sign-in, sign-out, an import or
 * a camera's saved path or quality changes, and reacts to the stream
 * server's failure codes (docs/architecture/stream-server.md#wyze-source):
 *
 * - `timeout`: reads the cameras from their brand once for that failure. A
 *   changed source goes to the server (which redials); the same address
 *   reports `stream_error` with a hint to give the camera a DHCP
 *   reservation.
 * - `auth`: re-imports the cameras (camera list, then sources) at most once
 *   per camera per hour, asking the brand for that camera's connection
 *   details afresh (`sources({ fresh })`), so new keys reach the server.
 *
 * `restart` is Retry (`stream.restart`): it starts a stream server that
 * gave up after repeated crashes again, reads the camera afresh from its
 * brand (the camera list, then that camera's own details, whatever their
 * age), and always redials it: by the new source when it changed (the
 * server redials that itself), else by `restart`. A brand that cannot be
 * read redials with the source it has.
 *
 * Cameras without a source (no path the app can play yet, such as WebRTC
 * in M3) never reach the server; `camera.list` shows them as unsupported,
 * and a supported one (its brand lacks its connection details) as
 * "Missing connection details" through `served`.
 *
 * When no backend is signed in (the last account signed out) the server is
 * stopped (`stop`), closing its viewers, and nothing starts it again until
 * an account signs in and a stream call needs it. A sign-out while another
 * account stays signed in just resends the shorter list.
 *
 * `rewriteSource` is for `pnpm dev:fake` and tests only: the fake Wyze's
 * sources become `demo:` clips. Logs never carry a source.
 */

import type { Backend } from "./backend";
import { BackendError } from "./errors";
import type { AppSettings, CameraId, StreamSource, StreamStatus } from "./model";
import type { PtzAction, StreamCamera, StreamServer } from "./streams";

/** How long a new camera list may take to show in the stream server's status. */
export const LIST_WAIT_MS = 2_000;
/** An `auth` failure re-imports a camera at most this often. */
export const REIMPORT_MS = 60 * 60 * 1000;
/** What a camera that timed out at an unchanged address reports. */
export const DHCP_HINT = "The camera did not answer at the address its brand reports. Give it a DHCP reservation in your router so its address stays the same.";
/** The commands after which the camera list is built again. */
export const RESYNC_COMMANDS: readonly string[] = ["auth.login.start", "auth.login.verify", "auth.logout", "camera.import", "stream.path.set", "stream.quality.set"];

/** A stream server that takes a camera list (the host's `createStreamClient`, wrapped in `keepQuality`). */
export type ListStreamServer = StreamServer &
  Required<Pick<StreamServer, "setCameras">> & {
    /** Stops the server until the next call needs it (the host's stream client). */
    stop?(): Promise<void>;
  };

export type LiveStreamsOptions = {
  backends: readonly Backend[];
  server: ListStreamServer;
  /** The engine's settings: each camera's saved path and quality. */
  settings?: () => Promise<AppSettings>;
  /** Epoch ms; injectable for tests. */
  clock?: () => number;
  /** One line for the host's log. Never a source. */
  log?: (line: string) => void;
  /** Dev and tests only: the source URL to send instead (`pnpm dev:fake`: `demo:` clips). */
  rewriteSource?: (source: StreamSource, index: number) => string;
  /** Tests: how long to wait for a list to show in status. */
  listWaitMs?: number;
};

export type LiveStreams = StreamServer & {
  /** Builds the camera list again on the next stream call (now, when the server is already serving). */
  resync(): Promise<void>;
  /** The engine's `onExecuted` hook: resyncs after the commands that change sources. */
  afterExecute(id: string): void;
  /** Waits for any refresh or re-import in flight (tests). */
  idle(): Promise<void>;
};

/** The address part of a source URL, or the whole URL when it has none. */
function addressOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || url;
  } catch {
    return url;
  }
}

/**
 * `failed`: backends whose sources could not be read; their cameras are as last sent.
 * `signedIn`: backends signed in (a failed one may be, so it counts).
 */
type Built = { cameras: StreamCamera[]; owner: Map<CameraId, Backend>; failed: Set<Backend>; signedIn: number };

export function createLiveStreams(opts: LiveStreamsOptions): LiveStreams {
  const { server } = opts;
  const now = opts.clock ?? Date.now;
  const log = opts.log ?? (() => {});
  const listWait = opts.listWaitMs ?? LIST_WAIT_MS;

  /** The list last acknowledged by the server, and the owner of each camera in it. */
  let current: Built | null = null;
  let dirty = true;
  let syncing: Promise<Built> | null = null;
  /** A list went to the server (which may have started it) since the last stop. */
  let sent = false;
  /** Failures already acted on: `camera|at`. */
  const handled = new Set<string>();
  /** When each camera was last re-imported after an `auth` failure. */
  const reimported = new Map<CameraId, number>();
  /** Cameras whose timeout at an unchanged address gets the DHCP hint, keyed by the failure's time. */
  const hinted = new Map<CameraId, string>();
  /** Cameras each backend must read afresh on its next `sources()` (after an `auth` failure). */
  const fresh = new Map<Backend, Set<CameraId>>();
  /** Refreshes in flight. */
  const work = new Set<Promise<void>>();

  const build = async (): Promise<Built> => {
    const readPrefs = async () => (opts.settings ? (await opts.settings()).cameras : {});
    let prefs = await readPrefs();
    const cameras: StreamCamera[] = [];
    const owner = new Map<CameraId, Backend>();
    const failed = new Set<Backend>();
    let signedIn = 0;
    for (const backend of opts.backends) {
      let sources: StreamSource[];
      let counted = false;
      try {
        if (!(await backend.status()).signedIn) continue;
        signedIn++;
        counted = true;
        // Asked once: a failed read retries under the brand's normal cache rules.
        const want = fresh.get(backend);
        fresh.delete(backend);
        sources = await (want ? backend.sources({ fresh: [...want] }) : backend.sources());
        // Read again: a brand may have moved saved prefs to new camera ids while reading its sources.
        prefs = await readPrefs();
      } catch {
        // One brand failing leaves the others streaming, and its own cameras as last sent; the next call tries again.
        // The error could name a host: never log it.
        log(`[cam-ui] ${backend.label} stream sources could not be read`);
        failed.add(backend);
        // A brand that could not say whether it is signed in may still be.
        if (!counted) signedIn++;
        for (const c of current?.cameras ?? []) {
          if (current?.owner.get(c.id) !== backend || owner.has(c.id)) continue;
          owner.set(c.id, backend);
          // The source as last read, with the settings as saved now.
          cameras.push({ ...c, path: prefs[c.id]?.path ?? c.path, quality: prefs[c.id]?.quality ?? c.quality });
        }
        continue;
      }
      for (const s of sources) {
        if (owner.has(s.camera)) continue;
        owner.set(s.camera, backend);
        cameras.push({
          id: s.camera,
          source: opts.rewriteSource ? opts.rewriteSource(s, cameras.length) : s.url,
          path: prefs[s.camera]?.path ?? s.path,
          quality: prefs[s.camera]?.quality ?? "hd",
        });
      }
    }
    if (failed.size) dirty = true;
    return { cameras, owner, failed, signedIn };
  };

  /** Sends a list and waits until the server's status lists exactly those cameras (stdin can lag a call). */
  const send = async (built: Built): Promise<void> => {
    await server.setCameras(built.cameras);
    const want = built.cameras.map((c) => c.id).sort().join("\n");
    const until = Date.now() + listWait;
    while (Date.now() < until) {
      const have = (await server.status()).map((s) => s.camera).sort().join("\n");
      if (have === want) return;
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  const sync = async (): Promise<Built> => {
    // A list on its way lands first; calls that arrive meanwhile share it unless something changed since.
    while (syncing) await syncing.catch(() => {});
    if (!dirty && current) return current;
    const run = (async () => {
      dirty = false;
      const built = await build();
      if (built.signedIn === 0 && server.stop) {
        // The last account signed out: no server until one signs in again. Before any list, nothing ran.
        if (sent) {
          // The empty list is tidiness (stop forgets the list anyway): its failure must not skip the stop.
          await server.setCameras([]).catch(() => {});
          await server.stop();
          sent = false;
        }
        current = built;
        return built;
      }
      const changed = !current || current.signedIn === 0 || JSON.stringify(current.cameras) !== JSON.stringify(built.cameras);
      if (changed) {
        sent = true;
        await send(built);
      }
      current = built;
      return built;
    })();
    syncing = run;
    try {
      return await run;
    } catch (err) {
      dirty = true;
      throw err;
    } finally {
      syncing = null;
    }
  };

  const track = (p: Promise<void>): void => {
    const done = p.catch(() => log("[cam-ui] a camera refresh failed")).finally(() => work.delete(done));
    work.add(done);
  };

  /**
   * Reads one backend's cameras again, then rebuilds and resends the list. Answers the old and new source of `camera`.
   * `askFresh`: the brand also reads this camera's own details again, queued only once the list read succeeded.
   */
  const refresh = async (camera: CameraId, backend: Backend, askFresh = false): Promise<{ before: string | undefined; after: string | undefined }> => {
    const before = current?.cameras.find((c) => c.id === camera)?.source;
    await backend.cameras();
    if (askFresh) fresh.set(backend, (fresh.get(backend) ?? new Set()).add(camera));
    dirty = true;
    const built = await sync();
    // No fresh read, so nothing to compare.
    if (built.failed.has(backend)) return { before, after: undefined };
    return { before, after: built.cameras.find((c) => c.id === camera)?.source };
  };

  /** Acts on each failure once: `timeout` refreshes the camera, `auth` re-imports it at most hourly. */
  const react = (statuses: StreamStatus[]): void => {
    for (const s of statuses) {
      const err = s.lastError;
      if (!err || (err.code !== "timeout" && err.code !== "auth")) continue;
      const key = `${s.camera}|${err.at}`;
      if (handled.has(key)) continue;
      const backend = current?.owner.get(s.camera);
      if (!backend) continue;
      handled.add(key);
      if (err.code === "timeout") {
        track(
          refresh(s.camera, backend).then(({ before, after }) => {
            if (before !== undefined && after !== undefined && addressOf(before) === addressOf(after)) hinted.set(s.camera, err.at);
          }),
        );
      } else {
        const last = reimported.get(s.camera);
        if (last !== undefined && now() - last < REIMPORT_MS) continue;
        reimported.set(s.camera, now());
        // The cached keys are what just failed: the brand reads this camera's details again.
        track(refresh(s.camera, backend, true).then(() => {}));
      }
    }
  };

  /** The DHCP hint on a camera whose timeout came back at the same address. */
  const withHints = (statuses: StreamStatus[]): StreamStatus[] =>
    statuses.map((s) => {
      const at = hinted.get(s.camera);
      if (at === undefined) return s;
      // A newer outcome (live again, or another failure): the hint is old.
      if (s.lastError?.at !== at) {
        hinted.delete(s.camera);
        return s;
      }
      return { ...s, lastError: { code: "stream_error", message: DHCP_HINT, at, cause: "stale_ip" } };
    });

  const known = async (camera: CameraId): Promise<void> => {
    const built = await sync();
    if (!built.cameras.some((c) => c.id === camera)) {
      throw new BackendError("not_supported", "This camera has no stream the app can play yet.");
    }
  };

  const resync = async (): Promise<void> => {
    dirty = true;
    // Only a server already serving needs the new list now; otherwise the next stream call builds it.
    if (current || sent || syncing) await sync().catch(() => {});
  };

  return {
    status: async (camera) => {
      const built = await sync();
      // Nobody signed in: the server is stopped and nothing here starts it.
      if (built.signedIn === 0 && server.stop) return [];
      const all = await server.status();
      react(all);
      const out = withHints(all);
      return camera === undefined ? out : out.filter((s) => s.camera === camera);
    },
    connect: async (camera, offer) => {
      await known(camera);
      return server.connect(camera, offer);
    },
    restart: async (camera) => {
      await server.revive?.();
      const backend = (current ?? (await sync())).owner.get(camera);
      let changed = false;
      if (backend) {
        try {
          // This camera's cached details may be what failed: the brand reads them again whatever their age.
          const { before, after } = await refresh(camera, backend, true);
          changed = after !== undefined && after !== before;
        } catch {
          // Rate limited or offline: redial with the source as last read. The error could name a host.
          log("[cam-ui] a camera refresh failed");
        }
      }
      // The old failure's hint no longer applies; a new timeout earns its own refresh.
      hinted.delete(camera);
      await known(camera);
      // A changed source is already redialing.
      if (!changed) await server.restart(camera);
    },
    setQuality: async (camera, quality) => {
      await known(camera);
      return server.setQuality(camera, quality);
    },
    ...(server.ptz
      ? {
          ptz: async (camera: CameraId, action: PtzAction) => {
            await known(camera);
            return (server.ptz as NonNullable<StreamServer["ptz"]>)(camera, action);
          },
        }
      : {}),
    served: async () => {
      // The list as last built: no brand call of its own (a failed brand marks the list dirty, and
      // rebuilding here would read its sources a second time per camera poll). Built only when none is yet.
      const built = current ?? (await sync());
      // A brand whose sources could not be read: its cameras' details are not known.
      return built.failed.size ? null : built.cameras.map((c) => c.id);
    },
    ...(server.close ? { close: () => (server.close as () => Promise<void>)() } : {}),
    resync,
    afterExecute: (id) => {
      if (RESYNC_COMMANDS.includes(id)) void resync();
    },
    idle: async () => {
      while (work.size) await Promise.all([...work]);
    },
  };
}
