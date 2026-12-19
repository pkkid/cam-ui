/**
 * The demo stream server: a `StreamServer` that reports a believable
 * `StreamStatus` for each demo camera from the same world the demo backend
 * keeps, so cameras and stream status always agree. A camera that is offline
 * shows `offline`, one that is off shows `off`, a restart shows `connecting`
 * until it is done, and a live stream reports its path, route, codec,
 * resolution for the chosen quality, and an fps and kbps that wander a little
 * with the clock.
 *
 * With a real stream server (`server`, the host's `createStreamClient`) the
 * demo cameras that are online and on go to it as `demo:<clip>` sources, so
 * demo video and its live numbers come from `cam-ui-streamd` exactly as a
 * real camera's would. The world still decides offline, off and a camera
 * restart, which the stream server cannot know. Pan and tilt move the
 * world's position, and the stream server's too when it pans (its demo
 * sources carry `ptz=true` for cameras with `ptz`). Settings the backend
 * sends over the camera session (`onSession`: `logo`, and any it lists in
 * `sessionSettings`) change the world's camera, and go to the stream
 * server too, whose demo sources list them (`settings=`). Without one, `connect`
 * answers `stream_error` and live numbers are simulated: what a dev
 * checkout without Go gets (src/main/streamd.ts).
 */

import { BackendError, onSession, SESSION_SETTINGS } from "../backend";
import type * as M from "../model";
import type { CameraSetting, PtzAction, StreamCamera, StreamServer } from "../streams";
import { createDemoBackend, type DemoBackend, RESTART_MS } from "./backend";
import type { DemoCamera } from "./fixtures";
import type { SceneId } from "./scenes";

/** How long a stream restart shows `connecting`. */
export const RECONNECT_MS = 3_000;

const iso = (ms: number): M.Iso => new Date(ms).toISOString();

/** The demo clip (test/fixtures/demo/<clip>.h264) for each scene. */
export const DEMO_CLIPS: Record<SceneId, string> = {
  porch: "front-door",
  driveway: "driveway",
  backyard: "backyard",
  nursery: "nursery",
  garage: "garage",
  living: "living-room",
  shed: "shed",
};

/** How long a new camera list may take to show in the stream server's status. */
export const LIST_WAIT_MS = 2_000;

/** The stream server path every demo source plays on. */
export const DEMO_PATH = "demo";

/** A real stream server client: the `StreamServer` that takes a camera list. */
export type RealStreamServer = StreamServer & Required<Pick<StreamServer, "setCameras">>;

export type DemoStreamsOptions = {
  /** The real stream server. Without it, stream status is simulated and there is no video. */
  server?: RealStreamServer;
  /**
   * The engine's settings, so each camera's saved path and quality
   * (`stream.path.set`, `stream.quality.set`) reach the stream server, also
   * in a later process.
   */
  settings?: () => Promise<M.AppSettings>;
};

/**
 * The demo stream server over a demo backend's world. Pass the engine's demo
 * backend so writes (turning a camera off, a restart) show in stream status.
 */
