/**
 * Cam UI's own types. Commands return these, never raw responses from a
 * brand's API. They are the same for every brand; what differs is which
 * capabilities a camera has and which values are null.
 * See docs/architecture/data-model.md.
 *
 * Hotspot: later stories only add to this file, in small additive edits.
 */

/** ISO 8601 UTC time string. */
export type Iso = string;

export type Effect = "query" | "write" | "disruptive" | "destructive";

/** "wyze", "demo", later "rtsp", ... */
export type BrandId = string;

/**
 * "<brand>:<the brand's own id>", e.g. "wyze:2CAA8E000000" (Wyze's MAC,
 * uppercase, no separators). Stable across restarts and renames.
 */
export type CameraId = string;

export type EventId = string;

/**
 * What a camera can do beyond live video, which every camera has. Every
 * camera-scoped command names the one it needs (`needs`), and the engine
 * answers `not_supported` for a camera without it.
 */
export const CAPABILITIES = [
  "quality",
  "talk",
  "snapshot",
  "stream_path",
  "rename",
  "power",
  "restart",
  "firmware",
  "motion_sensitivity",
  "sound_sensitivity",
  "motion_tagging",
  "motion_warning",
  "warning_sound",
  "motion_detection",
  "detection_zone",
  "notifications",
  "smoke_alarm",
  "co_alarm",
  "chime",
  "ring_notifications",
  "night_vision",
  "night_switch",
  "infrared",
  "timestamp",
  "record_sound",
  "status_light",
  "flip",
  "logo",
  "spotlight",
  "floodlight",
  "light_policy",
  "light_smart",
  "ambient_light",
  "siren",
  "ptz",
  "ptz_presets",
  "ptz_tracking",
  "ptz_speed",
  "ptz_home_position",
  "ptz_scan",
  "ptz_reset",
  "ptz_waypoints",
  "sd_card",
  "sd_recording",
  "sd_format",
  "events",
  "event_rules",
  "event_clips",
  "event_delete",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export const CAMERA_STATES = ["live", "connecting", "reconnecting", "off", "offline", "needs_cloud", "unsupported"] as const;

export type CameraState = (typeof CAMERA_STATES)[number];

/** Brand-defined stream path names; Wyze uses "tutk" and "webrtc". */
export type StreamPath = string;

/**
 * How a playing camera's media reaches the stream server: `lan` straight on
 * the local network, `direct` straight over the internet (no relay), `relay`
 * through the brand's relay or TURN server.
 */
export const STREAM_ROUTES = ["lan", "direct", "relay"] as const;
export type StreamRoute = (typeof STREAM_ROUTES)[number];

/**
 * `StreamStatus.lastError.code` values (docs/architecture/stream-server.md):
 * the stream server's `timeout`, `auth`, `unsupported`, `expired` and
 * `stream_error`. The engine also makes `stream_error` (with a `cause`).
 * The protocol parser reads any other code as `stream_error`; the model
 * keeps `code` a string so surfaces fall back on codes they do not know.
 */
export const STREAM_ERROR_CODES = ["timeout", "auth", "unsupported", "expired", "stream_error"] as const;
export type StreamErrorCode = (typeof STREAM_ERROR_CODES)[number];

export type NightVision = "auto" | "on" | "off";

export type Quality = "hd" | "sd";

/** Static help topics only. These confer no permissions or device capabilities. */
export type CameraGuidance = "firmware_updates" | "sharing" | "access_history" | "reset_services" | "rtsp" | "sync_time";

export type Camera = {
  id: CameraId;
  brand: BrandId;
  name: string;
  /** Product model, e.g. "HL_CAM4". */
  model: string;
  /** "Cam v4" */
  modelName: string;
  firmware: string | null;
  /** The brand's view; true for cameras added by hand. */
  online: boolean;
  /** Power (privacy mode off); true without "power". */
  on: boolean;
  /** As the brand last saw it. */
  lanIp: string | null;
  signalDbm: number | null;
  capabilities: Capability[];
  guidance?: { app: "Wyze app"; topics: CameraGuidance[]; doorbell?: ("calls" | "quick_responses")[] };
  /** Eligible event rule categories for search, without any selections. */
  ruleTypes?: SettingEventType[];
  settings: {
    motionDetection: boolean | null;
    notifications: boolean | null;
    smokeAlarm?: boolean | null;
    coAlarm?: boolean | null;
    nightVision: NightVision | null;
    statusLight: boolean | null;
    flipped: boolean | null;
    /** The brand's logo watermark shown on the picture, for a camera with `logo`. Absent or null when not known. */
    logo?: boolean | null;
    /** On, for a camera with `spotlight`. Absent or null when the brand does not report it. */
    spotlight?: boolean | null;
    /** On, for a camera with `floodlight`. Absent or null when the brand does not report it. */
    floodlight?: boolean | null;
  };
  /** `offered`: the paths `stream.path.set` can pin this camera to (none without `stream_path`). */
  path: { preferred: StreamPath | null; override: StreamPath | null; offered?: StreamPath[] };
  /** ISO time of the brand's latest thumbnail. */
  thumbnailAt: Iso | null;
};

export type VoiceFormat = { codec: "pcm" | "aac"; rate: number };

export type StreamStatus = {
  /** Video received by the worker, for this source session only. */
  input?: { missing: number; reordered: number; incomplete: number; keyframes: number; intervalMs: number | null };
  history?: { at: Iso; event: string }[];
  /** A viewer offer starts a closed camera session. */
  onDemand?: boolean;
  /** Window recovery only. A null next time means automatic attempts stopped. */
  recovery?: { failures: number; next: Iso | null };
  talk?: boolean;
  camera: CameraId;
  state: CameraState;
  path: StreamPath | null;
  reason?: "model" | "override" | "fallback";
  route: StreamRoute | null;
  codec: "h264" | "h265" | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  kbps: number | null;
  /** Viewers attached to the stream server for this camera; null when no stream server counts them. */
  viewers: number | null;
  since: Iso | null;
  /**
   * Why the camera last failed. `code` is the stream server's (`timeout`,
   * `auth`, `unsupported`, `expired`, `stream_error`); `cause` narrows a `stream_error`
   * the engine added: `stale_ip` (a timeout at the address its brand still
   * reports) or `gave_up` (the stream server stopped after repeated crashes).
   */
  lastError: { code: string; message: string; at: Iso; cause?: StreamErrorCause } | null;
};

/** What narrows a stream failure (`StreamStatus.lastError.cause`). */
export type StreamErrorCause = "stale_ip" | "gave_up" | "media_probe" | "video_stopped";

export const EVENT_TYPES = ["motion", "sound", "person", "vehicle", "pet", "package", "other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Recording, notification and lighting rules. These are categories, never face identities. */
export const SETTING_EVENT_TYPES = ["person", "friendly_face", "pet", "vehicle", "package", "other_motion", "sound"] as const;
export type SettingEventType = (typeof SETTING_EVENT_TYPES)[number];

export type { SettingsGroup, SettingsSnapshot } from "./settings-groups";

/** Keep the draft separate from the last read. An acknowledgement alone confirms nothing. */
export type SettingEdit<T> =
  | { state: "saving"; confirmed: T; draft: T }
  | { state: "confirmed"; confirmed: T }
  | { state: "conflict" | "mismatch"; confirmed: T; draft: T }
  | { state: "unverified"; confirmed: T; draft: T; reason: "timeout" | "partial" | "read_failed" };

/** A one-shot request has no configuration value to read back. */
export type SettingActionOutcome = { state: "requested" };

export type CameraEvent = {
  id: EventId;
  camera: CameraId;
  at: Iso;
  type: EventType;
  durationSec: number | null;
  hasClip: boolean;
};

/** What `Backend.eventMedia` fetches for an event. */
export type EventMediaKind = "thumbnail" | "clip";

/** `event.list`: an event with its camera's display name (the local name when set). */
export type EventView = CameraEvent & { name: string };

/**
 * `event.get`: the event plus opaque `cam-media://` refs the host serves to
 * the window (never a brand URL). `clip` is null without a clip. On the CLI
 * and MCP with Allow camera images on, the thumbnail itself as base64
 * `data` and its `mimeType`.
 */
export type EventDetail = EventView & { thumbnail: string; clip: string | null; data?: string; mimeType?: string };

/** `event.clip.save`: the MP4 file written. */
export type SavedClip = EventView & { path: string; bytes: number; mimeType: string };

/**
 * Secret. Only session.ts and the stream server client use it. The URL
 * carries the credentials (for Wyze: IP, p2pId, enr, MAC, model). No command
 * returns it and it never crosses IPC, MCP, logs or errors.
 */
export type StreamSource = {
  camera: CameraId;
  /** Private camera source, such as "wyze://..." or "kvs:{...}". */
  url: string;
  path: StreamPath | null;
};

/** The field names of `StreamSource`, for tests that prove no result carries one. */
export const STREAM_SOURCE_FIELDS = ["url"] as const;

// ---------------------------------------------------------------------------
// Brands and sign-in

/** Where a brand's session ended up: the OS keychain, or memory until quit. */
export type SessionStorageKind = "keychain" | "memory";

/** One brand's sign-in state, as `auth.status` lists it. Never a token or key. */
export type BrandStatus = {
  brand: BrandId;
  signedIn: boolean;
  /** Waiting for a verification code (`auth.login.verify`). */
  pending: boolean;
  /** The account's email or name, for people. */
  account: string | null;
  /** Last 4 characters of the API key id, when the brand has one. */
  keyIdLast4: string | null;
  /** When the session started. */
  since: Iso | null;
  storage: SessionStorageKind;
};

/** How a brand can send a sign-in code. */
export type VerificationMethod = "totp" | "sms" | "email";

/** What `Backend.login` answers. `offered`: the ways the brand offered to send a code, when it says. */
export type LoginResult = { state: "signed_in" } | { state: "needs_verification"; hint: string | null; offered?: VerificationMethod[] };

/** What `auth.login.start` and `auth.login.verify` answer. Never a token or key. */
export type LoginOutcome =
  | { brand: BrandId; state: "signed_in"; account: string | null }
  | { brand: BrandId; state: "needs_verification"; hint: string | null; offered: VerificationMethod[] };

/** Settings a backend writes with `setProperty`. Each has a matching capability. */
export type CameraProperty =
  | "name"
  | "power"
  | "motion_detection"
  | "notifications"
  | "smoke_alarm"
  | "co_alarm"
  | "night_vision"
  | "status_light"
  | "flip"
  | "spotlight"
  | "floodlight"
  | "ptz_tracking";

export type PtzDirection = "up" | "down" | "left" | "right";

/** One-off actions a backend runs with `runAction`. Each has a matching capability. */
export type CameraAction =
  | { kind: "restart" }
  | { kind: "siren"; on: boolean }
  | { kind: "firmware_update" }
  | { kind: "ptz_move"; direction: PtzDirection; steps: number }
  | { kind: "ptz_goto"; pan: number; tilt: number }
  | { kind: "ptz_home" }
  | { kind: "ptz_preset"; preset: string };

export type EventQuery = {
  cameras?: CameraId[];
  types?: EventType[];
  since?: Iso;
  before?: Iso;
  limit?: number;
};

// ---------------------------------------------------------------------------
// App settings (settings.json). Never a secret.

/**
 * How much the CLI or MCP may do, by effect: `off` nothing, `read` queries,
 * `changes` everything but `destructive` and commands that need full access,
 * `full` everything. The window is never limited.
 * See docs/architecture/security.md#access-levels.
 */
export type AccessLevel = "off" | "read" | "changes" | "full";

/** Local, per-camera choices. Never sent to the brand. */
export type CameraPrefs = {
  /** Left off the wall. */
  hidden?: boolean;
  /** The one group the camera is in, or null for none. */
  group?: string | null;
  /** Position on the wall, lowest first. */
  order?: number | null;
  /** A local display name that wins over the brand's. */
  name?: string | null;
  /** Stream path override (`stream.path.set`); null for automatic. */
  path?: StreamPath | null;
  /** Stream quality (`stream.quality.set`); unset streams HD. */
  quality?: Quality;
};

export type InstallKind = "dev" | "mac" | "nsis" | "portable" | "appimage" | "deb" | "rpm";

export type UpdateChannel = "latest" | "beta";

/** `available`: a newer version exists but this copy cannot install it itself (an unsigned macOS build); download it by hand. */
export type UpdateState = "off" | "idle" | "checking" | "available" | "downloading" | "ready" | "error" | "unsupported";

/** The auto-updater's state (docs/platform/build-and-release.md#auto-update). */
export type UpdateStatus = {
  /** `unsupported`: this install kind or host does not update itself (deb, rpm, portable, dev, the CLI). */
  state: UpdateState;
  /** The version found or downloaded; null when none. */
  version: string | null;
  channel: UpdateChannel;
  checkedAt: Iso | null;
  /** Download progress 0..1 while `downloading`, else null. */
  progress: number | null;
  /** One line when `state` is `error`. */
  error: string | null;
};

export type AppSettings = {
  autoUpdate: boolean;
  updateChannel: UpdateChannel;
  /** Group names, in order. */
  groups: string[];
  cameras: Record<CameraId, CameraPrefs>;
  /** Where snapshots and saved clips go; null until chosen. */
  snapshotDir: string | null;
  /** Default `full`. Set only in the window (`app.access.set`). */
  cliAccess: AccessLevel;
  /** Default `changes`. Set only in the window (`app.access.set`). */
  mcpAccess: AccessLevel;
  /** `sensitive: "secret"` commands on the CLI and MCP (default false). */
  revealSecrets: boolean;
  /** `sensitive: "image"` commands on the CLI and MCP (default false). */
  allowImages: boolean;
};

// ---------------------------------------------------------------------------
// Host events (engine to the window). Never brand data, a token or a key.

export type HostEvent =
  | { type: "update.changed"; status: UpdateStatus }
  | { type: "transport.changed"; reason: "suspend" | "resume" | "network" }
  | { type: "session.changed"; brand: BrandId; state: "signed_out" | "signed_in"; storage: SessionStorageKind }
  | { type: "demo.changed"; demo: boolean };

// ---------------------------------------------------------------------------
// Command results

/**
 * What a camera control command (`camera.rename`, `camera.on`,
 * `camera.night_vision.set`, `camera.restart`, ...) answers: the setting or
 * action it ran and the value it set, plus one line for people.
 */
export type CameraChange = {
  camera: CameraId;
  /** The camera's display name after the change. */
  name: string;
  /** The `Camera.settings` field, or `name`, `on`, `restart` or `siren`. */
  setting: string;
  /** The value set; null for an action without one (restart). */
  value: string | number | boolean | null;
  message: string;
};

/**
 * A camera as `camera.list` and `camera.get` return it: the brand's camera,
 * the app's local choices for it (settings.json) and its stream state.
 */
export type CameraView = Camera & {
  /** The local name when set, else the brand's name. */
  displayName: string;
  /** The local name from `app.cameras.set`, or null. */
  localName: string | null;
  /** From the stream server when it reports the camera, else from the camera. */
  state: CameraState;
  /**
   * Set (with state `unsupported`) when the camera is supported but its brand
   * gave no complete stream source: "Missing connection details". Absent otherwise.
   */
  missingDetails?: true;
  /** Left off the wall. */
  hidden: boolean;
  group: string | null;
  /** Wall position, lowest first; null sorts after every ordered camera. */
  order: number | null;
};

/** Account details a backend may report (`Backend.accountInfo`). Never a token or key. */
export type AccountInfo = {
  email: string | null;
  name: string | null;
  /** The plan the brand reports for the account (Wyze: Cam Plus), read only. */
  plan: string | null;
};

/** One brand's account, as `account.get` lists it. */
export type AccountSummary = AccountInfo & {
  brand: BrandId;
  /** "Wyze" */
  label: string;
  signedIn: boolean;
  /** Cameras this brand lists. */
  cameras: number;
  /** How a person connects this brand: Settings builds its sign-in from it. */
  setup: SetupView;
};

/**
 * A brand's `SetupSpec` as `account.get` shows it: field names and labels,
 * never a value. `masked` is the spec's `secret` (renamed, as IPC withholds
 * any result with a field named like a secret).
 */
export type SetupView = {
  kind: "account" | "per_camera";
  fields: { name: string; label: string; masked: boolean; hint?: string }[];
  /** The brand may ask for a code (auth.login.verify). */
  secondFactor: boolean;
};

/** `auth.status`: every active brand's sign-in state. Never a token or key. */
export type AuthStatus = {
  /** True when the demo backend replaces every brand. */
  demo: boolean;
  /** True when at least one brand is signed in. */
  signedIn: boolean;
  brands: BrandStatus[];
  /** One line for people: who is signed in, or that nobody is. */
  message: string;
};

/** `app.info`: this copy of Cam UI, for Settings, About. Never a path, token or key. */
export type AppInfo = {
  install: InstallKind;
  update: UpdateStatus;
  version: string;
  /** null under a plain Node host (the CLI without Electron, tests). */
  electron: string | null;
  os: "darwin" | "linux" | "win32" | (string & {});
  arch: string;
  /** True when the demo backend replaces every brand. */
  demo: boolean;
};
