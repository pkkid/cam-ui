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
 * Fallback (stream-server.md, Fallback): a camera that is not pinned,
 * whose brand offers `webrtc` and that is on another path, counts each
 * distinct `timeout` or `auth`; `live` on that path or a change to its pin
 * resets the count. At `FALLBACK_AFTER` it is sent on `webrtc` with a
 * source from `Backend.streamSource`, and reports `reason: "fallback"`
 * until this process ends; the stale-IP refresh and the key re-import run
 * first. A path that differs from the brand's own source (a fallback, or a
 * pin) always gets its source from `streamSource` when the brand has one.
 *
 * Signaling refresh: a `kvs:` source (one JSON object with an `expires`
 * time) reporting `expired` or `auth`, or about to be dialed by a viewer's
 * arrival while past or near its expiry, gets one fresh source per
 * failure, single-flight per camera (`streamSource`, else a fresh
 * `sources` read). The brand's own limiter keeps it inside its budget.
 *
 * `restart` is Retry (`stream.restart`): it starts a stream server that
 * gave up after repeated crashes again, reads the camera afresh from its
 * brand (the camera list, then that camera's own details, whatever their
 * age), and always redials it: by the new source when it changed (the
 * server redials that itself), else by `restart`. A brand that cannot be
 * read redials with the source it has. On a fallen-back camera it asks for
 * a fresh WebRTC source and stays on WebRTC.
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
import type { AppSettings, CameraId, StreamPath, StreamSource, StreamStatus } from "./model";
import type { CameraSetting, PtzAction, StreamCamera, StreamServer } from "./streams";

/** How long a new camera list may take to show in the stream server's status. */
export const LIST_WAIT_MS = 2_000;
/** An `auth` failure re-imports a camera at most this often. */
export const REIMPORT_MS = 60 * 60 * 1000;
/** What a camera that timed out at an unchanged address reports. */
export const DHCP_HINT = "The camera did not answer at the address its brand reports. Give it a DHCP reservation in your router so its address stays the same.";
/** Consecutive TUTK failures (`timeout`, `auth`) after which a camera that offers WebRTC moves to it. */
export const FALLBACK_AFTER = 5;
/** The path a camera falls back to, and the only path it falls back from. */
export const FALLBACK_PATH: StreamPath = "webrtc";
export const FALLBACK_FROM: StreamPath = "tutk";
/** A `kvs:` source this close to its expiry is refreshed before a viewer's arrival dials it. */
export const NEAR_EXPIRY_MS = 60_000;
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

