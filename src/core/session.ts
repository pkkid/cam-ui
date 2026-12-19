/**
 * The live stream session: what the live engine's `stream.*` commands call.
 * It builds the stream server's camera list from every signed-in backend's
 * `sources()` (secret: only this file and the stream client touch them),
 * sends it on first need, resends it when sign-in, sign-out, an import or
 * a camera's saved path or quality changes, and reacts to the stream
 * server's failure codes (docs/architecture/stream-server.md#wyze-source):
 *
 * - `timeout`: checks the address, at most once a minute during automatic retries. A
 *   changed source goes to the server (which redials); the same address
 *   reports `stream_error` with the unchanged address hint.
 * - `auth`: re-imports the cameras (camera list, then sources) at most once
 *   per camera per hour, asking the brand for that camera's connection
 *   details afresh (`sources({ fresh })`), so new keys reach the server.
 *
 * Fallback (stream-server.md, Fallback): a camera that is not pinned,
 * whose brand offers `webrtc` and that is on another path, counts each
 * distinct connection failure; `live` on that path or a change to its pin
 * resets the count. At `FALLBACK_AFTER` it is sent on `webrtc` with a
 * source from `Backend.streamSource`, and reports `reason: "fallback"`
 * while that route works. A failed automatic cloud retry returns to LAN
 * once per outage. A path that differs from the brand's own source (a fallback, or a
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
 * read redials with the source it has. Retry clears an automatic fallback
 * and starts a new cycle on the preferred path. Pins always win.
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
import type { CameraSetting, PtzAction, StreamCamera, StreamCameraInfo, StreamServer } from "./streams";

/** How long a new camera list may take to show in the stream server's status. */
export const LIST_WAIT_MS = 2_000;
/** An `auth` failure re-imports a camera at most this often. */
export const REIMPORT_MS = 60 * 60 * 1000;
/** What a camera that timed out at an unchanged address reports. */
export const DHCP_HINT = "The LAN connection timed out. The camera address on file has not changed.";
/** Consecutive TUTK failures after which a camera that offers WebRTC moves to it. */
export const FALLBACK_AFTER = 2;
const ATTEMPTS_PER_PATH = 5;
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
  /** The window retries transient failures as it polls. Headless reads stay passive. */
  autoRetry?: boolean;
  /** Window only. Headless controls still need a session without a viewer. */
  onDemand?: boolean;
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
  const history = new Map<CameraId, NonNullable<StreamStatus["history"]>>();
  const handled = new Map<CameraId, string>();
  const retries = new Map<CameraId, { at: string; due: number; failures: number; redials: number; path: StreamPath | null }>();
  const manual = new Set<CameraId>();
  const checking = new Set<CameraId>();
  const addressChecked = new Map<CameraId, number>();
  /** When each camera was last re-imported after an `auth` failure. */
  const reimported = new Map<CameraId, number>();
  /** Cameras whose timeout at an unchanged address gets a hint, keyed by the failure's time. */
  const hinted = new Map<CameraId, string>();
  /** Cameras each backend must read afresh on its next `sources()` (after an `auth` failure). */
  const fresh = new Map<Backend, Set<CameraId>>();
  /** Refreshes in flight. */
  const work = new Set<Promise<void>>();
  /** Consecutive TUTK failures per camera that could fall back. */
  const failures = new Map<CameraId, number>();
  /** Cameras moved to `FALLBACK_PATH` in this process. Never saved. */
  const fallen = new Set<CameraId>();
  // Do not bounce between two broken paths. Re-arm after live, Retry or a pin change.
  const returned = new Set<CameraId>();
  /** Each camera's pin as last built, to see a change. */
  const pins = new Map<CameraId, StreamPath | null>();
  /** Sources read with `streamSource` (secret): a path other than the brand's own, or a fresher signaling source. */
  const extra = new Map<CameraId, StreamSource>();
  /** `streamSource` calls in flight, one per camera. */
  const asking = new Map<string, Promise<StreamSource | null>>();
  // An optional signaling lookup never opens a second camera connection.
  // Only keep it for the current failed LAN attempt, for at most 30s.
  const demand = new Map<CameraId, number>();
  const prepared = new Map<CameraId, { until: number; source?: StreamSource }>();
  let preparing = false;
  /** Signaling refreshes in flight, one per camera (the brand read and the resend). */
  const refreshing = new Map<CameraId, Promise<void>>();

  /**
   * One `streamSource` call per camera and path at a time; callers that arrive meanwhile share it. Null without the
   * method, or when the brand answers for another camera or path.
   */
  const askSource = (backend: Backend, camera: CameraId, path: StreamPath, ifSpare = false): Promise<StreamSource | null> => {
    if (!backend.streamSource) return Promise.resolve(null);
    const key = `${camera}|${path}`;
    const inFlight = asking.get(key);
    if (inFlight) return inFlight;
    const p = backend.streamSource(camera, path, { ifSpare })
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
          prepared.delete(id);
          returned.delete(id);
          // A pin change may leave the same failed source installed.
          // Its old error must not consume one of the new attempts.
          const retry = retries.get(id);
          if (retry) Object.assign(retry, { failures: 0, redials: -1, due: now() + 2000 });
          addressChecked.delete(id);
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
        // Report the route actually in use, even when a requested source was unavailable.
        s ??= brandSource;
        cameras.push({
          id,
          ...(opts.onDemand ? { onDemand: true } : {}),
          source: opts.rewriteSource ? opts.rewriteSource(s, cameras.length) : s.url,
          path: backend.streamSource ? s.path : pin ?? s.path,
          // A dense wall would otherwise open all cameras in HD, then
          // tear down each successful connection to ask for SD.
          quality: prefs[id]?.quality ?? (opts.autoRetry && sources.length > 4 && s.path === FALLBACK_FROM ? "sd" : "hd"),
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
      for (const id of history.keys()) {
        if (!built.owner.has(id) || built.owner.get(id) !== current?.owner.get(id)) history.delete(id);
      }
      for (const id of demand.keys()) {
        if (built.owner.get(id) !== current?.owner.get(id)) {
          demand.delete(id);
          prepared.delete(id);
          failures.delete(id);
        }
      }
      if (built.signedIn === 0 && server.stop) {
        // The last account signed out: no server until one signs in again. Before any list, nothing ran.
        if (sent) {
          // The empty list is tidiness (stop forgets the list anyway): its failure must not skip the stop.
          await server.setCameras([]).catch(() => {});
          await server.stop();
          sent = false;
        }
        retries.clear();
        addressChecked.clear();
        handled.clear();
        failures.clear();
        extra.clear();
        fallen.clear();
        returned.clear();
        pins.clear();
        reimported.clear();
        hinted.clear();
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
   * Share a metadata read between cameras that failed together.
   */
  const listings = new Map<Backend, ReturnType<Backend["cameras"]>>();
  const connectionList = (backend: Backend) => {
    const pending = listings.get(backend);
    if (pending) return pending;
    const read = backend.cameras({ connectionsOnly: true }).finally(() => listings.delete(backend));
    listings.set(backend, read);
    return read;
  };

  /** Rebuild after a connection list read. Only refresh keys when asked. */
  const refresh = async (camera: CameraId, backend: Backend, askFresh = false): Promise<{ before: string | undefined; after: string | undefined }> => {
    const before = current?.cameras.find((c) => c.id === camera)?.source;
    await connectionList(backend);
    if (askFresh) fresh.set(backend, (fresh.get(backend) ?? new Set()).add(camera));
    dirty = true;
    const built = await sync();
    // No fresh read, so nothing to compare.
    if (built.failed.has(backend)) return { before, after: undefined };
    return { before, after: built.cameras.find((c) => c.id === camera)?.source };
  };

  /** The source last sent for a camera (secret). */
  const sentSource = (camera: CameraId): string | undefined => current?.cameras.find((c) => c.id === camera)?.source;

  // Account reads can finish after playback resumed, the camera was
  // removed, or a manual action started a new connection. Only replace
  // the exact failed session that requested the automatic retry.
  const cloudStillFailed = async (id: CameraId, backend: Backend, at: string) => {
    const currentFailure = () => current?.owner.get(id) === backend && !manual.has(id) && retries.get(id)?.at === at;
    if (!currentFailure()) return false;
    const status = (await server.status()).find(s => s.camera === id);
    return currentFailure() && status?.state === "offline" && status.path === FALLBACK_PATH && status.lastError?.at === at;
  };

  /**
   * One fresh signaling source for a `kvs:` camera: `streamSource` on its current path (shared while one is in
   * flight), else the brand's sources read afresh. A changed source redials; the same one does nothing.
   */
  const refreshSignaling = (camera: CameraId, backend: Backend, retryAt?: string): Promise<void> => {
    const inFlight = refreshing.get(camera);
    if (inFlight) return inFlight;
    const run = (async () => {
      if (!backend.streamSource) {
        await refresh(camera, backend, true);
        return;
      }
      const path = current?.cameras.find((c) => c.id === camera)?.path ?? FALLBACK_PATH;
      const fresh = await askSource(backend, camera, path);
      if (retryAt !== undefined && !(await cloudStillFailed(camera, backend, retryAt))) return;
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
    return !!sent && (pins.get(camera) ?? null) === null && !fallen.has(camera) && !returned.has(camera) && !manual.has(camera) && sent.path === FALLBACK_FROM;
  };

  const prepareFallback = async (id: CameraId, backend: Backend) => {
    if (preparing || !opts.autoRetry || !opts.onDemand || (demand.get(id) ?? 0) <= now()) return;
    preparing = true;
    const entry: { until: number; source?: StreamSource } = { until: now() + 30_000 };
    prepared.set(id, entry);
    try {
      const pref = (await opts.settings?.())?.cameras[id];
      if (pref?.hidden || pref?.path || prepared.get(id) !== entry || !mayFallBack(id)) return;
      const source = await askSource(backend, id, FALLBACK_PATH, true);
      if (source && prepared.get(id) === entry) entry.source = source;
    } finally {
      if (!entry.source && prepared.get(id) === entry) prepared.delete(id);
      preparing = false;
    }
  };

  /** The second failure: moves the camera when its brand offers WebRTC and gives a source for it. */
  const fallBack = async (camera: CameraId, backend: Backend, at: string, paths?: StreamPath[]): Promise<void> => {
    if (!backend.streamSource) return;
    const needed = () => current?.owner.get(camera) === backend && mayFallBack(camera) &&
      handled.get(camera) === `${camera}|${at}` && (failures.get(camera) ?? 0) >= FALLBACK_AFTER;
    const offered = paths ?? (await connectionList(backend)).find(c => c.id === camera)?.path.offered;
    if (!offered?.includes(FALLBACK_PATH) || !needed()) return;
    const entry = prepared.get(camera);
    prepared.delete(camera);
    let source = entry && entry.until > now() ? entry.source : undefined;
    if (source && (kvsExpiry(source.url) ?? 0) <= now() + NEAR_EXPIRY_MS) source = undefined;
    source ??= await askSource(backend, camera, FALLBACK_PATH) ?? undefined;
    if (!source || !needed()) return;
    // Even without an intervening UI poll, a new address may have worked.
    const status = (await server.status(camera)).find(s => s.camera === camera);
    if (!needed() || status?.state !== "offline" || status.lastError?.at !== at) return;
    fallen.add(camera);
    failures.delete(camera);
    extra.set(camera, source);
    log(`[cam-ui] falling back to ${FALLBACK_PATH} after ${FALLBACK_AFTER} failures`);
    dirty = true;
    await sync();
  };

  const clearFallback = (id: CameraId) => {
    if (!fallen.delete(id)) return;
    failures.delete(id);
    extra.delete(id);
    addressChecked.delete(id);
    dirty = true;
  };

  // Refresh the LAN address even if the cloud session lasted hours. A
  // failed list request still leaves the last known LAN source available.
  const returnToLan = async (id: CameraId, backend: Backend, at: string) => {
    await connectionList(backend).catch(() => {});
    if (!(await cloudStillFailed(id, backend, at)) || pins.get(id) || !fallen.has(id)) return;
    clearFallback(id);
    returned.add(id);
    await sync();
  };

  // Poll-driven so a signed-out, closed or suspended window owns no retry timers.
  // The normal refresh may already have replaced the source. Redial only if
  // the same failure persists. Only an automatic fallback or a signaling
  // refusal needs another cloud lookup.
  const retryOffline = (s: StreamStatus): void => {
    if (!opts.autoRetry) return;
    const id = s.camera;
    const error = s.lastError;
    if (s.state === "live" || s.state === "off" || s.state === "unsupported") {
      retries.delete(id);
      returned.delete(id);
      addressChecked.delete(id);
    }
    if (s.state !== "offline" || !error || error.cause === "gave_up" || !current?.owner.has(id) || manual.has(id)) return;
    if (!["timeout", "auth", "expired", "stream_error", "camera_offline"].includes(error.code)) return;
    let prior = retries.get(id);
    if (!prior || prior.at !== error.at || prior.path !== s.path) {
      const failures = (prior?.path === s.path ? prior.failures : 0) + 1;
      // Five failed dials on a path is enough. An automatic fallback
      // starts its own budget. A manual Retry starts a fresh cycle.
      // The worker already waited through the entire media watchdog.
      const stopped = failures === 1 && error.cause === "video_stopped";
      const due = failures >= ATTEMPTS_PER_PATH ? Infinity : now() + (stopped ? 0 : Math.min(4000, failures * 2000));
      prior = { at: error.at, due, failures, redials: failures - 1, path: s.path };
      retries.set(id, prior);
    }
    // Report the unchanged address on this poll and re-arm the second
    // LAN attempt without waiting through another backoff interval.
    const checked = prior.redials === 0 && prepared.has(id) && hinted.get(id) === error.at;
    if ((checked || now() >= prior.due) && !checking.has(id) && !refreshing.has(id) &&
        (prepared.has(id) || !asking.has(`${id}|${FALLBACK_PATH}`))) {
      checking.add(id);
      const backend = current.owner.get(id)!;
      const automaticCloud = s.path === FALLBACK_PATH && fallen.has(id);
      const needsUrl = s.path === FALLBACK_PATH && (automaticCloud || error.code === "auth" || error.code === "expired");
      const redial = automaticCloud && prior.redials > 0
        ? returnToLan(id, backend, error.at)
        : needsUrl ? refreshSignaling(id, backend, error.at) : server.restart(id);
      // A failed restart request can leave exactly the same error in
      // status. Bound those too, even if no fresh failure ever arrives.
      prior.redials++;
      prior.due = prior.redials >= ATTEMPTS_PER_PATH - 1 ? Infinity : now() + 4000;
      track(redial.finally(() => {
        checking.delete(id);
      }));
    }
  };

  /**
   * Acts on each failure once. On a `kvs:` source, `expired` and `auth` get one fresh signaling source. Otherwise
   * `timeout` refreshes the camera and `auth` re-imports it at most hourly; both count towards the fallback.
   */
  const react = (statuses: StreamStatus[], cameras?: readonly StreamCameraInfo[]): void => {
    for (const [id, entry] of prepared) if (entry.until <= now()) prepared.delete(id);
    for (const s of statuses) {
      retryOffline(s);
      // Live on its own path: the count starts again.
      if (s.state === "off" || s.state === "unsupported" || (s.state === "live" && s.path !== FALLBACK_PATH)) {
        failures.delete(s.camera);
        prepared.delete(s.camera);
      }
      if (s.state === "live" && s.viewers) demand.set(s.camera, now() + 30_000);
      if (s.state === "off" || s.state === "unsupported") demand.delete(s.camera);
      const err = s.lastError;
      if (!err || err.cause === "gave_up" || !["timeout", "auth", "expired", "stream_error", "camera_offline"].includes(err.code)) continue;
      const key = `${s.camera}|${err.at}`;
      if (s.state !== "offline" || handled.get(s.camera) === key) continue;
      const backend = current?.owner.get(s.camera);
      if (!backend) continue;
      handled.set(s.camera, key);
      const signaling = sentSource(s.camera)?.startsWith("kvs:") ?? false;
      if (signaling) {
        // Signaling and ICE timeouts can redial without a TUTK address lookup.
        if (!opts.autoRetry && (err.code === "auth" || err.code === "expired")) track(refreshSignaling(s.camera, backend));
        continue;
      }
      if (err.code === "expired") continue;
      let count = 0;
      if (backend.streamSource && mayFallBack(s.camera)) {
        count = (failures.get(s.camera) ?? 0) + 1;
        failures.set(s.camera, count);
      }
      const paths = cameras?.find(c => c.id === s.camera)?.path?.offered;
      if (count === 1 && paths?.includes(FALLBACK_PATH)) track(prepareFallback(s.camera, backend));
      const then = count >= FALLBACK_AFTER ? () => fallBack(s.camera, backend, err.at, paths) : async () => {};
      if (err.code !== "auth") {
        // Automatic redials can fail in quick succession. Save the shared
        // cloud request budget for controls and fallback.
        const last = addressChecked.get(s.camera);
        if (err.code !== "timeout" || err.cause === "media_probe" || err.cause === "video_stopped" || (opts.autoRetry && last !== undefined && now() - last < 60_000)) {
          track(then());
          continue;
        }
        if (opts.autoRetry) addressChecked.set(s.camera, now());
        checking.add(s.camera);
        track(
          refresh(s.camera, backend)
            .then(({ before, after }) => {
              if (before !== undefined && after !== undefined && addressOf(before) === addressOf(after)) hinted.set(s.camera, err.at);
            })
            // The fallback runs after the stale-IP check, whatever it found.
            .finally(then).finally(() => checking.delete(s.camera)),
        );
      } else {
        const last = reimported.get(s.camera);
        if (last !== undefined && now() - last < REIMPORT_MS) {
          track(then());
          continue;
        }
        reimported.set(s.camera, now());
        // The cached keys are what just failed: the brand reads this camera's details again.
        checking.add(s.camera);
        track(refresh(s.camera, backend, true).then(() => {}).finally(then).finally(() => checking.delete(s.camera)));
      }
    }
  };

  /** Adds why each camera is on its path: a pin, the fallback, or the brand's own choice. */
  const withReasons = (statuses: StreamStatus[]): StreamStatus[] =>
    statuses.map((s) => {
      if (!current?.owner.has(s.camera) || s.path === null) return s;
      const reason = pins.get(s.camera) === s.path ? "override" : fallen.has(s.camera) ? "fallback" : "model";
      return { ...s, reason };
    });

  /** The hint on a camera whose timeout came back at the same address. */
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
    status: async (camera, power) => {
      const built = await sync();
      // Nobody signed in: the server is stopped and nothing here starts it.
      if (built.signedIn === 0 && server.stop) return [];
      const statuses = await server.status();
      const selected = camera === undefined ? statuses : statuses.filter(s => s.camera === camera);
      // A camera in privacy mode may look like an ordinary connection
      // failure to streamd. Do not keep redialing it or trigger fallback.
      const off = new Set(power?.filter(c => !c.on).map(c => c.id));
      const all = selected.map((s): StreamStatus => off.has(s.camera)
        ? { ...s, state: "off", lastError: null, talk: false, route: null, fps: null, kbps: null, input: undefined }
        : s);
      react(all, power);
      return withReasons(withHints(all)).map(s => {
        const recent = history.get(s.camera) ?? [];
        const last = recent[0];
        if (s.state === "offline" && s.lastError && last?.at !== s.lastError.at) {
          recent.unshift({ at: s.lastError.at, event: s.lastError.cause ?? s.lastError.code });
        } else if (s.state === "live" && last && last.event !== "recovered") {
          recent.unshift({ at: new Date(now()).toISOString(), event: "recovered" });
        }
        if (recent.length) {
          if (recent.length > 6) recent.pop();
          history.set(s.camera, recent);
          s = { ...s, history: recent.slice() };
        }
        const retry = retries.get(s.camera);
        if (!retry || s.state !== "offline" || retry.at !== s.lastError?.at) return s;
        const next = Number.isFinite(retry.due) ? new Date(retry.due).toISOString() : null;
        return { ...s, recovery: { failures: retry.failures, next } };
      });
    },
    talk: server.talk?.bind(server),
    connect: async (camera, offer) => {
      await known(camera);
      demand.set(camera, now() + 30_000);
      await freshenBeforeDial(camera);
      return server.connect(camera, offer);
    },
    restart: async (camera, cached) => {
      if (manual.has(camera)) return;
      manual.add(camera);
      prepared.delete(camera);
      try {
        retries.delete(camera);
        returned.delete(camera);
        await server.revive?.();
        if (cached) {
          await known(camera);
          failures.delete(camera);
          hinted.delete(camera);
          return await server.restart(camera);
        }
        clearFallback(camera);
        const backend = (current ?? (await sync())).owner.get(camera);
        let changed = false;
        if (backend) {
          // Refresh a pinned or native signaling source on its current path.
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
      } finally {
        manual.delete(camera);
      }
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