export function createDemoStreams(backend: DemoBackend = createDemoBackend(), opts: DemoStreamsOptions = {}): StreamServer {
  const world = backend.world;
  const server = opts.server;
  /** Stream restarts (not camera restarts): camera id to when they end. */
  const reconnecting = new Map<M.CameraId, number>();

  const statusOf = (dc: DemoCamera, index: number): M.StreamStatus => {
    const now = world.now();
    const c = dc.camera;
    const s = dc.stream;
    const path = c.path.override ?? s.path;
    const idle = { route: null, codec: null, width: null, height: null, fps: null, kbps: null, viewers: null } as const;
    const lastError = s.lastError ? { ...s.lastError, at: iso(s.lastError.at) } : null;

    if (!c.online) return { camera: c.id, state: "offline", path, ...idle, since: iso(s.since), lastError };
    if (!c.on) return { camera: c.id, state: "off", path, ...idle, since: iso(s.since), lastError: null };

    const restartEnd = world.restartingUntil(c.id);
    const streamEnd = reconnecting.get(c.id);
    if (streamEnd !== undefined && streamEnd <= now) reconnecting.delete(c.id);
    const connectingUntil = Math.max(restartEnd ?? 0, streamEnd !== undefined && streamEnd > now ? streamEnd : 0);
    if (connectingUntil > now) {
      const started = connectingUntil - (restartEnd === connectingUntil ? RESTART_MS : RECONNECT_MS);
      return { camera: c.id, state: "connecting", path, reason: s.reason, ...idle, since: iso(started), lastError: null };
    }
    if (s.state !== "live") return { camera: c.id, state: s.state, path, reason: s.reason, ...idle, since: iso(s.since), lastError };

    const v = s.quality === "sd" && s.sd ? s.sd : s.hd;
    // A gentle, clock-driven wander, different per camera.
    const t = now / 7_000 + index * 1.7;
    const kbps = Math.round(v.kbps * (1 + 0.08 * Math.sin(t)));
    const fps = Math.sin(t * 2.3) > 0.85 ? v.fps - 1 : v.fps;
    return {
      camera: c.id,
      state: "live",
      talk: c.capabilities.includes("talk"),
      path,
      reason: s.reason,
      route: s.route,
      codec: s.codec,
      width: v.width,
      height: v.height,
      fps,
      kbps,
      viewers: null,
      since: iso(s.since),
      lastError,
    };
  };

  /**
   * A camera's `demo:` source. `ptz=true` lets the stream server pan it and
   * `settings=` names the settings it takes over the session, both from
   * capabilities, never the model.
   */
  const demoSource = (dc: DemoCamera): string => {
    const caps = dc.camera.capabilities;
    const query: string[] = [];
    if (caps.includes("ptz")) query.push("ptz=true");
    const settings = SESSION_SETTINGS.filter((name) => caps.includes(name) && onSession(backend, name));
    if (settings.length) query.push(`settings=${settings.join(",")}`);
    return `demo:${DEMO_CLIPS[dc.scene]}${query.length ? `?${query.join("&")}` : ""}`;
  };

  /** A demo camera restart removes the producer until the simulated camera returns. */
  let synced: string | null = null;
  let syncing: { key: string; done: Promise<void> } | null = null;
  /** Cameras whose path is pinned in settings (`stream.path.set`), as of the last sync. */
  let pinned = new Set<M.CameraId>();
  const sync = async (real: RealStreamServer): Promise<void> => {
    const prefs = opts.settings ? (await opts.settings()).cameras : {};
    pinned = new Set(Object.keys(prefs).filter((id) => prefs[id]?.path));
    const cameras: StreamCamera[] = world
      .fixtures()
      .cameras.filter((dc) => dc.camera.online && dc.camera.on && world.restartingUntil(dc.camera.id) === null)
      .map((dc) => ({
        id: dc.camera.id,
        source: demoSource(dc),
        // The saved override, else the brand's (the world's) choice; the saved quality, else the world's.
        // A quality set in this process without saving is the host's to keep (keepQuality, src/main/streamd.ts).
        path: prefs[dc.camera.id]?.path ?? dc.camera.path.override ?? dc.stream.path ?? DEMO_PATH,
        quality: prefs[dc.camera.id]?.quality ?? dc.stream.quality,
      }));
    const key = JSON.stringify(cameras);
    // Another list is on its way: let it land, then look at the world again.
    if (syncing && syncing.key !== key) {
      await syncing.done.catch(() => {});
      return sync(real);
    }
    if (key === synced) return;
    // Calls that arrive while the same list is on its way share the one wait.
    if (syncing?.key === key) return syncing.done;
    const done = (async () => {
      await real.setCameras(cameras);
      // The list goes on stdin, so a camera call right away could beat it: wait until status lists them.
      const want = cameras.map((c) => c.id).join("\n");
      const until = Date.now() + LIST_WAIT_MS;
      while (Date.now() < until) {
        if ((await real.status()).map((s) => s.camera).join("\n") === want) {
          // Only an acknowledged list counts; after a timeout the next call tries again.
          synced = key;
          return;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    })().finally(() => {
      if (syncing?.key === key) syncing = null;
    });
    syncing = { key, done };
    return done;
  };

  /** One camera's status with the stream server's numbers, where the world says it streams. */
  const realStatusOf = (dc: DemoCamera, index: number, live: Map<M.CameraId, M.StreamStatus>): M.StreamStatus => {
    const simulated = statusOf(dc, index);
    // Preserve the scenario's connecting and reconnecting states even with real demo clips.
    const r = live.get(dc.camera.id);
    if (simulated.state !== "live") {
      return { ...simulated, viewers: r?.viewers ?? 0 };
    }
    const reason = pinned.has(dc.camera.id) ? "override" : dc.stream.reason;
    if (!r) return { ...simulated, state: "connecting", route: null, codec: null, width: null, height: null, fps: null, kbps: null, viewers: 0, lastError: null };
    return { ...r, talk: simulated.talk, path: r.path ?? simulated.path, ...(reason ? { reason } : {}) };
  };

  const realStatus = async (real: RealStreamServer, camera?: M.CameraId): Promise<M.StreamStatus[]> => {
    await sync(real);
    const live = new Map((await real.status()).map((s) => [s.camera, s]));
    const all = world.fixtures().cameras;
    if (camera === undefined) return all.map((dc, i) => realStatusOf(dc, i, live));
    const index = all.findIndex((dc) => dc.camera.id === camera);
    if (index < 0) throw new BackendError("bad_params", "No demo camera with that id.");
    return [realStatusOf(all[index] as DemoCamera, index, live)];
  };

  const playable = (id: M.CameraId): DemoCamera => {
    const dc = world.camera(id);
    if (!dc.camera.online) throw new BackendError("camera_offline", `${dc.camera.name} is offline.`);
    if (!dc.camera.on) throw new BackendError("camera_offline", `${dc.camera.name} is off.`);
    return dc;
  };

  return {
    status: async (camera) => {
      await world.gate();
      if (server) return realStatus(server, camera);
      const all = world.fixtures().cameras;
      if (camera === undefined) return all.map(statusOf);
      const index = all.findIndex((dc) => dc.camera.id === camera);
      if (index < 0) throw new BackendError("bad_params", "No demo camera with that id.");
      return [statusOf(all[index] as DemoCamera, index)];
    },
    connect: async (camera, offer) => {
      await world.gate();
      playable(camera);
      if (server) {
        await sync(server);
        return server.connect(camera, offer);
      }
      throw new BackendError("stream_error", "Demo video needs the stream server (pnpm streamd).");
    },
    talk: async (camera, _viewer, action) => {
      if (action === "stop") return null;
      playable(camera);
      return { codec: "aac", rate: 16_000 };
    },
    restart: async (camera, cached) => {
      await world.gate();
      const dc = playable(camera);
      if (!cached && dc.stream.reason === "fallback") {
        dc.stream.path = dc.camera.path.preferred;
        dc.stream.reason = "model";
      }
      if (server) {
        // A server that gave up after repeated crashes starts again, as Retry promises.
        await server.revive?.();
        await sync(server);
        return server.restart(camera);
      }
      const until = world.now() + RECONNECT_MS;
      reconnecting.set(camera, until);
      dc.stream.state = "live";
      dc.stream.since = until;
      dc.stream.lastError = null;
    },
    ptz: async (camera: M.CameraId, action: PtzAction) => {
      // The world checks the capability, that the camera is on, and the range, and keeps the position.
      await backend.runAction?.(camera, action);
      if (server?.ptz) {
        await sync(server);
        await server.ptz(camera, action);
      }
    },
    setting: async (camera: M.CameraId, setting: CameraSetting) => {
      await world.gate();
      const dc = world.camera(camera);
      if (!dc.camera.capabilities.includes(setting.name)) {
        throw new BackendError("not_supported", `${dc.camera.name} does not support this.`, { capability: setting.name });
      }
      playable(camera);
      if (server?.setting) {
        await sync(server);
        await server.setting(camera, setting);
      }
      const c = dc.camera.settings;
      switch (setting.name) {
        case "night_vision":
          c.nightVision = setting.value;
          return;
        case "status_light":
          c.statusLight = setting.value;
          return;
        case "flip":
          c.flipped = setting.value;
          return;
        case "logo":
          c.logo = setting.value;
          return;
      }
    },
    setQuality: async (camera, quality) => {
      await world.gate();
      const dc = world.camera(camera);
      if (!dc.camera.capabilities.includes("quality") || (quality === "sd" && !dc.stream.sd)) {
        throw new BackendError("not_supported", `${dc.camera.name} has one quality only.`, { capability: "quality" });
      }
      playable(camera);
      dc.stream.quality = quality;
      if (server) {
        // The quality call switches a running stream; the host also puts it in the camera list.
        await sync(server);
        await server.setQuality(camera, quality).catch((err: unknown) => {
          // A server without live switching (before M2.4) still takes it from the list.
          if (!(err instanceof BackendError && err.code === "not_supported")) throw err;
        });
      }
    },
  };
}
