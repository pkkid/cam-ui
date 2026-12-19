/**
 * The brand-neutral Backend interface: what commands call instead of a
 * brand's API. One backend per brand (src/core/brands/<brand>/) plus `demo`.
 * Methods take ids and model-shaped inputs and return model types from
 * model.ts, never raw responses. They throw `BackendError`, which the engine
 * maps to an error code. See docs/architecture/backends.md.
 *
 * Hotspot owned by M1.1: later stories add only small additive edits.
 */

import type { DetectionKey, DetectionValue } from "./settings-groups/camera-detection";
import type { RuleValues } from "./settings-groups/camera-rules";
import type * as M from "./model";
import type { Baseline, Recording } from "./settings-groups/camera-storage";
import type { LightPolicy } from "./settings-groups/camera-lights";

export { BackendError } from "./errors";

// ---------------------------------------------------------------------------
// Setup: how a person connects a brand

export type SetupField = {
  name: string;
  label: string;
  /** Typed into a password field and never stored when it is the password. */
  secret: boolean;
  hint?: string;
};

export type SetupSpec =
  /** Sign in once, cameras listed for you. */
  | { kind: "account"; fields: SetupField[]; secondFactor: boolean }
  /** Add each camera by hand. */
  | { kind: "per_camera"; fields: SetupField[] };

// ---------------------------------------------------------------------------
// Host contract: secrets

/**
 * One brand's section of the host's `SecretStore` (session.json, encrypted
 * with the OS keychain). Holds the brand's tokens, keys and camera
 * connection details. Only the brand's backend reads it; nothing in it is
 * ever returned by a command.
 */
export interface BrandSecrets {
  /** The saved section, or null. */
  load(): Promise<Record<string, unknown> | null>;
  /** Saves when a real OS keychain exists; answers where it ended up. */
  save(data: Record<string, unknown>): Promise<M.SessionStorageKind>;
  clear(): Promise<void>;
  /** "keychain" when save would persist, else "memory". */
  storage(): Promise<M.SessionStorageKind>;
}

/** The host's secret store (src/main/secret-store.ts), one section per brand. */
export interface SecretStore {
  forBrand(brand: M.BrandId): BrandSecrets;
}

// ---------------------------------------------------------------------------
// Pictures

/**
 * One still picture of a camera: a live frame from the window, or a brand's
 * cloud thumbnail. Held in memory only; nothing caches one on disk
 * (security.md#images).
 */
export type Picture = {
  data: Uint8Array;
  /** "image/jpeg" or "image/png". */
  mimeType: string;
  /** Epoch ms the picture was taken (a thumbnail's own time, not when it was fetched). */
  takenAt: number;
  width: number | null;
  height: number | null;
};

/**
 * One event's thumbnail or clip, fetched by core for the window
 * (`cam-media://`, src/core/media.ts) and for `event.get` and
 * `event.clip.save`. Held in memory only; never a brand's URL.
 */
export type EventMedia = {
  data: Uint8Array;
  /** Thumbnails "image/jpeg" or "image/png"; clips "video/mp4". */
  mimeType: string;
};

// ---------------------------------------------------------------------------
// Backend

export interface Backend {
  brand: M.BrandId;
  /** "Wyze" */
  label: string;
  setup: SetupSpec;
  /**
   * Every capability any of this backend's cameras can have. A capability
   * listed here must have the method behind it (`CAPABILITY_METHODS`);
   * brands.test.ts checks every registered backend.
   */
  capabilities: readonly M.Capability[];
  /**
   * Capabilities this brand sets over the camera's stream session
   * (`StreamServer.setting`) instead of its own `setProperty`: any of
   * `night_vision`, `status_light`, `flip`. `logo` always goes there
   * (`onSession`). Absent: none.
   */
  sessionSettings?: readonly M.Capability[];

