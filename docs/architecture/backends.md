# Backends

The engine talks to cameras and accounts through backends, one per brand
([brands.md](brands.md)), plus `demo`. Several brand backends can be active
at once (a Wyze account and, one day, a few RTSP cameras); demo mode
replaces them all. The stream server sits beside the backends: a backend
tells the engine what to stream, the stream server streams it.

```ts
type BrandId = string; // "wyze", "demo", later "rtsp", "ring", ...

interface Backend {
  brand: BrandId;
  label: string;                                        // "Wyze"
  setup: SetupSpec;                                     // how a person connects this brand
  capabilities: readonly Capability[];                  // every capability any of its cameras can have
  sessionSettings?: readonly Capability[];              // settings it sends over the camera session, not setProperty

  // Required: every brand
  login(fields: Record<string, string>): Promise<LoginResult>; // may ask for a code
  verify?(code: string): Promise<void>;
  logout(): Promise<void>;
  status(): Promise<BrandStatus>;                       // signed in, account label
  cameras(): Promise<Camera[]>;                         // model.ts types, never raw responses
  sources(opts?: { fresh?: CameraId[] }): Promise<StreamSource[]>; // secret: stream server only
  streamSource?(camera: CameraId, path: StreamPath): Promise<StreamSource | null>; // secret: one fresh source on demand

  // Optional: only what the brand really supports, matched by capabilities
  settings?: { [G in SettingsGroup]?: (camera: CameraId, options: { fresh: boolean }) => Promise<SettingsSnapshot<G>> };
  setImage?(id: CameraId, update: ImageUpdate): Promise<void>;
  setProperty?(id: CameraId, prop: CameraProperty, value: unknown): Promise<void>;
  runAction?(id: CameraId, action: CameraAction): Promise<void>;
  events?(query: EventQuery): Promise<CameraEvent[]>;
  event?(id: EventId): Promise<CameraEvent | null>;    // one event by id, null if unknown; without it core searches events
  eventMedia?(id: EventId, kind: "thumbnail" | "clip"): Promise<EventMedia>; // { data, mimeType }
  deleteEvents?(ids: EventId[]): Promise<void>;
  thumbnail?(id: CameraId): Promise<Picture | null>; // latest cloud thumbnail, camera.snapshot's fallback
  accountInfo?(): Promise<AccountInfo>; // email, name, plan for account.get; not a capability
}

type SetupSpec =
  | { kind: "account"; fields: SetupField[]; secondFactor: boolean } // sign in once, cameras listed for you
  | { kind: "per_camera"; fields: SetupField[] };                    // add each camera by hand

type SetupField = { name: string; label: string; secret: boolean; hint?: string };
```

- The engine never calls an optional method on a camera that lacks the
  matching capability; it answers `not_supported` first. A brand that
  declares a capability (in `capabilities`) must implement the method
  behind it (`CAPABILITY_METHODS` in `backend.ts`: settings through
  `setProperty`, restart, siren, pan and tilt through `runAction`, events
  through `events`, `eventMedia` and `deleteEvents`; quality, talk,
  snapshots and stream paths come from the stream server), and
  `brands.test.ts` checks that for every registered backend and demo.
