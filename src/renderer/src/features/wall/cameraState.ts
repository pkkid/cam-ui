/**
 * What a wall tile shows for a camera, from its state (docs/ux/overview.md#camera-states,
 * docs/design/design-system.md, Camera state). Pure, so it is tested in node.
 *
 * The state comes from `stream.status` (polled every 2s) when it reports
 * the camera, else from `camera.list`. Motion is the 30 seconds after the
 * camera's latest event: until the events commands land, that is the
 * camera's `thumbnailAt` (the brand's latest event thumbnail).
 */
import type { CameraLook } from "~/components/ui/status";
import { formatRelative } from "../../../../core/format";
import type { CameraState, CameraView, StreamStatus } from "../../../../core/model";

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
  /** The centred watermark for states without a picture. */
  watermark: { icon: WatermarkIcon; title: string; detail: string | null } | null;
  /** The one button under a watermark: Retry (offline) or Turn on (off). */
  action: "retry" | "turn_on" | null;
  /** The tile's accessible name: "Front door, live". */
  label: string;
};

/** The camera's state: the stream server's when it reports the camera, else the camera list's. */
export const stateOf = (camera: CameraView, stream: StreamStatus | undefined): CameraState => stream?.state ?? camera.state;

/** True for the 30 seconds after the camera's latest event. */
export function inMotion(camera: Pick<CameraView, "thumbnailAt">, now: number): boolean {
  if (!camera.thumbnailAt) return false;
  const at = Date.parse(camera.thumbnailAt);
  return Number.isFinite(at) && now - at >= -5_000 && now - at < MOTION_MS;
}

const ago = (iso: string | null | undefined, now: number): string | null => {
  const text = formatRelative(iso, now);
  return text === "-" ? null : text;
};

export function tileLook(camera: CameraView, stream: StreamStatus | undefined, now: number): TileLook {
  const state = stateOf(camera, stream);
  const name = camera.displayName;
  const base = { state, motion: false, overlay: null, watermark: null, action: null } as const;
  switch (state) {
    case "live": {
      const motion = inMotion(camera, now);
      return { ...base, look: motion ? "motion" : "live", motion, picture: "live", label: `${name}, ${motion ? "live, motion" : "live"}` };
    }
    case "connecting":
      return { ...base, look: "connecting", picture: "dim", overlay: "Connecting…", label: `${name}, connecting` };
    case "reconnecting":
      return { ...base, look: "reconnecting", picture: "dim", overlay: "Reconnecting…", label: `${name}, reconnecting` };
    case "offline": {
      const seen = ago(stream?.since, now);
      return {
        ...base,
        look: "offline",
        picture: "none",
        watermark: { icon: "offline", title: "Offline", detail: seen ? `Last seen ${seen}` : null },
        action: "retry",
        label: `${name}, offline`,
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

/** The stream badge: "HD · LAN", "SD · Relay"; null while nothing plays. */
export function streamBadge(stream: StreamStatus | undefined): string | null {
  if (!stream || stream.state !== "live" || stream.height === null) return null;
  const quality = stream.height >= 720 ? "HD" : "SD";
  const route = stream.route === "lan" ? "LAN" : stream.route === "relay" ? "Relay" : null;
  return route ? `${quality} · ${route}` : quality;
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