  // Required: every brand
  /** May answer `needs_verification`. A failed sign-in is never retried. */
  login(fields: Record<string, string>): Promise<M.LoginResult>;
  verify?(code: string): Promise<void>;
  logout(): Promise<void>;
  status(): Promise<M.BrandStatus>;
  cameras(opts?: { connectionsOnly?: boolean }): Promise<M.Camera[]>;
  /**
   * Secret: for the stream server client only. `fresh`: cameras whose
   * stream server reported `auth`; the brand reads their connection details
   * again even when its cached copy is still in date.
   */
  sources(opts?: { fresh?: readonly M.CameraId[] }): Promise<M.StreamSource[]>;
  /**
   * Secret, like `sources`. A fresh source for one camera on one path, read
   * on demand: the engine calls it when the camera reports `expired` or a
   * signaling `auth`, before a viewer's arrival starts a new dial with a
   * source past or near its expiry (signaling URLs and ICE credentials that
   * last minutes; never for a viewer joining an open session), and for the fallback to
   * WebRTC; it sends the answer to the stream server, which redials a
   * changed source.
   * With ifSpare the brand skips optional preparation when its request
   * budget is tight. Null when skipped or no source is available. A brand
   * whose sources never expire leaves it out, and the engine uses `sources`.
   * Not a capability.
   */
  streamSource?(camera: M.CameraId, path: M.StreamPath, options?: { ifSpare: boolean }): Promise<M.StreamSource | null>;

  // Optional: only what the brand really supports, matched by capabilities
  /** One reader per implemented group. Fresh reads may share a request.
   * A verification read must start a new request after the preceding operation. */
  settings?: {
    [G in M.SettingsGroup]?: (camera: M.CameraId, options: { fresh: boolean; verify?: true }) => Promise<M.SettingsSnapshot<G>>;
  };
  /** Skip the optional delayed settings read when the shared request budget is tight. */
  canRecheckSettings?(): Promise<boolean>;
  setPan?(id: M.CameraId, expected: string, change: import("./settings-groups/camera-pan").PanChange, assertCurrent: () => void): Promise<void>;
  setDetectionZone?(id: M.CameraId, change: import("./settings-groups/camera-zone").ZoneChange): Promise<void>;
  setRules?(id: M.CameraId, expected: RuleValues, value: RuleValues, assertCurrent: () => void): Promise<void>;
  setSdRecording?(camera: M.CameraId, expected: Baseline, next: Recording): Promise<void>;
  setDoorbell?(id: M.CameraId, edit: import("./settings-groups/camera-doorbell").DoorbellEdit, assertCurrent: () => void): Promise<void>;
  setImage?(id: M.CameraId, update: import("./settings-groups/camera-image").ImageUpdate): Promise<void>;
  setLightPolicy?(id: M.CameraId, policy: LightPolicy, expected: LightPolicy, assertCurrent: () => void): Promise<void>;
  /** Return the new revision for same-card verification. Never a generic action. */
  formatSd?(camera: M.Camera, cardRevision: number): Promise<number>;
  setProperty?(id: M.CameraId, prop: M.CameraProperty, value: unknown): Promise<void>;
  setDetection?(id: M.CameraId, key: DetectionKey, value: DetectionValue, expected: DetectionValue): Promise<void>;
  runAction?(id: M.CameraId, action: M.CameraAction): Promise<void>;
  events?(query: M.EventQuery): Promise<M.CameraEvent[]>;
  /**
   * One event by id, or null when the backend has no such event. A brand
   * that can read one event cheaply (Wyze: one camera, a narrow window)
   * declares it, so `event.get` and `event.clip.save` never search a whole
   * list. Without it, core falls back to searching `events`.
   * Not a capability: it only makes `events` cheaper to look up by id.
   */
  event?(id: M.EventId): Promise<M.CameraEvent | null>;
  /**
   * An event's thumbnail or clip bytes. `bad_params` for an unknown event
   * (or one with no clip when asked for it). Wrappers and doubles: the demo
   * backend (src/core/demo/backend.ts); Wyze gains it in M5.9.
   */
  eventMedia?(id: M.EventId, kind: M.EventMediaKind): Promise<EventMedia>;
  deleteEvents?(ids: M.EventId[]): Promise<void>;
  /**
   * The brand's latest cloud thumbnail of a camera (Wyze: `camera_thumbnails`
   * from the device list), fetched by core. Null when the brand has none for
   * it now. `camera.snapshot` falls back to it when the window is not
   * playing the camera.
   */
  thumbnail?(id: M.CameraId): Promise<Picture | null>;
  /** Email, name and plan for `account.get`, when the brand reports them. Needs a session. */
  accountInfo?(): Promise<M.AccountInfo>;
}

