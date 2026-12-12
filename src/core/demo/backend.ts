/**
 * The demo backend: the `Backend` interface over an in-memory copy of the
 * fixtures. It never opens a socket, so `--demo` works offline. Writes apply
 * to the fixtures: turning a camera off shows Camera off, the siren sounds for
 * SIREN_MS, Pan cameras move, restarts show `connecting` for RESTART_MS, and a
 * new Front door event arrives every LIVE_EVENT_MS while it is watching.
 * See docs/architecture/backends.md (demo).
 *
 * Demo cameras carry the brand they imitate (`wyze`, `rtsp`), but the backend
 * is `demo`, so the engine routes every camera here. The demo stream server
 * (streams.ts) reads the same world, so cameras and stream status agree.
 * `setScenario` rebuilds the fixtures, which undoes every write.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { type Backend, BackendError, type SetupSpec } from "../backend";
import type * as M from "../model";
import { CAPABILITIES } from "../model";
import { demoPan, panHome, registerPan } from "./camera-pan";
import { addDemoRules, demoRuleWriter } from "./camera-rules";
import { createFixtures, type DemoAccount, type DemoCamera, type DemoExtras, type DemoFixtures, DEMO_IDS, findCamera, rng } from "./fixtures";
import { applyScenario, type ReadMode, type ScenarioName } from "./scenario";
import { detectionWriter } from "./camera-detection";
import { createDemoImage } from "./camera-image";
import { demoSettings } from "./settings";
import { registerAlarms } from "./camera-alerts";
import { demoZones, registerZones } from "./camera-zone";
import { demoDoorbell } from "./camera-doorbell";
import { demoStorage } from "./camera-storage";
import { addDemoLights, setDemoLights } from "./camera-lights";
import { DEMO_CLIPS } from "./streams";
import { demoThumbnail } from "./thumbnail";

export const DEMO_BRAND = "demo";

/** The stream paths a demo camera with `stream_path` offers: Wyze's, as the demo imitates Wyze. */
export const DEMO_PATHS: readonly M.StreamPath[] = ["tutk", "webrtc"];

const withOfferedPaths = (c: M.Camera): M.Camera => ({
  ...c,
  path: { ...c.path, offered: c.capabilities.includes("stream_path") ? [...DEMO_PATHS] : [] },
});

/**
 * The camera as its brand would list it: one the scenario streams on no
 * path (Shed in "states") has no preferred path, so `camera.import` and
 * `camera.list` call it not supported, as the wall does.
 */
const withRealPath = (dc: { camera: M.Camera; stream: { state: string } }): M.Camera =>
  dc.stream.state === "unsupported" ? { ...dc.camera, path: { ...dc.camera.path, preferred: null } } : dc.camera;

/** The sign-in code the demo accepts when it asks for one. */
export const DEMO_CODE = "123456";

/** The demo asks for a code when the email has `+code` before the @ (`demo+code@example.com`). */
export const demoWantsCode = (email: string): boolean => /\+code@/i.test(email);

/** The demo's sign-in form: Wyze's four fields, so sign-in screens can be built without Wyze. Any values pass. */
export const DEMO_SETUP: SetupSpec = {
  kind: "account",
  fields: [
    { name: "email", label: "Email", secret: false },
    { name: "password", label: "Password", secret: true },
    { name: "keyId", label: "Key ID", secret: false },
    { name: "apiKey", label: "API Key", secret: true },
  ],
  secondFactor: true,
};

/** The `slow` scenario's delay per read and write. */
export const SLOW_MS = 1_500;
/** How long the siren sounds before it stops by itself, as Wyze's does. */
export const SIREN_MS = 30_000;
/** How long a restart or firmware update shows `connecting`. */
export const RESTART_MS = 10_000;
/** How often Front door records a new event while it is watching. */
export const LIVE_EVENT_MS = 6 * 60_000;
/** Pan and tilt limits and step sizes, in degrees. */
export const PTZ = { pan: 180, tilt: 90, panStep: 10, tiltStep: 5 } as const;

