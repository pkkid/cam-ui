/**
 * What a wall tile shows for a camera, from its state (docs/ux/overview.md#camera-states,
 * docs/design/design-system.md, Camera state). Pure, so it is tested in node.
 *
 * The state comes from `stream.status` (polled every 2s) when it reports
 * the camera, else from `camera.list`. Motion is the 30 seconds after the
 * camera's latest motion or person event from `event.list` (`lib/events.ts`):
 * the wall and the Camera view apply it with `withMotion` (Camera through
 * `lookWithEvents`). `tileLook` alone falls back to the camera's `thumbnailAt`.
 */
import type { CameraLook } from "~/components/ui/status";
import { formatRelative } from "../../../../core/format";
import type { CameraId, CameraState, CameraView, EventType, EventView, Iso, StreamPath, StreamRoute, StreamStatus } from "../../../../core/model";
import { latestByCamera } from "~/lib/events";

/** How long "Motion" shows after an event. */
export const MOTION_MS = 30_000;

/** What a supported camera without a complete stream source shows (as `camera.import` words it). */
export const MISSING_DETAILS = "Missing connection details";

/** The glyph a watermark uses: `offline` CloudOff, `off` VideoOff, `cloud` CloudCog, `unsupported` Ban. */
export type WatermarkIcon = "offline" | "off" | "cloud" | "unsupported";

export type TileLook = {
  state: CameraState;
  /** The dot and word (`CameraStatus`): the state, or `motion`. */
  look: CameraLook;
  /** "Motion" beside the name, the dot in the warning colour. */
  motion: boolean;
  /** The picture: playing, the last frame at 40% under a word, or none (a watermark instead). */
  picture: "live" | "dim" | "none";
  /** The word over a dimmed picture ("Connecting…", "Reconnecting…"). */
  overlay: string | null;
  /**
   * The centred watermark for states without a picture. `reason`: why an
   * offline camera failed, in fixed words (`offlineReason`), smaller under
   * the detail; never brand text, an address or a key.
   */
  watermark: { icon: WatermarkIcon; title: string; detail: string | null; reason?: string | null } | null;
  /** The one button under a watermark: Retry (offline) or Turn on (off). */
  action: "retry" | "turn_on" | null;
  /**
   * Offline only, where the camera offers the cloud path and is not on it:
   * pin it there (`stream.path.set`, a write). The Camera view's control bar
   * shows it as **Try Wyze cloud** (`tryPathLabel`).
   */
  tryPath?: { camera: CameraId; path: StreamPath } | null;
  /** The tile's accessible name: "Front door, live". */
  label: string;
};

/** Fixed words for each `lastError` (docs/ux/overview.md#camera-states); the engine's message is never shown. */
export const OFFLINE_REASONS = {
  timeout: "The camera did not answer on your network.",
  auth: "The camera did not accept its connection keys.",
  stale_ip: "LAN connection timed out. The camera address is unchanged.",
  media_probe: "Camera answered, but the media stream did not start.",
  video_stopped: "The camera stopped sending video.",
  gave_up: "The stream server stopped after repeated crashes.",
  camera_offline: "The camera stopped answering.",
  stream_error: "The stream could not start.",
} as const;

/** Why an offline camera failed, from its stream's `lastError` code and cause; null with no error. */
export function offlineReason(error: StreamStatus["lastError"] | undefined): string | null {
  if (!error) return null;
  if (error.cause) return OFFLINE_REASONS[error.cause];
  switch (error.code) {
    case "timeout":
    case "auth":
    case "camera_offline":
      return OFFLINE_REASONS[error.code];
    default:
      return OFFLINE_REASONS.stream_error;
  }
}

/** While Retry runs, an offline camera shows Connecting at once, before the stream server says so. */
export function retryingLook(look: TileLook, name: string): TileLook {
  if (look.action !== "retry") return look;
  return { ...look, state: "connecting", look: "connecting", picture: "dim", overlay: "Connecting…", watermark: null, action: null, tryPath: null, label: `${name}, connecting` };
}

/** The camera's state: the stream server's when it reports the camera, else the camera list's. */
export const stateOf = (camera: CameraView, stream: StreamStatus | undefined): CameraState => stream?.state ?? camera.state;

/** The event types that count as Motion on a tile. */
export const MOTION_TYPES: readonly EventType[] = ["motion", "person"];

/** Each camera's latest motion or person event time, from `event.list`. */
export function motionTimes(events: readonly EventView[]): Map<CameraId, Iso> {
  return new Map([...latestByCamera(events, MOTION_TYPES)].map(([camera, e]) => [camera, e.at]));
}

