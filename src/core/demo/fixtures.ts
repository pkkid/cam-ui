/**
 * The demo's invented world: the account, the seven cameras from
 * docs/architecture/backends.md (six imitating Wyze models, plus the
 * video-only "Shed" RTSP camera), what each camera's stream looks like, the
 * extras the model has no field for (siren, pan and tilt, SD card)
 * and a few days of events.
 *
 * Everything is invented. Camera ids use locally administered MACs (02:DE:...)
 * and addresses are from the documentation range 192.0.2.0/24, so nothing
 * here is a real camera, network or person. `createFixtures` is pure in its
 * clock and seed, so tests are deterministic.
 */

import type { Camera, CameraEvent, CameraId, EventType, Iso, Quality, StreamErrorCode, StreamPath, StreamRoute } from "../model";
import type { DetectionFields } from "../settings-groups/camera-detection";
import { addDetection } from "./camera-detection";
import type { SceneId } from "./scenes";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** How many days of events the demo starts with. */
export const EVENT_DAYS = 3;

export type DemoAccount = { email: string; name: string };

/** One stream variant: what the stream server reports while it plays. */
export type DemoVariant = { width: number; height: number; fps: number; kbps: number };

/**
 * What the demo stream server knows about a camera's stream. The state it
 * reports comes from the camera first (offline, off), then from here.
 */
export type DemoStream = {
  /** While the camera is online and on. */
  state: "live" | "connecting" | "reconnecting" | "needs_cloud" | "unsupported";
  path: StreamPath | null;
  reason: "model" | "fallback";
  route: StreamRoute;
  codec: "h264" | "h265";
  quality: Quality;
  hd: DemoVariant;
  /** Null when the source has one quality only. */
  sd: DemoVariant | null;
  /** When the current state began (also when the camera went offline or off). */
  since: number;
  lastError: { code: StreamErrorCode; message: string; at: number } | null;
};

export type DemoPreset = { name: string; pan: number; tilt: number };

/** State the model has no field for, per camera. Null where the camera lacks the capability. */
export type DemoExtras = {
  /** Epoch ms the siren stops; null when silent. */
  sirenUntil: number | null;
  doorbell?: { installed: "mechanical" | "digital"; chimeOn: boolean; ringNotifications: boolean };
  /** Degrees, for `ptz`. */
  ptz: { pan: number; tilt: number } | null;
  presets: DemoPreset[];
  tracking: boolean | null;
  sd: { totalMb: number; freeMb: number } | null;
  /** The firmware `firmware_update` installs; equal to the camera's when up to date. */
  latestFirmware: string | null;
};

export type DemoCamera = {
  camera: Camera;
  detection?: DetectionFields;
  scene: SceneId;
  stream: DemoStream;
  extras: DemoExtras;
  /** Typical events for this camera, weighted; empty for none. */
  activity: { perDay: number; types: [EventType, number][] };
};

export type DemoFixtures = {
  account: DemoAccount;
  cameras: DemoCamera[];
  /** Newest first. */
  events: CameraEvent[];
  /** Epoch ms the fixtures were built at. */
  createdAt: number;
};

export const DEMO_ACCOUNT: DemoAccount = { email: "demo@example.com", name: "Demo Household" };

/** A demo camera id from a short invented MAC suffix. */
const wyzeId = (n: number) => `wyze:02DE000000${n.toString(16).toUpperCase().padStart(2, "0")}`;

/** The demo camera ids, by name, for tests and scenarios. */
export const DEMO_IDS = {
  frontDoor: wyzeId(1),
  driveway: wyzeId(2),
  backyard: wyzeId(3),
  nursery: wyzeId(4),
  garage: wyzeId(5),
  livingRoom: wyzeId(6),
  shed: "rtsp:shed",
} as const;

