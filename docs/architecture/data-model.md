# Data model

Cam UI's own types, in `src/core/model.ts`. Commands return these, never raw
responses from a brand's API. They are the same for every brand
([brands.md](brands.md)); what differs is which capabilities a camera has
and which values are `null`. Field mappings from Wyze are filled in as the
client is built and checked against redacted captures.

```ts
type BrandId = string; // "wyze", "demo", later "rtsp", ...

// "<brand>:<an id the brand chooses>", stable across restarts and renames.
// Wyze: "wyze:" and 10 lowercase hex characters, e.g. "wyze:3f9a0c41be",
// the start of an HMAC-SHA256 of the camera's MAC under a random key made
// once per install and kept in the brand's secrets section (see Ids below).
// Demo: invented MAC-shaped ids ("wyze:02DE00000001"), unchanged.
type CameraId = string;

// What a camera can do beyond live video, which every camera has.
// Every camera-scoped command names the one it needs (commands.md).
type Capability =
  | "quality" | "talk" | "snapshot" | "stream_path"
  | "rename" | "power" | "restart" | "firmware"
  | "motion_detection" | "notifications" | "night_vision" | "status_light" | "flip"
  | "motion_sensitivity" | "sound_sensitivity" | "motion_tagging" | "motion_warning" | "warning_sound"
  | "spotlight" | "floodlight" | "light_policy" | "light_smart" | "ambient_light" | "siren"
  | "ptz" | "ptz_presets" | "ptz_tracking"
  | "sd_card" | "sd_recording" | "sd_format" | "events" | "event_clips" | "event_delete";

type CameraState =
  | "live" | "connecting" | "reconnecting"
  | "off" | "offline" | "needs_cloud" | "unsupported";

// Brand-defined stream path names; Wyze uses "tutk" and "webrtc".
type StreamPath = string;

type Camera = {
  id: CameraId;
  brand: BrandId;
  name: string;
  model: string;            // product model, e.g. "HL_CAM4"
  modelName: string;        // "Cam v4"
  firmware: string | null;
  online: boolean;          // the brand's view; true for cameras added by hand
  on: boolean;              // power (privacy mode off); true without "power"
  lanIp: string | null;     // as the brand last saw it
  signalDbm: number | null;
  capabilities: Capability[];
  settings: {
    motionDetection: boolean | null;
    notifications: boolean | null;
    nightVision: "auto" | "on" | "off" | null;
    statusLight: boolean | null;
    flipped: boolean | null;
    spotlight?: boolean | null;  // absent or null when the brand does not report it
    floodlight?: boolean | null;
  };
  // offered: the paths stream.path.set can pin it to (none without stream_path)
  path: { preferred: StreamPath | null; override: StreamPath | null; offered?: StreamPath[] };
  thumbnailAt: string | null; // ISO time of the brand's latest thumbnail
};

type StreamStatus = {
  input?: { missing: number; reordered: number; incomplete: number; keyframes: number; intervalMs: number | null };
  history?: { at: string; event: string }[]; // newest first, up to six
  recovery?: { failures: number; next: string | null };
  onDemand?: boolean; // a viewer offer can open a closed source
  camera: CameraId;
  state: CameraState;
  path: StreamPath | null;
  reason?: "model" | "override" | "fallback";
  // lan: straight on the local network; direct: straight over the
  // internet, no relay; relay: through the brand's relay or TURN server.
  route: "lan" | "direct" | "relay" | null;
  codec: "h264" | "h265" | null;
  width: number | null; height: number | null;
  fps: number | null; kbps: number | null;
  // Players attached in the stream server; null when no stream server
  // counts them (simulated demo status). kbps is the source's bitrate over
  // the last second, null until first measured; it does not need a viewer.
  viewers: number | null;
  since: string | null;
  // code: the stream server's (timeout, auth, unsupported, expired,
  // stream_error); the client reads any other code as stream_error.
  // cause narrows a stream_error the engine made: stale_ip (a timeout at
  // the address the brand still reports; message is the DHCP hint) or
  // gave_up (the stream server stopped after repeated crashes).
  lastError: { code: string; message: string; at: string; cause?: "stale_ip" | "gave_up" } | null;
};

type CameraEvent = {
  id: string;
  camera: CameraId;
  at: string;
  type: "motion" | "sound" | "person" | "vehicle" | "pet" | "package" | "other";
  durationSec: number | null;
  hasClip: boolean;
};

// event.list: the event plus its camera's display name.
type EventView = CameraEvent & { name: string };

// event.get: opaque refs the host serves ("cam-media://event/<id>/thumbnail"),
// never a brand URL; data and mimeType only on the CLI and MCP with Allow
// camera images on.
type EventDetail = EventView & { thumbnail: string; clip: string | null; data?: string; mimeType?: string };

// event.clip.save: the MP4 written.
type SavedClip = EventView & { path: string; bytes: number; mimeType: string };

// Secret. Only session.ts and the stream server client use it. The URL
// carries the credentials (for Wyze: IP, p2pId, enr, MAC, model; for a
// kvs: source, the signaling URL, client id and ICE credentials).
type StreamSource = {
  camera: CameraId;
  url: string;              // a worker source such as "wyze://..." or "kvs:{...}"
  path: StreamPath | null;
};
```