/** True for the 30 seconds after `at` (a little early allowed, for clock skew). */
export function inMotion(at: Iso | null | undefined, now: number): boolean {
  if (!at) return false;
  const t = Date.parse(at);
  return Number.isFinite(t) && now - t >= -5_000 && now - t < MOTION_MS;
}

/** A live look with Motion set from the camera's latest motion event (`at`), replacing whatever it had. */
export function withMotion(look: TileLook, name: string, at: Iso | null | undefined, now: number): TileLook {
  if (look.state !== "live" || look.picture !== "live") return look;
  const motion = inMotion(at, now);
  if (motion === look.motion) return look;
  return { ...look, motion, look: motion ? "motion" : "live", label: `${name}, ${motion ? "live, motion" : "live"}` };
}

/** A camera's look with Motion from `event.list` (the Camera view; the wall tile applies `withMotion` itself). */
export function lookWithEvents(camera: CameraView, stream: StreamStatus | undefined, events: readonly EventView[], now: number): TileLook {
  return withMotion(tileLook(camera, stream, now), camera.displayName, motionTimes(events).get(camera.id), now);
}

const ago = (iso: string | null | undefined, now: number): string | null => {
  const text = formatRelative(iso, now);
  return text === "-" ? null : text;
};

// ---------------------------------------------------------------------------
// Paths and routes in people's words (docs/ux/pages/camera.md, Details)

/** The path whose media and signaling go through the brand's cloud (Wyze's WebRTC over KVS). */
export const CLOUD_PATH: StreamPath = "webrtc";

/** People's names for stream paths; an unknown one shows as the brand names it. */
const PATH_NAMES: Record<string, string> = { tutk: "LAN", webrtc: "Wyze cloud", rtsp: "RTSP" };
export const pathName = (path: StreamPath): string => PATH_NAMES[path] ?? path;

/** People's names for routes: how the media reaches this computer. */
export const ROUTE_NAMES: Record<StreamRoute, string> = { lan: "LAN", direct: "Direct", relay: "Relay" };

/**
 * Where a playing camera's video comes from, in one word, for the tile badge
 * and the topbar subtitle: "Cloud" on the cloud path, else the route
 * ("LAN", "Relay", "Direct"); null when the server cannot tell yet.
 */
export function streamPlace(stream: StreamStatus | undefined): string | null {
  if (!stream || stream.state !== "live") return null;
  if (stream.path === CLOUD_PATH) return "Cloud";
  return stream.route ? ROUTE_NAMES[stream.route] : null;
}

/** "LAN", "LAN, relay", "Wyze cloud, direct": the path, then the route when it adds something. */
export function pathRouteText(path: StreamPath, route: StreamRoute | null): string {
  const name = pathName(path);
  if (!route) return name;
  const via = ROUTE_NAMES[route];
  return via === name ? name : `${name}, ${route === "lan" ? via : via.toLowerCase()}`;
}

/**
 * Why the camera is on its path, from `stream.status`'s `reason`; null when
 * the server does not say. `fallback` follows the engine's rule
 * (docs/architecture/stream-server.md, Fallback): 2 failed tries on the
 * brand's own path).
 */
export function pathReason(camera: Pick<CameraView, "modelName" | "path">, stream: StreamStatus | undefined): string | null {
  if (!stream?.path || !stream.reason) return null;
  switch (stream.reason) {
    case "fallback": {
      const from = pathName(camera.path.preferred ?? "tutk");
      return `Switched to ${pathName(stream.path)} after 2 failed ${from} tries.`;
    }
    case "override":
      return "Chosen in Settings, Cameras";
    case "model":
      return camera.modelName ? `The usual path for ${camera.modelName}` : "The usual path for this model";
  }
}

/**
 * The path an offline camera can try instead: the cloud path, when the camera
 * offers it (`stream_path` and `path.offered`) and is neither on it nor
 * pinned to it. Null otherwise, and the control is hidden.
 */
export function tryPathFor(camera: Pick<CameraView, "id" | "capabilities" | "path">, stream: StreamStatus | undefined): { camera: CameraId; path: StreamPath } | null {
  if (!camera.capabilities.includes("stream_path")) return null;
  if (!(camera.path.offered ?? []).includes(CLOUD_PATH)) return null;
  if (camera.path.override === CLOUD_PATH || stream?.path === CLOUD_PATH) return null;
  return { camera: camera.id, path: CLOUD_PATH };
}

/** The button's words: "Try Wyze cloud". */
export const tryPathLabel = (path: StreamPath): string => `Try ${pathName(path)}`;