/** When a `kvs:` source stops working (epoch ms), or null for any other source or one without a readable `expires`. */
export function kvsExpiry(url: string): number | null {
  if (!url.startsWith("kvs:")) return null;
  try {
    const v = JSON.parse(url.slice(4)) as { expires?: unknown };
    const at = typeof v.expires === "string" ? Date.parse(v.expires) : NaN;
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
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
  /** Consecutive TUTK failures per camera that could fall back. */
  const failures = new Map<CameraId, number>();
  /** Cameras moved to `FALLBACK_PATH` in this process. Never saved. */
  const fallen = new Set<CameraId>();
  /** Each camera's pin as last built, to see a change. */
  const pins = new Map<CameraId, StreamPath | null>();
  /** Sources read with `streamSource` (secret): a path other than the brand's own, or a fresher signaling source. */
  const extra = new Map<CameraId, StreamSource>();
  /** `streamSource` calls in flight, one per camera. */
  const asking = new Map<string, Promise<StreamSource | null>>();
  /** Signaling refreshes in flight, one per camera (the brand read and the resend). */
  const refreshing = new Map<CameraId, Promise<void>>();

  /**
   * One `streamSource` call per camera and path at a time; callers that arrive meanwhile share it. Null without the
   * method, or when the brand answers for another camera or path.
   */
  const askSource = (backend: Backend, camera: CameraId, path: StreamPath): Promise<StreamSource | null> => {
    if (!backend.streamSource) return Promise.resolve(null);
    const key = `${camera}|${path}`;
    const inFlight = asking.get(key);
    if (inFlight) return inFlight;
    const p = (backend.streamSource as NonNullable<Backend["streamSource"]>)(camera, path)
      .then((got) => (got && got.camera === camera && got.path === path ? got : null))
      .finally(() => asking.delete(key));
    asking.set(key, p);
    return p;
  };

  /**
   * The source to send for one camera on `want`: the one installed by `streamSource` for that path (kept across
   * rebuilds whatever its age: only a signaling failure, a dial near expiry or Retry replaces it, so a healthy session
   * is never redialed), else the brand's own when it is on that path, else one asked for now. Undefined when none.
   */
  const pick = async (backend: Backend, s: StreamSource, want: StreamPath | null): Promise<StreamSource | undefined> => {
    const got = extra.get(s.camera);
    if (got && got.path === want) return got;
    if (want === null || want === s.path) return s;
    try {
      const fresh = await askSource(backend, s.camera, want);
      if (!fresh) return undefined;
      extra.set(s.camera, fresh);
      return fresh;
    } catch {
      // The error could name a host: never log it.
      log(`[cam-ui] ${backend.label} could not give a ${want} source`);
      return undefined;
    }
  };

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
      for (const brandSource of sources) {
        const id = brandSource.camera;
        if (owner.has(id)) continue;
        owner.set(id, backend);
        const pin = prefs[id]?.path ?? null;
        if (pins.has(id) && pins.get(id) !== pin) {
          // A change to the pin resets the count; pinning anything ends a fallback.
          failures.delete(id);
          if (pin !== null) fallen.delete(id);
        }
        pins.set(id, pin);
        const want = pin ?? (fallen.has(id) ? FALLBACK_PATH : brandSource.path);
        let s = await pick(backend, brandSource, want);
        if (!s && pin === null && fallen.has(id)) {
          // No WebRTC source now: the camera stays on its own path, failed.
          fallen.delete(id);
          log(`[cam-ui] ${id} has no ${FALLBACK_PATH} source to fall back to`);
        }
        // A pin with no source of its own keeps the brand's source on the pinned path, as before streamSource.
        s ??= brandSource;
        cameras.push({
          id,
          source: opts.rewriteSource ? opts.rewriteSource(s, cameras.length) : s.url,
          path: pin ?? (fallen.has(id) ? FALLBACK_PATH : s.path),
          quality: prefs[id]?.quality ?? "hd",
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

  /** The source last sent for a camera (secret). */
  const sentSource = (camera: CameraId): string | undefined => current?.cameras.find((c) => c.id === camera)?.source;

  /**
   * One fresh signaling source for a `kvs:` camera: `streamSource` on its current path (shared while one is in
   * flight), else the brand's sources read afresh. A changed source redials; the same one does nothing.
   */
  const refreshSignaling = (camera: CameraId, backend: Backend): Promise<void> => {
    const inFlight = refreshing.get(camera);
    if (inFlight) return inFlight;
    const run = (async () => {
      if (!backend.streamSource) {
        await refresh(camera, backend, true);
        return;
      }
      const path = current?.cameras.find((c) => c.id === camera)?.path ?? FALLBACK_PATH;
      const fresh = await askSource(backend, camera, path);
      if (fresh) extra.set(camera, fresh);
      dirty = true;
      await sync();
    })().finally(() => refreshing.delete(camera));
    refreshing.set(camera, run);
    return run;
  };

  /** Whether a camera may fall back: not pinned, not on the fallback path already, and its brand offers that path. */
  const mayFallBack = (camera: CameraId): boolean => {
    const sent = current?.cameras.find((c) => c.id === camera);
    return !!sent && (pins.get(camera) ?? null) === null && !fallen.has(camera) && sent.path === FALLBACK_FROM;
  };

  /** The fifth failure: moves the camera when its brand offers WebRTC and gives a source for it. */
  const fallBack = async (camera: CameraId, backend: Backend): Promise<void> => {
    const offered = (await backend.cameras()).find((c) => c.id === camera)?.path.offered ?? [];
    // Live again or a pin change while the brand was read resets the streak: then nothing moves.
    if (!offered.includes(FALLBACK_PATH) || !mayFallBack(camera) || (failures.get(camera) ?? 0) < FALLBACK_AFTER) return;
    fallen.add(camera);
    failures.delete(camera);
    // A new fallback starts from a fresh source, not one left from an earlier fallback or pin.
    extra.delete(camera);
    log(`[cam-ui] ${camera} falls back to ${FALLBACK_PATH} after ${FALLBACK_AFTER} failures`);
    dirty = true;
    // build() asks the brand for the source, and drops the fallback when there is none.
    await sync();
  };

  /**
   * Acts on each failure once. On a `kvs:` source, `expired` and `auth` get one fresh signaling source. Otherwise
   * `timeout` refreshes the camera and `auth` re-imports it at most hourly; both count towards the fallback.
   */
  const react = (statuses: StreamStatus[]): void => {
    for (const s of statuses) {
      // Live on its own path: the count starts again.
      if (s.state === "live" && s.path !== FALLBACK_PATH) failures.delete(s.camera);
      const err = s.lastError;
      if (!err || (err.code !== "timeout" && err.code !== "auth" && err.code !== "expired")) continue;
      const key = `${s.camera}|${err.at}`;
      if (handled.has(key)) continue;
      const backend = current?.owner.get(s.camera);
      if (!backend) continue;
      handled.add(key);
      const signaling = sentSource(s.camera)?.startsWith("kvs:") ?? false;
      if (signaling) {
        // A timeout on signaling or ICE shows until Retry; the IP refresh and key re-import are TUTK only.
        if (err.code !== "timeout") track(refreshSignaling(s.camera, backend));
        continue;
      }
      if (err.code === "expired") continue;
      let count = 0;
      if (mayFallBack(s.camera)) {
        count = (failures.get(s.camera) ?? 0) + 1;
        failures.set(s.camera, count);
      }
      const then = count >= FALLBACK_AFTER ? () => fallBack(s.camera, backend) : async () => {};
      if (err.code === "timeout") {
        track(
          refresh(s.camera, backend)
            .then(({ before, after }) => {
              if (before !== undefined && after !== undefined && addressOf(before) === addressOf(after)) hinted.set(s.camera, err.at);
            })
            // The fallback runs after the stale-IP check, whatever it found.
            .finally(then),
        );
      } else {
        const last = reimported.get(s.camera);
        if (last !== undefined && now() - last < REIMPORT_MS) {
          track(then());
          continue;
        }
        reimported.set(s.camera, now());
        // The cached keys are what just failed: the brand reads this camera's details again.
        track(refresh(s.camera, backend, true).then(() => {}).finally(then));
      }
    }
  };

  /** Adds why each camera is on its path: a pin, the fallback, or the brand's own choice. */
  const withReasons = (statuses: StreamStatus[]): StreamStatus[] =>
    statuses.map((s) => {
      if (!current?.owner.has(s.camera) || s.path === null) return s;
      const reason = (pins.get(s.camera) ?? null) !== null ? "override" : fallen.has(s.camera) ? "fallback" : "model";
      return { ...s, reason };
    });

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

  /**
   * A viewer's arrival is about to dial a `kvs:` camera (no session open) whose source is past or near its expiry:
   * one fresh source first. A viewer joining an open session never refreshes it.
   */
  const freshenBeforeDial = async (camera: CameraId): Promise<void> => {
    const source = sentSource(camera);
    const expires = source === undefined ? null : kvsExpiry(source);
    if (expires === null || expires - now() > NEAR_EXPIRY_MS) return;
    const backend = current?.owner.get(camera);
    if (!backend) return;
    const status = (await server.status()).find((s) => s.camera === camera);
    if (status && (status.state === "live" || (status.viewers ?? 0) > 0)) return;
    try {
      await refreshSignaling(camera, backend);
    } catch {
      // Dial with what it has: streamd answers `expired`, which refreshes again. The error could name a host.
      log("[cam-ui] a camera refresh failed");
    }
  };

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
      const out = withReasons(withHints(all));
      return camera === undefined ? out : out.filter((s) => s.camera === camera);
    },
    connect: async (camera, offer) => {
      await known(camera);
      await freshenBeforeDial(camera);
      return server.connect(camera, offer);
    },
    restart: async (camera) => {
      await server.revive?.();
      const backend = (current ?? (await sync())).owner.get(camera);
      let changed = false;
      if (backend) {
        // A source installed by streamSource (a fallback's, a pin's, a refreshed signaling one) is asked for again;
        // when that fails the camera keeps the one it has (a fallback stays a fallback).
        // Only one on the path the camera is sent on: a source left from an ended fallback or pin is not asked for.
        const installed = extra.get(camera);
        const applied = current?.cameras.find((c) => c.id === camera)?.path;
        if (installed?.path && installed.path === applied) {
          try {
            const fresh = await askSource(backend, camera, installed.path);
            if (fresh) extra.set(camera, fresh);
          } catch {
            log("[cam-ui] a camera refresh failed");
          }
        }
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
    ...(server.setting
      ? {
          setting: async (camera: CameraId, setting: CameraSetting) => {
            await known(camera);
            return (server.setting as NonNullable<StreamServer["setting"]>)(camera, setting);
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