export type DemoBackendOptions = {
  /** Epoch ms; injectable so tests are deterministic. */
  clock?: () => number;
  /** Seeds the invented events. */
  seed?: number;
  scenario?: ScenarioName;
  /** Optional shared camera profile. Keep readable settings, withhold control capabilities. */
  readOnlyCamera?: M.CameraId;
  /** How long each call waits in the `slow` scenario, in ms. */
  slowMs?: number;
  /**
   * The demo clips folder (test/fixtures/demo in a checkout, <resources>/demo
   * packaged: `demoClipsDir` in src/main/streamd.ts). Event clips are
   * `events/<clip>.mp4` in it. Without it, clips answer not_supported.
   */
  clipsDir?: string;
};

/** An event clip in the demo clips folder: `events/<clip>.mp4`. */
export const demoEventClip = (clipsDir: string, scene: keyof typeof DEMO_CLIPS): string => path.join(clipsDir, "events", `${DEMO_CLIPS[scene]}.mp4`);

/** The state the demo backend and the demo stream server share. */
export interface DemoWorld {
  now(): number;
  fixtures(): DemoFixtures;
  /** The camera, or a `bad_params` error. */
  camera(id: M.CameraId): DemoCamera;
  /** Epoch ms a restart ends, while one is running. */
  restartingUntil(id: M.CameraId): number | null;
  /** Waits in the `slow` scenario; call before any read or write. */
  gate(): Promise<void>;
}

/** Everything about a camera the demo knows beyond `Camera`, as plain data. */
export type DemoExtrasView = Omit<DemoExtras, "sirenUntil"> & { siren: boolean };

export interface DemoBackend extends Backend {
  readonly kind: "demo";
  readonly world: DemoWorld;
  scenario(): ScenarioName;
  /** Resets to pristine fixtures, then applies the scenario. */
  setScenario(name: ScenarioName): void;
  account(): DemoAccount;
  /** Siren, pan and tilt and SD card state for one camera. */
  extras(id: M.CameraId): DemoExtrasView;
}

export const isDemoBackend = (b: Backend): b is DemoBackend => (b as Partial<DemoBackend>).kind === "demo" && typeof (b as Partial<DemoBackend>).setScenario === "function";

/** The capability each property write needs. */
export const PROPERTY_CAPABILITY: Record<M.CameraProperty, M.Capability> = {
  name: "rename",
  power: "power",
  motion_detection: "motion_detection",
  notifications: "notifications",
  smoke_alarm: "smoke_alarm",
  co_alarm: "co_alarm",
  night_vision: "night_vision",
  status_light: "status_light",
  flip: "flip",
  spotlight: "spotlight",
  floodlight: "floodlight",
  ptz_tracking: "ptz_tracking",
};

/** The capability each action needs. */
export const ACTION_CAPABILITY: Record<M.CameraAction["kind"], M.Capability> = {
  restart: "restart",
  siren: "siren",
  firmware_update: "firmware",
  ptz_move: "ptz",
  ptz_goto: "ptz",
  ptz_home: "ptz",
  ptz_preset: "ptz_presets",
};

const clone = <T>(v: T): T => structuredClone(v);

const bool = (value: unknown, what: string): boolean => {
  if (typeof value !== "boolean") throw new BackendError("bad_params", `${what} must be true or false.`);
  return value;
};

const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));