export function tileLook(camera: CameraView, stream: StreamStatus | undefined, now: number): TileLook {
  const state = stateOf(camera, stream);
  const name = camera.displayName;
  const base = { state, motion: false, overlay: null, watermark: null, action: null } as const;
  switch (state) {
    case "live": {
      const motion = inMotion(camera.thumbnailAt, now);
      return { ...base, look: motion ? "motion" : "live", motion, picture: "live", label: `${name}, ${motion ? "live, motion" : "live"}` };
    }
    case "connecting":
      return { ...base, look: "connecting", picture: "dim", overlay: "Connecting…", label: `${name}, connecting` };
    case "reconnecting":
      return { ...base, look: "reconnecting", picture: "dim", overlay: "Reconnecting…", label: `${name}, reconnecting` };
    case "offline": {
      const title = camera.online && camera.on ? "No video" : "Offline";
      const seen = ago(stream?.since, now);
      const recovery = stream?.recovery;
      const detail = recovery ? (recovery.next ? `Retrying ${stream?.path === CLOUD_PATH ? "cloud" : "LAN"} automatically` : "Automatic retries paused") : seen ? `Last seen ${seen}` : null;
      const reason = stream?.path === CLOUD_PATH && stream.lastError?.code === "timeout" && !stream.lastError.cause
        ? "The cloud stream timed out." : offlineReason(stream?.lastError);
      return {
        ...base,
        look: "offline",
        picture: "none",
        watermark: { icon: "offline", title, detail, reason },
        action: "retry",
        tryPath: tryPathFor(camera, stream),
        label: `${name}, ${title.toLowerCase()}`,
      };
    }
    case "off": {
      const since = ago(stream?.since, now);
      return {
        ...base,
        look: "off",
        picture: "none",
        watermark: { icon: "off", title: "Camera off", detail: since ? `Turned off ${since}` : null },
        action: "turn_on",
        label: `${name}, camera off`,
      };
    }
    case "needs_cloud":
      return {
        ...base,
        look: "needs_cloud",
        picture: "none",
        watermark: { icon: "cloud", title: "Waiting for Wyze", detail: "Its video needs the cloud to connect" },
        label: `${name}, waiting for the cloud`,
      };
    case "unsupported":
      // A camera the app can play but whose brand gave no complete connection details (core says so):
      // it can come back with a re-import. The stream server calling it unsupported wins.
      if (camera.missingDetails && stream?.state !== "unsupported") {
        return {
          ...base,
          look: "unsupported",
          picture: "none",
          watermark: { icon: "unsupported", title: MISSING_DETAILS, detail: "Re-import cameras in Settings to fetch them" },
          label: `${name}, missing connection details`,
        };
      }
      return {
        ...base,
        look: "unsupported",
        picture: "none",
        watermark: { icon: "unsupported", title: "Not supported", detail: `${camera.modelName} is not supported yet` },
        label: `${name}, not supported`,
      };
  }
}

/** The stream badge: "HD · LAN", "SD · Relay", "HD · Cloud"; null while nothing plays. */
export function streamBadge(stream: StreamStatus | undefined): string | null {
  if (!stream || stream.state !== "live" || stream.height === null) return null;
  const quality = stream.height >= 720 ? "HD" : "SD";
  const place = streamPlace(stream);
  return place ? `${quality} · ${place}` : quality;
}

/** Words for the subtitle counts, in the order they are listed. */
const COUNT_WORDS: ReadonlyArray<[CameraState, string]> = [
  ["live", "live"],
  ["connecting", "connecting"],
  ["reconnecting", "reconnecting"],
  ["needs_cloud", "waiting"],
  ["offline", "offline"],
  ["off", "off"],
  ["unsupported", "not supported"],
];

const cameras = (n: number) => `${n} ${n === 1 ? "camera" : "cameras"}`;

/**
 * The topbar subtitle, from live data: "7 cameras · 5 live, 1 offline, 1 off",
 * or in a group "4 of 7 cameras · Outside". `states` are the cameras on the
 * wall (hidden ones left out); `total` the cameras on the wall in every group.
 */
export function wallSubtitle(states: ReadonlyArray<CameraState>, total: number, group: string | null): string {
  if (group !== null) return `${states.length} of ${cameras(total)} · ${group}`;
  if (states.length === 0) return cameras(0);
  const parts = COUNT_WORDS.flatMap(([state, word]) => {
    const n = states.filter((s) => s === state).length;
    return n > 0 ? [`${n} ${word}`] : [];
  });
  return `${cameras(states.length)} · ${parts.join(", ")}`;
}