/** The demo clips' sizes and rate (test/fixtures/demo: 720p HD, 360p SD, 15 fps), so the simulated fallback matches real demo video. */
const HD: DemoVariant = { width: 1280, height: 720, fps: 15, kbps: 900 };
const SD: DemoVariant = { width: 640, height: 360, fps: 15, kbps: 280 };

const noExtras = (): DemoExtras => ({ sirenUntil: null, ptz: null, presets: [], tracking: null, sd: null, latestFirmware: null });

/** A small seeded generator in [0, 1), as the mockups use. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Builds pristine fixtures for a clock and seed. */
export function createFixtures(now: number, seed = 42): DemoFixtures {
  const iso = (ms: number): Iso => new Date(ms).toISOString();
  const live = (over: Partial<DemoStream> = {}): DemoStream => ({
    state: "live",
    path: "tutk",
    reason: "model",
    route: "lan",
    codec: "h264",
    quality: "hd",
    hd: HD,
    sd: SD,
    since: now - 3 * HOUR - 12 * MIN,
    lastError: null,
    ...over,
  });

  const cameras: DemoCamera[] = [
    {
      camera: {
        id: DEMO_IDS.frontDoor,
        brand: "wyze",
        name: "Front door",
        model: "HL_DB2",
        modelName: "Video Doorbell v2",
        firmware: "1.0.42.12",
        online: true,
        on: true,
        lanIp: "192.0.2.21",
        signalDbm: -58,
        guidance: { app: "Wyze app", topics: ["firmware_updates", "sharing", "reset_services"], doorbell: ["calls", "quick_responses"] },
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "restart", "firmware", "motion_detection", "notifications", "chime", "ring_notifications", "night_vision", "status_light", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: true, nightVision: "auto", statusLight: true, flipped: null, spotlight: null, floodlight: null },
        path: { preferred: "tutk", override: null },
        thumbnailAt: null,
      },
      scene: "porch",
      stream: live({ hd: { ...HD, kbps: 950 } }),
      extras: { ...noExtras(), latestFirmware: "1.0.42.12", doorbell: { installed: "mechanical", chimeOn: true, ringNotifications: true } },
      activity: { perDay: 22, types: [["motion", 10], ["person", 6], ["package", 2], ["sound", 2], ["other", 1]] },
    },
    {
      camera: {
        id: DEMO_IDS.driveway,
        brand: "wyze",
        name: "Driveway",
        model: "HL_CAM4",
        modelName: "Cam v4",
        firmware: "4.52.9.4188",
        online: true,
        on: true,
        lanIp: "192.0.2.22",
        signalDbm: -64,
        guidance: { app: "Wyze app", topics: ["firmware_updates", "sharing", "access_history", "reset_services", "sync_time"] },
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "power", "restart", "firmware", "motion_detection", "notifications", "night_vision", "status_light", "flip", "logo", "spotlight", "siren", "sd_card", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: true, nightVision: "auto", statusLight: true, flipped: false, logo: true, spotlight: false, floodlight: null },
        path: { preferred: "tutk", override: null },
        thumbnailAt: null,
      },
      scene: "driveway",
      // Two LAN failures moved this camera to WebRTC. ICE still finds it locally.
      stream: live({
        path: "webrtc",
        reason: "fallback",
        hd: { ...HD, kbps: 1050 },
        since: now - 52 * MIN,
        lastError: { code: "timeout", message: "TUTK did not answer twice. Using WebRTC.", at: now - 52 * MIN },
      }),
      extras: { ...noExtras(), sd: { totalMb: 128_000, freeMb: 41_300 }, latestFirmware: "4.52.9.4188" },
      activity: { perDay: 9, types: [["vehicle", 5], ["person", 3], ["motion", 2]] },
    },
    {
      camera: {
        id: DEMO_IDS.backyard,
        brand: "wyze",
        name: "Backyard",
        model: "WYZE_CAKP2JFUS",
        // With the Floodlight accessory, as the Wyze Cam Floodlight is, so `floodlight` has a demo camera.
        modelName: "Cam v3",
        firmware: "4.36.11.8391",
        online: true,
        on: true,
        lanIp: "192.0.2.23",
        signalDbm: -69,
        guidance: { app: "Wyze app", topics: ["firmware_updates", "sharing", "reset_services", "rtsp", "sync_time"] },
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "power", "restart", "firmware", "motion_detection", "notifications", "night_vision", "status_light", "flip", "floodlight", "siren", "sd_card", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: false, nightVision: "on", statusLight: false, flipped: false, spotlight: null, floodlight: false },
        path: { preferred: "tutk", override: null },
        thumbnailAt: null,
      },
      scene: "backyard",
      stream: live({ hd: { ...HD, kbps: 1100 } }),
      extras: { ...noExtras(), sd: { totalMb: 64_000, freeMb: 12_800 }, latestFirmware: "4.36.11.8391" },
      activity: { perDay: 6, types: [["motion", 4], ["pet", 3], ["sound", 1]] },
    },
    {
      camera: {
        id: DEMO_IDS.nursery,
        brand: "wyze",
        name: "Nursery",
        model: "HL_PAN3",
        modelName: "Cam Pan v3",
        firmware: "4.50.4.6120",
        online: true,
        on: true,
        lanIp: "192.0.2.24",
        signalDbm: -51,
        guidance: { app: "Wyze app", topics: ["firmware_updates", "sharing", "reset_services", "rtsp"] },
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "power", "restart", "firmware", "motion_detection", "notifications", "night_vision", "status_light", "flip", "siren", "ptz", "ptz_presets", "ptz_tracking", "sd_card", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: true, nightVision: "auto", statusLight: false, flipped: false, spotlight: null, floodlight: null },
        path: { preferred: "tutk", override: null },
        thumbnailAt: null,
      },
      scene: "nursery",
      stream: live(),
      extras: {
        ...noExtras(),
        ptz: { pan: 0, tilt: 0 },
        presets: [
          { name: "Crib", pan: 0, tilt: -10 },
          { name: "Door", pan: 120, tilt: 0 },
          { name: "Window", pan: -95, tilt: 5 },
        ],
        tracking: false,
        sd: { totalMb: 32_000, freeMb: 30_100 },
        // An update is waiting, so the firmware flow has a demo camera.
        latestFirmware: "4.50.6.6402",
      },
      activity: { perDay: 5, types: [["sound", 4], ["motion", 2]] },
    },
    {
      camera: {
        id: DEMO_IDS.garage,
        brand: "wyze",
        name: "Garage",
        model: "HL_CAM3P",
        modelName: "Cam v3 Pro",
        firmware: "4.58.2.3110",
        online: false,
        on: true,
        lanIp: "192.0.2.25",
        signalDbm: -78,
        guidance: { app: "Wyze app", topics: ["firmware_updates", "sharing", "reset_services"] },
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "power", "restart", "firmware", "motion_detection", "notifications", "night_vision", "status_light", "flip", "spotlight", "siren", "sd_card", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: true, nightVision: "auto", statusLight: true, flipped: false, spotlight: false, floodlight: null },
        path: { preferred: "tutk", override: null },
        thumbnailAt: null,
      },
      scene: "garage",
      // Went offline two hours ago (the wall says "Last seen 2h ago"), with the timeout a real camera reports.
      stream: live({ hd: { ...HD, kbps: 1050 }, since: now - 2 * HOUR, lastError: { code: "timeout", message: "The stream failed.", at: now - 2 * HOUR } }),
      extras: { ...noExtras(), sd: { totalMb: 128_000, freeMb: 96_000 }, latestFirmware: "4.58.2.3110" },
      activity: { perDay: 4, types: [["motion", 3], ["vehicle", 1]] },
    },
    {
      camera: {
        id: DEMO_IDS.livingRoom,
        brand: "wyze",
        name: "Living room",
        model: "GW_GC1",
        modelName: "Cam OG",
        firmware: "1.0.38.2210",
        online: true,
        on: false,
        lanIp: "192.0.2.26",
        signalDbm: -55,
        capabilities: ["quality", "talk", "snapshot", "stream_path", "rename", "power", "restart", "firmware", "motion_detection", "notifications", "night_vision", "status_light", "flip", "spotlight", "sd_card", "events", "event_clips", "event_delete"],
        settings: { motionDetection: true, notifications: false, nightVision: "auto", statusLight: true, flipped: false, spotlight: false, floodlight: null },
        path: { preferred: "webrtc", override: null },
        thumbnailAt: null,
      },
      scene: "living",
      // Turned off forty minutes ago (the wall says "Turned off 40m ago").
      stream: live({ path: "webrtc", since: now - 40 * MIN }),
      extras: { ...noExtras(), sd: { totalMb: 32_000, freeMb: 22_400 }, latestFirmware: "1.0.38.2210" },
      activity: { perDay: 7, types: [["motion", 3], ["person", 2], ["pet", 3], ["sound", 1]] },
    },
    {
      camera: {
        id: DEMO_IDS.shed,
        brand: "rtsp",
        name: "Shed",
        model: "rtsp",
        modelName: "Generic RTSP",
        firmware: null,
        online: true,
        on: true,
        lanIp: "192.0.2.40",
        signalDbm: null,
        // Video only: no extras, so every capability-gated command answers not_supported.
        capabilities: [],
        settings: { motionDetection: null, notifications: null, nightVision: null, statusLight: null, flipped: null, spotlight: null, floodlight: null },
        path: { preferred: "rtsp", override: null },
        thumbnailAt: null,
      },
      scene: "shed",
      stream: live({ path: "rtsp", codec: "h265", hd: { width: 1280, height: 720, fps: 15, kbps: 900 }, sd: null, since: now - 2 * DAY - 5 * HOUR }),
      extras: noExtras(),
      activity: { perDay: 0, types: [] },
    },
  ];

  cameras.forEach(addDetection);
  const events = createEvents(cameras, now, seed);
  for (const dc of cameras) {
    const latest = events.find((e) => e.camera === dc.camera.id);
    dc.camera.thumbnailAt = latest ? latest.at : null;
  }
  return { account: { ...DEMO_ACCOUNT }, cameras, events, createdAt: now };

  function createEvents(list: DemoCamera[], at: number, s: number): CameraEvent[] {
    const out: CameraEvent[] = [];
    const r = rng(s);
    const start = at - EVENT_DAYS * DAY;
    for (const dc of list) {
      if (!dc.camera.capabilities.includes("events") || dc.activity.perDay === 0) continue;
      // Nothing is recorded while a camera is offline or off.
      const end = dc.camera.online && dc.camera.on ? at - 2 * MIN : dc.stream.since - 5 * MIN;
      const count = Math.round(dc.activity.perDay * ((end - start) / DAY));
      const total = dc.activity.types.reduce((a, [, w]) => a + w, 0);
      for (let i = 0; i < count; i++) {
        const t = Math.floor(start + r() * (end - start));
        let pick = r() * total;
        let type: EventType = dc.activity.types[0]?.[0] ?? "motion";
        for (const [name, w] of dc.activity.types) {
          pick -= w;
          if (pick <= 0) {
            type = name;
            break;
          }
        }
        out.push({ id: "", camera: dc.camera.id, at: iso(t - (t % 1000)), type, durationSec: 8 + Math.floor(r() * 40), hasClip: r() > 0.08 });
      }
    }
    out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.camera.localeCompare(b.camera)));
    out.forEach((e, i) => {
      e.id = `demo-ev-${String(out.length - i).padStart(4, "0")}`;
    });
    return out;
  }
}

/** The camera whose id is given, or undefined. */
export const findCamera = (fx: DemoFixtures, id: CameraId): DemoCamera | undefined => fx.cameras.find((c) => c.camera.id === id);