`model.ts` also holds the types around these: `BrandStatus` and
`LoginResult` (sign-in), `CameraProperty`, `CameraAction`, `EventQuery` and
`EventMediaKind` (the optional backend methods; `Backend.eventMedia` answers
`EventMedia`, `{ data, mimeType }`, from backend.ts), `AppSettings` and `CameraPrefs`
(`settings.json`: groups, per-camera hidden, group, order, local name and
path override, snapshot folder, access levels, Reveal secrets and Allow
camera images) and `HostEvent`. `CAPABILITIES`, `CAMERA_STATES` and `EVENT_TYPES` list the
unions' values for tests.

Command results that join the model with local settings:

```ts
// camera.list and camera.get: the brand's camera, the app's local choices
// (settings.json) and its stream state.
type CameraView = Camera & {
  displayName: string;      // the local name when set, else the brand's
  localName: string | null;
  state: CameraState;       // from the stream server, else from online and on
  missingDetails?: true;    // with state unsupported: supported, but its brand gave no complete stream source
  hidden: boolean;
  group: string | null;     // null when the group is not in `groups` any more
  order: number | null;     // wall position, lowest first; null sorts after, by name
};

type AccountInfo = { email: string | null; name: string | null; plan: string | null };

// account.get, one per brand. `plan` is what the brand reports (Wyze: Cam Plus), read only.
type AccountSummary = AccountInfo & { brand: BrandId; label: string; signedIn: boolean; cameras: number };

// auth.status. `message` is one line for people ("No camera brand is set up yet.").
type AuthStatus = { demo: boolean; signedIn: boolean; brands: BrandStatus[]; message: string };
```

`settings.json` lives in the config dir (`src/core/settings.ts`). The
window, the CLI and the MCP server share it: every update reads the file
again first and writes atomically (a temp file renamed over it, mode 600).
Unknown keys and values of the wrong type are dropped on read, so the file
can never carry a secret through.

`null` means the brand did not report the value; the UI shows `-` and a
dashed, disabled switch, as Mesh UI does. A setting whose capability the
camera lacks is not shown at all.

## Per-camera settings

`Camera.settings` stays a lightweight summary. A separate
`SettingsSnapshot<G>` holds one camera id, a `group`, the UTC time of the
underlying read (`readAt`), a `stale` flag and typed `fields`. Serving a
cached copy preserves its timestamp. A stale snapshot can describe the
last known state but cannot confirm a save.

The initial groups mirror existing fields. Alerts owns `notifications`,
Detection owns `motionDetection`, Image owns `nightVision`, `statusLight`,
`flipped` and `logo`, and Lights separates `spotlight` and `floodlight` output
from the `brightness`, `mode`, `trigger`, `custom` and `ambient` policy fields.
`light_policy` grants the base editor. `light_smart` adds Smart events and
Custom choices. `ambient_light` grants the separate after-dark option.

Detection also carries `motionSensitivity` and `soundSensitivity` as
independent integer ranges, `motionTagging` and `motionWarning` as
switches, and `warningSound` as a choice. These stay out of the summary.

Each field has one of these availability states.

| Availability | Data and presentation |
| --- | --- |
| `supported` | Show the confirmed value. Edits also require the setter's capability. Choices list only offered values. Integer bounds include min, max and step from min. |
| `read_only` | Show the value and explain the reason (`device`, `permission` or `unverified`). |
| `unavailable` | The read failed, the camera is offline or a session is required. Show the reason and a way to retry the read. |
| `unknown`, `unsupported`, `unentitled` | Evidence is missing, the device lacks support or the account lacks access. Hide the row and search entry. Hide a category with no visible rows. |

Only the first two states carry values. Keep drafts separate in
`SettingEdit<T>`. While saving, keep the last confirmed value. A fresh
match confirms the edit. A conflict before sending or mismatch after
sending keeps the draft alongside the actual value. A timeout, partial
save or failed read leaves the edit unverified. Offer refresh and retain
the draft. A one-shot action reports `requested` until observable.

`SettingEventType` is the shared vocabulary for recording, notification
and light triggers. Filter it to the camera and account. A friendly face
is a category only. Preserve unknown flags inside the backend. The
`EventType` filter for past events stays unchanged.

## Ids

A camera id appears in settings, every result, CLI output, the audit log
and `streamd` logs, so it must not carry a connection key. Wyze ids are
opaque (M4.3):

- `wyze:<10 hex>` is the first 40 bits of `HMAC-SHA256(idKey, MAC)`, the MAC
  uppercase without separators. `idKey` is 32 random bytes made on the
  first camera list and stored in the Wyze secrets section, so the id is
  stable across restarts, differs on another install, and cannot be turned
  back into the MAC (a plain hash could: the MAC space is small).
- The key stays when the account signs out (it is the only thing kept), so
  a later sign-in lists the same ids and finds the same settings. A new
  config dir or a lost keychain entry makes new ids; settings under the old
  ones are then orphaned, as for a camera removed from the account.
- M3 used `wyze:<MAC>`. On the first camera list after the upgrade the
  brand moves each camera's saved prefs (quality, path, name, group, order,
  hidden) to its new id with `moveCameraPrefs` (settings.ts); prefs already
  under the new id win, and the old entry is dropped, so the move runs once.
  It waits until the id key is kept in a real keychain and reads back;
  without one the key is new on every start, so prefs stay under the old
  ids rather than move to ids the next start would not list.
  Connection details stored under an old id are carried over too; a source
  read that finds old ids reads the list first.
- The MAC itself stays in the secrets section with the other connection
  details, and in the `wyze://` URL only `streamd` sees.

