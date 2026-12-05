# Data model

Cam UI's own types, in `src/core/model.ts`. Commands return these, never raw
responses from a brand's API. They are the same for every brand
([brands.md](brands.md)); what differs is which capabilities a camera has
and which values are `null`. Field mappings from Wyze are filled in as the
client is built and checked against redacted captures.

```ts
type BrandId = string; // "wyze", "demo", later "rtsp", ...

// "<brand>:<the brand's own id>", e.g. "wyze:2CAA8E000000" (Wyze's MAC,
// uppercase, no separators). Stable across restarts and renames.
type CameraId = string;

// What a camera can do beyond live video, which every camera has.
// Every camera-scoped command names the one it needs (commands.md).
type Capability =
  | "quality" | "talk" | "snapshot" | "stream_path"
  | "rename" | "power" | "restart" | "firmware"
  | "motion_detection" | "notifications" | "night_vision" | "status_light" | "flip"
  | "spotlight" | "floodlight" | "siren"
  | "ptz" | "ptz_presets" | "ptz_tracking"
  | "sd_card" | "events" | "event_clips" | "event_delete";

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
  camera: CameraId;
  state: CameraState;
  path: StreamPath | null;
  reason?: "model" | "override" | "fallback";
  route: "lan" | "relay" | null;
  codec: "h264" | "h265" | null;
  width: number | null; height: number | null;
  fps: number | null; kbps: number | null;
  // Players attached in the stream server; null when no stream server
  // counts them (simulated demo status). kbps is the source's bitrate over
  // the last second, null until first measured; it does not need a viewer.
  viewers: number | null;
  since: string | null;
  lastError: { code: string; message: string; at: string } | null;
};

type CameraEvent = {
  id: string;
  camera: CameraId;
  at: string;
  type: "motion" | "sound" | "person" | "vehicle" | "pet" | "package" | "other";
  durationSec: number | null;
  hasClip: boolean;
};

// Secret. Only session.ts and the stream server client use it. The URL
// carries the credentials (for Wyze: IP, p2pId, enr, MAC, model).
type StreamSource = {
  camera: CameraId;
  url: string;              // a go2rtc source URL: "wyze://...", "rtsp://..."
  path: StreamPath | null;
};
```

`model.ts` also holds the types around these: `BrandStatus` and
`LoginResult` (sign-in), `CameraProperty`, `CameraAction` and `EventQuery`
(the optional backend methods), `AppSettings` and `CameraPrefs`
(`settings.json`: groups, per-camera hidden, group, order, local name and
path override, snapshot folder, access levels, Reveal secrets and Allow
camera images) and `HostEvent`. `CAPABILITIES` and `CAMERA_STATES` list the
unions' values for tests.

Command results that join the model with local settings:

```ts
// camera.list and camera.get: the brand's camera, the app's local choices
// (settings.json) and its stream state.
type CameraView = Camera & {
  displayName: string;      // the local name when set, else the brand's
  localName: string | null;
  state: CameraState;       // from the stream server, else from online and on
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
