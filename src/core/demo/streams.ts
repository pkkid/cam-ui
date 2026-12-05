/**
 * The demo stream server: a `StreamServer` that reports a believable
 * `StreamStatus` for each demo camera from the same world the demo backend
 * keeps, so cameras and stream status always agree. A camera that is offline
 * shows `offline`, one that is off shows `off`, a restart shows `connecting`
 * until it is done, and a live stream reports its path, route, codec,
 * resolution for the chosen quality, and an fps and kbps that wander a little
 * with the clock.
 *
 * There is no video yet: `connect` answers `stream_error` until the demo clips
 * and the real stream server land (M2).
 */

import { BackendError } from "../backend";
import type * as M from "../model";
import type { StreamServer } from "../streams";
import { createDemoBackend, type DemoBackend, RESTART_MS } from "./backend";
import type { DemoCamera } from "./fixtures";

/** How long a stream restart shows `connecting`. */
export const RECONNECT_MS = 3_000;

const iso = (ms: number): M.Iso => new Date(ms).toISOString();

/**
 * The demo stream server over a demo backend's world. Pass the engine's demo
 * backend so writes (turning a camera off, a restart) show in stream status.
 */
export function createDemoStreams(backend: DemoBackend = createDemoBackend()): StreamServer {
  const world = backend.world;
  /** Stream restarts (not camera restarts): camera id to when they end. */
  const reconnecting = new Map<M.CameraId, number>();

  const statusOf = (dc: DemoCamera, index: number): M.StreamStatus => {
    const now = world.now();
    const c = dc.camera;
    const s = dc.stream;
    const path = c.path.override ?? s.path;
    const idle = { route: null, codec: null, width: null, height: null, fps: null, kbps: null } as const;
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
      path,
      reason: s.reason,
      route: s.route,
      codec: s.codec,
      width: v.width,
      height: v.height,
      fps,
      kbps,
      since: iso(s.since),
      lastError,
    };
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
      const all = world.fixtures().cameras;
      if (camera === undefined) return all.map(statusOf);
      const index = all.findIndex((dc) => dc.camera.id === camera);
      if (index < 0) throw new BackendError("bad_params", "No demo camera with that id.");
      return [statusOf(all[index] as DemoCamera, index)];
    },
    connect: async (camera) => {
      await world.gate();
      playable(camera);
      throw new BackendError("stream_error", "Demo video comes with the stream server in a later milestone.");
    },
    restart: async (camera) => {
      await world.gate();
      const dc = playable(camera);
      const until = world.now() + RECONNECT_MS;
      reconnecting.set(camera, until);
      dc.stream.state = "live";
      dc.stream.since = until;
      dc.stream.lastError = null;
    },
    setQuality: async (camera, quality) => {
      await world.gate();
      const dc = world.camera(camera);
      if (!dc.camera.capabilities.includes("quality") || (quality === "sd" && !dc.stream.sd)) {
        throw new BackendError("not_supported", `${dc.camera.name} has one quality only.`, { capability: "quality" });
      }
      playable(camera);
      dc.stream.quality = quality;
    },
  };
}