export function createDemoBackend(opts: DemoBackendOptions = {}): DemoBackend {
  const now = opts.clock ?? Date.now;
  const seed = opts.seed ?? 42;
  const slowMs = opts.slowMs ?? SLOW_MS;

  let scenario: ScenarioName = opts.scenario ?? "default";
  let fx: DemoFixtures;
  let signedIn: boolean;
  /** Waiting for DEMO_CODE after a sign-in that asked for one. */
  let pending: boolean;
  let keyIdLast4: string | null;
  let since: number | null;
  let reads: ReadMode;
  let restarting: Map<M.CameraId, number>;
  let nextLive: number;
  let liveSeq: number;

  const image = createDemoImage(opts.readOnlyCamera);
  const reset = (name: ScenarioName) => {
    scenario = name;
    fx = createFixtures(now(), seed);
    registerAlarms(fx.cameras);
    registerZones(fx.cameras);
    const effect = applyScenario(fx, name, now());
    addDemoRules(fx);
    for (const { camera } of fx.cameras) if (camera.capabilities.includes("sd_card")) camera.capabilities.push("sd_recording");
    image.reset(fx);
    addDemoLights(fx);
    // Explicit fixture grants. Backyard can read and record without permission to erase.
    for (const id of [DEMO_IDS.driveway, DEMO_IDS.nursery]) findCamera(fx, id)?.camera.capabilities.push("sd_format");
    const shared = opts.readOnlyCamera && findCamera(fx, opts.readOnlyCamera);
    if (shared) shared.camera.capabilities = shared.camera.capabilities.filter((c) => ["quality", "stream_path", "events"].includes(c));
    registerPan(fx.cameras, opts.readOnlyCamera);
    signedIn = effect.signedIn;
    pending = false;
    keyIdLast4 = null;
    since = signedIn ? fx.createdAt : null;
    reads = effect.reads;
    restarting = new Map();
    nextLive = fx.createdAt + LIVE_EVENT_MS;
    liveSeq = 0;
  };
  reset(scenario);

  const requireSignedIn = () => {
    if (pending) throw new BackendError("needs_verification", "Finish signing in to the demo account: enter the code.", { brand: DEMO_BRAND });
    if (!signedIn) throw new BackendError("not_signed_in", "Not signed in to the demo account.", { brand: DEMO_BRAND });
  };

  const cam = (id: M.CameraId): DemoCamera => {
    const dc = findCamera(fx, id);
    if (!dc) throw new BackendError("bad_params", "No demo camera with that id.");
    return dc;
  };

  const restartingUntil = (id: M.CameraId): number | null => {
    const until = restarting.get(id);
    if (until === undefined) return null;
    if (until > now()) return until;
    restarting.delete(id);
    return null;
  };

  const gate = async () => {
    if (reads === "slow") await new Promise((r) => setTimeout(r, slowMs));
  };

  const world: DemoWorld = { now, fixtures: () => fx, camera: cam, restartingUntil, gate };

  /** Adds the Front door events that would have arrived since the last read. */
  const catchUp = () => {
    const door = findCamera(fx, DEMO_IDS.frontDoor);
    while (nextLive <= now()) {
      const at = nextLive;
      nextLive += LIVE_EVENT_MS;
      if (!door || !door.camera.online || !door.camera.on || door.camera.settings.motionDetection === false) continue;
      liveSeq += 1;
      const r = rng(seed + liveSeq);
      const type: M.EventType = r() < 0.6 ? "motion" : "person";
      fx.events.unshift({ id: `demo-ev-live-${liveSeq}`, camera: door.camera.id, at: new Date(at).toISOString(), type, durationSec: 10 + Math.floor(r() * 20), hasClip: true });
      door.camera.thumbnailAt = new Date(at).toISOString();
    }
  };

  const requireCapability = (dc: DemoCamera, capability: M.Capability) => {
    if (!dc.camera.capabilities.includes(capability)) {
      throw new BackendError("not_supported", `${dc.camera.name} does not support this.`, { capability });
    }
  };

  const requireReachable = (dc: DemoCamera, needsOn = true) => {
    if (!dc.camera.online) throw new BackendError("camera_offline", `${dc.camera.name} is offline.`);
    if (needsOn && !dc.camera.on) throw new BackendError("camera_offline", `${dc.camera.name} is off.`);
  };

  const startRestart = (dc: DemoCamera) => {
    const until = now() + RESTART_MS;
    restarting.set(dc.camera.id, until);
    dc.stream.since = until;
    dc.stream.state = "live";
    dc.stream.lastError = null;
  };

  const setProperty = async (id: M.CameraId, prop: M.CameraProperty, value: unknown): Promise<void> => {
    await gate();
    requireSignedIn();
    const dc = cam(id);
    const capability = PROPERTY_CAPABILITY[prop];
    if (!capability) throw new BackendError("bad_params", "Unknown camera setting.");
    requireCapability(dc, capability);
    const c = dc.camera;
    if (prop === "name") {
      const name = typeof value === "string" ? value.trim() : "";
      if (!name || name.length > 64) throw new BackendError("bad_params", "A camera name is 1 to 64 characters.");
      c.name = name;
      return;
    }
    requireReachable(dc, prop === "power" ? false : true);
    switch (prop) {
      case "power": {
        const on = bool(value, "Power");
        if (on !== c.on) {
          c.on = on;
          // A camera that turns off stops its siren too.
          if (!on) dc.extras.sirenUntil = null;
          dc.stream.since = now();
          dc.stream.state = "live";
          dc.stream.lastError = null;
        }
        return;
      }
      case "motion_detection":
        c.settings.motionDetection = bool(value, "Motion detection");
        return;
      case "smoke_alarm":
        c.settings.smokeAlarm = bool(value, "Smoke alarm sound");
        return;
      case "co_alarm":
        c.settings.coAlarm = bool(value, "CO alarm sound");
        return;
      case "notifications":
        c.settings.notifications = bool(value, "Notifications");
        return;
      case "night_vision":
        if (value !== "auto" && value !== "on" && value !== "off") throw new BackendError("bad_params", "Night vision is auto, on or off.");
        c.settings.nightVision = value;
        return;
      case "status_light":
        c.settings.statusLight = bool(value, "Status light");
        return;
      case "flip":
        c.settings.flipped = bool(value, "Flip");
        return;
      case "spotlight":
        c.settings.spotlight = bool(value, "Spotlight");
        return;
      case "floodlight":
        c.settings.floodlight = bool(value, "Floodlight");
        return;
      case "ptz_tracking":
        dc.extras.tracking = bool(value, "Motion tracking");
        return;
    }
  };

  const runAction = async (id: M.CameraId, action: M.CameraAction): Promise<void> => {
    await gate();
    requireSignedIn();
    const dc = cam(id);
    const capability = ACTION_CAPABILITY[action.kind];
    if (!capability) throw new BackendError("bad_params", "Unknown camera action.");
    requireCapability(dc, capability);
    requireReachable(dc);
    const ex = dc.extras;
    switch (action.kind) {
      case "restart":
        startRestart(dc);
        return;
      case "siren":
        ex.sirenUntil = action.on ? now() + SIREN_MS : null;
        return;
      case "firmware_update":
        if (ex.latestFirmware && ex.latestFirmware !== dc.camera.firmware) {
          dc.camera.firmware = ex.latestFirmware;
          startRestart(dc);
        }
        return;
      case "ptz_move": {
        const pos = ex.ptz ?? { pan: 0, tilt: 0 };
        const steps = Number.isInteger(action.steps) && action.steps > 0 ? action.steps : 1;
        const dPan = action.direction === "left" ? -1 : action.direction === "right" ? 1 : 0;
        const dTilt = action.direction === "down" ? -1 : action.direction === "up" ? 1 : 0;
        ex.ptz = { pan: clamp(pos.pan + dPan * steps * PTZ.panStep, PTZ.pan), tilt: clamp(pos.tilt + dTilt * steps * PTZ.tiltStep, PTZ.tilt) };
        return;
      }
      case "ptz_goto":
        if (!Number.isFinite(action.pan) || !Number.isFinite(action.tilt) || Math.abs(action.pan) > PTZ.pan || Math.abs(action.tilt) > PTZ.tilt) {
          throw new BackendError("bad_params", `Pan is -${PTZ.pan} to ${PTZ.pan} degrees and tilt -${PTZ.tilt} to ${PTZ.tilt}.`);
        }
        ex.ptz = { pan: action.pan, tilt: action.tilt };
        return;
      case "ptz_home":
        ex.ptz = panHome(dc);
        return;
      case "ptz_preset": {
        const preset = ex.presets.find((p) => p.name.toLowerCase() === action.preset.trim().toLowerCase());
        if (!preset) throw new BackendError("bad_params", `${dc.camera.name} has no preset "${action.preset}".`);
        ex.ptz = { pan: preset.pan, tilt: preset.tilt };
        return;
      }
    }
  };

  const findEvent = (id: M.EventId): M.CameraEvent => {
    const ev = fx.events.find((e) => e.id === id);
    if (!ev) throw new BackendError("bad_params", "No demo event with that id.");
    return ev;
  };

  const pan = demoPan(world, requireSignedIn, opts.readOnlyCamera);
  const zones = demoZones(world, requireSignedIn);
  const doorbell = demoDoorbell(world, requireSignedIn);
  const storage = demoStorage(world, requireSignedIn, opts.readOnlyCamera);
  const backend: DemoBackend = {
    kind: "demo",
    brand: DEMO_BRAND,
    label: "Demo",
    setup: DEMO_SETUP,
    // Demo implements every method, so it can declare every capability.
    capabilities: CAPABILITIES,
    world,

    scenario: () => scenario,
    setScenario: reset,
    account: () => clone(fx.account),
    extras: (id) => {
      const { sirenUntil, ...rest } = cam(id).extras;
      return clone({ ...rest, siren: sirenUntil !== null && sirenUntil > now() });
    },

    // Any values pass (auth.login.start checks every field is there); an email with +code asks for DEMO_CODE first.
    login: async (fields) => {
      storage.invalidate();
      const email = fields.email ?? "";
      signedIn = false;
      since = null;
      keyIdLast4 = fields.keyId ? fields.keyId.slice(-4) : null;
      if (demoWantsCode(email)) {
        pending = true;
        return { state: "needs_verification", hint: "Enter the code from your authenticator app.", offered: ["totp"] };
      }
      pending = false;
      signedIn = true;
      since = now();
      return { state: "signed_in" };
    },
    verify: async (code) => {
      if (!pending) throw new BackendError("bad_params", "No demo sign-in is waiting for a code.");
      if (code !== DEMO_CODE) throw new BackendError("brand_error", "That code is not right. Check it and try again.", { brand: DEMO_BRAND });
      pending = false;
      signedIn = true;
      since = now();
    },
    logout: async () => {
      storage.invalidate();
      signedIn = false;
      pending = false;
      keyIdLast4 = null;
      since = null;
    },
    status: async () => ({
      brand: DEMO_BRAND,
      signedIn,
      pending,
      account: signedIn ? fx.account.email : null,
      keyIdLast4: signedIn ? keyIdLast4 : null,
      since: since === null ? null : new Date(since).toISOString(),
      storage: "memory",
    }),
    cameras: async () => {
      await gate();
      requireSignedIn();
      catchUp();
      return clone(fx.cameras.map((dc) => {
        const camera = withOfferedPaths(withRealPath(dc));
        // A shared profile may read storage without enabling any internal card actions.
        if (camera.id === opts.readOnlyCamera && dc.extras.sd) camera.capabilities = [...camera.capabilities, "sd_card"];
        return camera;
      }));
    },
    sources: async () => {
      requireSignedIn();
      // Demo sources name the bundled clip; they carry no credentials.
      // A camera the scenario streams on no path (Shed in "states") has no source, as a brand would give none.
      return fx.cameras.filter((dc) => dc.stream.state !== "unsupported").map((dc) => ({ camera: dc.camera.id, url: `demo://${dc.scene}`, path: dc.stream.path }));
    },
    // The same clip on any path the camera offers (the engine's fallback and pins); null otherwise.
    streamSource: async (camera, path) => {
      requireSignedIn();
      const dc = fx.cameras.find((c) => c.camera.id === camera);
      if (!dc || dc.stream.state === "unsupported" || !withOfferedPaths(dc.camera).path.offered?.includes(path)) return null;
      return { camera, url: `demo://${dc.scene}`, path };
    },

    settings: {
      ...demoSettings(world, requireSignedIn, opts.readOnlyCamera, (id) => image.fields(world, backend, id)),
      pan: pan.read,
      zone: zones.read,
      storage: storage.storage,
      doorbell: doorbell.read,
    },
    setPan: pan.write,
    setDetectionZone: zones.write,
    setRules: demoRuleWriter(world, requireSignedIn),
    setSdRecording: storage.setSdRecording,
    setDoorbell: doorbell.write,
    setImage: async (id, update) => {
      await gate();
      requireSignedIn();
      image.write(world, backend, id, update);
    },
    setLightPolicy: async (id, policy, expected, assertCurrent) => {
      const dc = cam(id);
      await gate();
      requireSignedIn();
      assertCurrent();
      if (cam(id) !== dc) throw new BackendError("bad_params", "The camera changed.");
      requireCapability(dc, "light_policy");
      requireReachable(dc);
      setDemoLights(dc.camera, policy, expected);
    },
    formatSd: storage.formatSd,
    setProperty,
    setDetection: detectionWriter(world, requireSignedIn),
    runAction,

    events: async (query) => {
      await gate();
      requireSignedIn();
      catchUp();
      const withEvents = new Set(fx.cameras.filter((dc) => dc.camera.capabilities.includes("events")).map((dc) => dc.camera.id));
      const cameras = query.cameras ? new Set(query.cameras) : null;
      const types = query.types ? new Set(query.types) : null;
      const out = fx.events.filter((e) => withEvents.has(e.camera) && (!cameras || cameras.has(e.camera)) && (!types || types.has(e.type)) && (!query.since || e.at >= query.since) && (!query.before || e.at < query.before));
      return clone(query.limit !== undefined ? out.slice(0, Math.max(0, query.limit)) : out);
    },
    // Thumbnails: the camera's scene as a small PNG. Clips: the scene's short MP4 from the demo clips folder.
    eventMedia: async (id, kind) => {
      await gate();
      requireSignedIn();
      const ev = findEvent(id);
      const dc = cam(ev.camera);
      if (kind === "thumbnail") {
        const { data, mimeType } = demoThumbnail(dc.scene, dc.camera.settings.nightVision === "on", Date.parse(ev.at));
        return { data, mimeType };
      }
      if (!ev.hasClip) throw new BackendError("bad_params", "That event has no clip.");
      if (!opts.clipsDir) throw new BackendError("not_supported", "The demo clips folder is not set, so demo events have no clips.", { capability: "event_clips" });
      const file = demoEventClip(opts.clipsDir, dc.scene);
      const data = await readFile(file).catch(() => {
        throw new BackendError("not_supported", "The demo event clips are missing. Run pnpm demo:clips --events.", { capability: "event_clips" });
      });
      return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mimeType: "video/mp4" };
    },
    // camera.snapshot's fallback: the scene as a small PNG, dated by the camera's latest event (none without one).
    thumbnail: async (id) => {
      await gate();
      requireSignedIn();
      const dc = cam(id);
      if (!dc.camera.thumbnailAt) return null;
      return demoThumbnail(dc.scene, dc.camera.settings.nightVision === "on", Date.parse(dc.camera.thumbnailAt));
    },
    deleteEvents: async (ids) => {
      await gate();
      requireSignedIn();
      for (const id of ids) findEvent(id);
      const drop = new Set(ids);
      fx.events = fx.events.filter((e) => !drop.has(e.id));
    },
    accountInfo: async () => {
      await gate();
      requireSignedIn();
      return { email: fx.account.email, name: fx.account.name, plan: null };
    },
  };
  return backend;
}