- `sessionSettings` is optional. A brand that sets night vision, the
  status light or flip over the camera's stream session (Wyze's
  K-commands, not its cloud) lists them there; those commands then go to
  `StreamServer.setting` instead of `setProperty`, and `brands.test.ts`
  does not ask for `setProperty` behind them. `logo` has no backend
  method at all: it always goes over the session. `onSession(backend,
  capability)` in `backend.ts` is the one rule
  ([stream-server.md](stream-server.md#settings)).
- `event` is optional and not a capability. A brand that can read one
  event cheaply by id (Wyze: one camera, a narrow time window) implements
  it, and `event.get` and `event.clip.save` use it. It returns null for an
  event the brand does not have. A backend without it (demo today) falls
  back to searching its `events` list for the id.
- `streamSource` is optional and not a capability. A brand whose sources
  expire (Wyze's WebRTC path: a pre-signed signaling URL and ICE
  credentials that last minutes) implements it to hand the engine one
  fresh source for one camera and path, on demand: when the camera
  reports `expired` or a signaling `auth`, or a viewer's arrival would
  start a new dial with a source past or near its expiry (never for a
  viewer joining an open session), and for the fallback to WebRTC
  ([stream-server.md](stream-server.md#kvs-source)). It returns null when
  the brand has no source for that camera and path now. It is secret
  exactly as `sources` is. Without it the engine reads `sources` again.
- `src/core/brands/index.ts` registers each brand as
  `{ brand, label, create(deps) }`. The host passes `deps`: the brand's own
  section of the `SecretStore` and, in tests, a fake `fetch`.
- The engine takes a list of backends and asks every signed-in one for its
  cameras; a command reaches the backend that listed a camera with
  `ctx.backendFor(id)`. Demo cameras carry the brand they imitate, so the
  engine never routes by `camera.brand`.
- `StreamSource` (a private camera source with its credentials) is the one
  secret type. Only `session.ts` and the stream server client touch it; no
  command returns it, and a test fails if a command's result schema
  includes any of its fields.
- Wyze has a polished sign-in page ([../ux/pages/sign-in.md](../ux/pages/sign-in.md)).
  Other brands get a generic form built from `SetupSpec` in Settings.

## Settings groups

The `alerts` reader serves Notifications and both optional alarm sound
fields together. Demo Driveway and Backyard offer both, Nursery offers
smoke only and Front door offers push alone. Each alarm has its own
write capability. [Wyze evidence](../wyze-api/settings-cloud.md) supports
no recognition mapping yet, so its reader omits both fields and the
backend advertises neither capability.

Each backend can register individual readers in `Backend.settings`, for
example `settings.alerts`. A missing reader or a group with no applicable
fields answers `not_supported`. A reader checks the camera and account,
maps the response to [field states](data-model.md#per-camera-settings)
and validates the snapshot against the feature schema. Check the returned
camera and group against the request. Keep raw ids, unknown bits, URLs
and credentials inside the adapter. Use a safe error for invalid responses.

The demo implements `setDetection` for the five additional
[Detection fields](commands.md#detection-controls-m810-demo-only).
It rechecks capability, availability, limits and choices at dispatch.
The existing motion master keeps its own `setProperty` route. Wyze reports
the five new fields as unknown pending [cloud](../wyze-api/settings-cloud.md)
or [session](../wyze-api/settings-session.md) evidence.

`fresh: true` asks the reader to bypass its cached value, still respecting
rate limits. Report a temporary read failure separately from support.
Reading a group grants no permission to change it or run an action.
Recheck the camera's current capabilities and the parsed field with
`validateSettingWrite` before dispatch. Use explicit typed backend
operations for coupled or structured edits. Keep existing `setProperty`
and session routes for their established controls. Register new write
capabilities with their implementing methods and demo tests when they land.

### Doorbells

The demo `settings.doorbell` reader derives chime choices from installed
hardware even while the chime is off. `setDoorbell` checks the selected
field, capability, session and expected value again at dispatch. A chime
edit only changes configuration. A ring edit only changes the stored
preference for presses. Neither sends an action or plays a sound.

Wyze exposes app guidance independently of write capabilities. Its
[release notes](https://support.wyze.com/hc/en-us/articles/360024852172-Release-Notes-Firmware)
document calls and Quick Replies on the original Video Doorbell. For v2
we show only [call instructions](https://support.wyze.com/hc/en-us/articles/26141395081115-How-do-I-enable-VOIP-calls-on-Wyze-Video-Doorbell-v2).
Neither has a [verified chime or ring route](../wyze-api/settings-session.md#doorbell-and-time-m818-m819).
Push master support alone grants neither setting.

### Detection zone

The optional `settings.zone` reader and `setDetectionZone` operation
translate between display-order masks and the device's own grid. Include
the camera, geometry, rotation and pose in the opaque view identifier.
Recheck it and both coupled values at dispatch. Keep masks in memory,
outside camera summaries, errors and logs.

[Demo profiles](../../src/core/demo/camera-zone.ts) use invented active-high
sensor rows starting at top left. Driveway and Garage use 16 × 9 and Front
door 9 × 13, most significant bit first. Nursery uses 13 × 7, least
significant bit first. Zero pad the last byte. A 180° flip reverses both
axes. [Wyze geometry and retention](../wyze-api/settings-session.md)
remain unverified, so no real reader, capability or setter is registered.

### Pan settings

Only demo Nursery registers the [Pan settings](commands.md#ptz-commandsptzts-needs-ptz-unless-noted)
profile. Its tracking flag and Home destination use the existing demo
camera state and presets. Center is the default. Speed 1 to 9, tracking
and Pan Scan simulate configuration only. The clip keeps playing unchanged.
The waypoint list has its own read capability. It confers no movement
or write permission.

The queued writer and demo backend both check the operation and revision.
The revision covers settings, waypoints, orientation, virtual pose and zone.
Pan Scan changes the zone flag in the same operation and keeps the packed
mask. Verify the scan flag, zone flag and mask revision on a fresh read.
A scan transition or reset advances the view generation. A single delayed
read may check an unexpected result again. Never replay a write.
[Wyze evidence](../wyze-api/settings-session.md#pan-m817) qualifies
no new route.

### Event rules

For [event rules](commands.md#event-rules), `Camera.ruleTypes` lists
eligible search categories only. The demo intersects model choices with
an invented camera assignment. The `rules` group holds the selections.
Only `event_rules` enables `setRules`. Recheck the session, target,
permissions and baseline at dispatch and patch only offered choices,
preserving unknown flags. Real Wyze offers neither this group nor its
setter. See [cloud evidence](../wyze-api/settings-cloud.md#record-and-notify).

### microSD storage

The demo storage reader (`settings.storage`) uses the fixture card's
capacity and free space. Its `cardRevision` changes on card replacement
or scenario reset, even at identical capacity. The revision is local
to demo and contains no device identifier. `setSdRecording` checks
`sd_recording`, the same ready card, prior configuration and allowed
modes at dispatch.

Only the invented Driveway and Nursery profiles explicitly grant
`sd_format`. Backyard allows local recording without format permission.
The dedicated `formatSd` method rechecks the target and grant, clears
only the in-memory used space and advances the revision. It preserves
local recording preferences, recorded sound and events. Account changes
and replacement cameras also invalidate outstanding revisions. The generic
action dispatcher rejects format requests. No real backend offers these
storage operations pending
[session evidence](../wyze-api/settings-session.md#microsd-m813-m814).

### Image and audio

The [image group](../../src/core/settings-groups/camera-image.ts) uses
`setImage` for the night threshold, infrared lights, timestamp and recorded
sound. Demo keeps these values per camera outside the list summary. The
other four controls keep their property and session routes, with readback
from the same fields used for the camera summary. A session edit requires
a live stream. No edit starts or changes a stream. The
[session inventory](../wyze-api/settings-session.md#image-and-recorded-sound-m815)
lists the evidence still needed before granting any of these on hardware.

### Lighting

`setLightPolicy(id, policy, expected, assertCurrent)` is a
separate operation from `setProperty` for manual spotlight or floodlight
output. Demo checks the camera, session, expected values and available
choices again before replacing a policy in memory. Driveway and Backyard
offer smart and custom events. Backyard also offers ambient light.
Other demo lights offer All motion. No Wyze model currently qualifies for
any of these operations. See [lighting evidence](../wyze-api/settings-cloud.md#lighting).

## `wyze`

The live Wyze backend, in `src/core/brands/wyze/`, over the Wyze client
([wyze-client.md](wyze-client.md)). Account setup with a second factor.
Every capability a model supports, and `wyze://` sources (TUTK on the LAN;
the WebRTC path waits on [M0](../m0-proof-of-concept.md)).

## `demo`

In-memory invented cameras that behave: turning one off shows Camera off,
the siren "sounds" for 30s, Pan cameras move (the demo clip pans its crop),
events appear every few minutes. Writes apply to the fixtures. Every command
works in demo mode, and fixtures stay in step with the model.

Demo cameras carry the brand they imitate, so the UI shows the same
controls it would for real ones. One is a video-only camera, so hiding
unsupported controls is tested too.

| Name | Brand | Model | Path | State |
| --- | --- | --- | --- | --- |
| Front door | wyze | Video Doorbell v2 | TUTK, LAN | Live, frequent motion |
| Driveway | wyze | Cam v4 | WebRTC (fallback) | Live |
| Backyard | wyze | Cam v3 (Floodlight accessory) | TUTK, LAN | Live, night vision |
| Nursery | wyze | Cam Pan v3 | TUTK, LAN | Live, pan and tilt |
| Garage | wyze | Cam v3 Pro | TUTK | Offline |
| Living room | wyze | Cam OG | WebRTC | Camera off |
| Shed | rtsp | Generic RTSP | RTSP | Live, video only |

Video comes from bundled clips we render ourselves (no real footage), looped
by the stream server.

The code is in `src/core/demo/`:

- `fixtures.ts`: the account, the seven cameras, their stream facts
  (path, route, codec, HD and SD sizes), the extras the model has no field
  for (siren, pan and tilt position and presets,
  motion tracking, SD card, latest firmware) and three days of invented
  events. Ids use locally administered MACs (`wyze:02DE...`) and addresses
  come from the documentation range `192.0.2.0/24`. Between them the
  cameras cover every capability; Shed has none.
- `backend.ts`: `createDemoBackend({ clock, seed, scenario, slowMs, clipsDir })`.
  Writes check the camera's capability (`not_supported`) and reachability
  (`camera_offline`), then apply. A restart or firmware update shows
  `connecting` for 10s, the siren stops after 30s, and Front door records an
  event every 6 minutes while motion detection is on. `extras(id)` and
  `account()` expose what `Camera` does not hold. Event thumbnails are the
  camera's scene as a PNG. Event clips are short MP4s cut from each scene's
  demo clip (`test/fixtures/demo/events/<scene>.mp4`, made by
  `scripts/demo-clips.mjs --events`) and read from `clipsDir`: the repo's
  folder in development, `<resources>/demo/` in a package. Without
  `clipsDir`, or with the file missing, a clip answers `not_supported`.
- `streams.ts`: `createDemoStreams(backend)`, a `StreamServer` over the same
  world, so stream status follows the cameras: `offline`, `off`,
  `connecting` during a restart, else the stream's own state with its path,
  route, codec, size for the chosen quality, and an fps and kbps that wander
  a little. With the host's stream server (`server`) online cameras stream
  their demo clip through `cam-ui-streamd`; without one, `connect` answers
  `stream_error` and live numbers are simulated. Hosts and the
  testkit create the pair together.
- `scenes.ts`: one illustrated SVG scene per camera (the mockups' six plus
  the Shed), with a night (grayscale infrared) variant and an optional
  timestamp, as placeholder pictures until there is video.
- `scenario.ts`: `default`, `all_live`, `reconnecting` (Driveway drops),
  `states` (one camera in each state, Front door with motion, for the wall),
  `empty` (no cameras), `slow` (every call waits about 1.5s) and
  `signed_out`. `setScenario` rebuilds the fixtures, undoing every write.

## Fakes

Each brand that calls a cloud API has a fake in `test/fake-<brand>/`.
`test/fake-wyze/` answers like the Wyze cloud for the endpoints we use, with
state, so the real client code (sign-in, the second factor, token refresh,
rate limits, property writes, events) is tested without touching Wyze.
Shapes come from [../wyze-api/endpoints.md](../wyze-api/endpoints.md) and
redacted captures the maintainer provides. `pnpm dev:fake` runs the app
against it with the demo clips for video.