export type OptionalMethod = "setPan" | "setDetection" | "setDetectionZone" | "setRules" | "setSdRecording" | "setDoorbell" | "setImage" | "setLightPolicy" | "formatSd" | "setProperty" | "runAction" | "events" | "eventMedia" | "deleteEvents";

/**
 * The backend method each capability needs, or null when the stream server
 * provides it (video quality, talk, stream paths, pan and tilt over the
 * camera's stream session: `StreamServer.ptz`, the logo setting:
 * `StreamServer.setting`) or the host does
 * (snapshots: the window's live frame, with the optional `thumbnail` as the
 * fallback).
 */
export const CAPABILITY_METHODS: Record<M.Capability, OptionalMethod | null> = {
  quality: null,
  talk: null,
  snapshot: null,
  stream_path: null,
  rename: "setProperty",
  power: "setProperty",
  restart: "runAction",
  firmware: "runAction",
  motion_sensitivity: "setDetection",
  sound_sensitivity: "setDetection",
  motion_tagging: "setDetection",
  motion_warning: "setDetection",
  warning_sound: "setDetection",
  motion_detection: "setProperty",
  detection_zone: "setDetectionZone",
  notifications: "setProperty",
  smoke_alarm: "setProperty",
  co_alarm: "setProperty",
  chime: "setDoorbell",
  ring_notifications: "setDoorbell",
  night_vision: "setProperty",
  night_switch: "setImage",
  infrared: "setImage",
  timestamp: "setImage",
  record_sound: "setImage",
  status_light: "setProperty",
  flip: "setProperty",
  logo: null,
  spotlight: "setProperty",
  floodlight: "setProperty",
  light_policy: "setLightPolicy",
  light_smart: "setLightPolicy",
  ambient_light: "setLightPolicy",
  siren: "runAction",
  ptz: null,
  ptz_presets: "runAction",
  ptz_tracking: "setProperty",
  ptz_speed: "setPan",
  ptz_home_position: "setPan",
  ptz_scan: "setPan",
  ptz_reset: "setPan",
  ptz_waypoints: null,
  sd_card: null, // settings.storage is a reader, not an action.
  sd_format: "formatSd",
  sd_recording: "setSdRecording",
  events: "events",
  event_rules: "setRules",
  event_clips: "eventMedia",
  event_delete: "deleteEvents",
};

/** The settings that can go over the camera's stream session (`StreamServer.setting`). */
export const SESSION_SETTINGS = ["night_vision", "status_light", "flip", "logo"] as const satisfies readonly M.Capability[];
export type SessionSettingName = (typeof SESSION_SETTINGS)[number];

/**
 * Whether a backend sets this capability over the camera's stream session:
 * one with no backend method (`logo`), or one the backend lists in
 * `sessionSettings`.
 */
export function onSession(backend: Backend, capability: M.Capability): boolean {
  return (SESSION_SETTINGS as readonly string[]).includes(capability) && (CAPABILITY_METHODS[capability] === null || (backend.sessionSettings?.includes(capability) ?? false));
}

/** Capabilities a backend declares (or `capabilities` names) without the method behind them. Empty when it is consistent. */
export function missingMethods(backend: Backend, capabilities: readonly M.Capability[] = backend.capabilities): { capability: M.Capability; method: OptionalMethod }[] {
  const out: { capability: M.Capability; method: OptionalMethod }[] = [];
  for (const capability of capabilities) {
    const method = CAPABILITY_METHODS[capability];
    if (method && !onSession(backend, capability) && typeof backend[method] !== "function") out.push({ capability, method });
  }
  return out;
}
