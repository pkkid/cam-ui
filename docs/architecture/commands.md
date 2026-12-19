# Commands

Everything a person can do in Cam UI is a command. The window, the `cam-ui`
CLI and the MCP server list the same registry and call the same
`engine.execute`. This page is the source of truth for command ids: the
spec, the effects, confirmation, error codes and the catalogue. It follows
Mesh UI's `docs/architecture/commands.md`; where this page is silent, that
one's rules apply.

## The spec

```ts
type Effect = "query" | "write" | "disruptive" | "destructive";

type CommandSpec<P extends z.ZodTypeAny, R> = {
  id: string;                 // "camera.restart"
  label: string;              // "Restart camera", English UI label
  description?: string;       // one or two sentences; becomes the MCP tool description
  icon?: string;              // lucide icon name for the palette and menus
  params: P;                  // zod schema, also the JSON Schema for CLI and MCP
  effect: Effect;
  scope?: "camera" | "account" | "app"; // default "camera"
  surfaces?: ("ui" | "cli" | "mcp")[];  // default all three
  topic?: Topic;              // query: cache topic it reads
  invalidates?: Topic[];      // write: topics to refresh after success
  needs?: Capability | null;  // camera scope: the capability it needs; null when every camera can
  sensitive?: "secret" | "image"; // result holds a credential, or a picture from a camera
  access?: "full";            // the CLI and MCP need Full access whatever the effect
  poll?: number;              // query: poll interval in seconds, from src/core/poll.ts
  demoOnly?: true;            // registered only when the demo backend is active
  confirmMessage?(ctx, params): Promise<string>;     // disruptive and destructive
  confirmWhen?(ctx, params): Promise<string | null>; // write: the message when this run reduces monitoring
  run(ctx: CommandContext, params: z.infer<P>): Promise<R>;
};
```

- `run` returns plain JSON from the model (`src/core/model.ts`), never a raw
  brand response, and never a key, token, `enr` or source URL.
- `ctx` gives `ctx.backends` (every active backend: the registered brands,
  or demo alone), `ctx.backendFor(cameraId)` (the backend that lists that
  camera), `ctx.streams` (the stream server client), `ctx.camera` (the
  camera the `camera` param resolved to), `ctx.cameras()`, `ctx.resolve`
  (a Ref to its camera), `ctx.require(camera, capability)`,
  `ctx.settings`, `ctx.now()`; `ctx.session` joins them in M3. Commands
  never call `fetch`.
- The engine resolves a `camera` param itself: the command's `run` gets the
  camera id in `params.camera` and the camera in `ctx.camera`. A name
  matches the brand's name or the local name from `app.cameras.set`.
- `needs` names a camera capability from the model (`ptz`, `spotlight`,
  `siren`, `events`, ...). The engine answers `not_supported` when the
  camera lacks it, before any confirm or backend call, and the UI hides the
  control. Commands that find their camera another way (`event.get` from
  an event) call `ctx.require(camera, capability)`, which answers the same. This is how commands stay brand-neutral: they never check the
  brand, only the capability ([brands.md](brands.md)).
- `surfaces` limits where a command is offered. `stream.connect` is `ui`
  only (it carries WebRTC signaling for the window), and so is
  `event.media` (the bytes behind the window's `cam-media://` refs). Sign-in commands are
  `ui` and `cli`, never `mcp`.
- One file per area in `src/core/commands/<area>.ts`. `registry.ts` fails at
  startup on a duplicate id, and `spec.test.ts` fails on a camera-scoped
  command without `needs` (`null` when every camera can run it).

## Naming

- Dotted lowercase: `area.verb` or `area.object.verb` (`camera.list`,
  `camera.restart`, `camera.night_vision.set`). Multi-word parts use
  `snake_case`.
- Verbs: `list`, `get`, `set`, `add`, `remove`, `create`, `delete`, plus
  plain verbs for actions (`restart`, `on`, `off`, `move`, `start`, `stop`).
- MCP tool names replace dots with underscores: `camera.ptz.move` becomes
  `camera_ptz_move`.
- Labels are short sentence case ("Restart camera", "Sound siren").

## Params conventions

- `camera: Ref` on every camera-scoped command: an id (`wyze:3f9a0c41be`)
  or an exact, case-insensitive name. An ambiguous name
  fails with `bad_params` and lists the matches.
- Bulk actions take `cameras: Ref[]` (1 to 50) and return one entry per
  camera, so a partial failure is visible.
- `confirm?: boolean` is added by the registry to every `disruptive` and
  `destructive` schema (required in the MCP input schema). Commands never
  declare it.
- Times are ISO 8601 UTC strings; durations are whole seconds; bitrates
  kbps; sizes bytes.

## Effects

Mesh UI's four effects, with the test rewritten for cameras. The question is
"does this stop the cameras watching, or disturb the people around them?",
where Mesh UI asked "does a device go offline?".

| Effect | Meaning | Confirm | MCP hints |
| --- | --- | --- | --- |
| `query` | Reads only. Safe to repeat. Snapshots and clips are queries. | no | `readOnlyHint: true`, `idempotentHint: true` |
| `write` | Changes something reversible, and every camera keeps watching and nobody nearby is disturbed: rename, night vision, spotlight, status light, pan and tilt, quality, app settings, turn a camera on, stop a siren. | no | `readOnlyHint: false`, `destructiveHint: false` |
| `disruptive` | Stops a camera watching or alerting, or disturbs people near it, but can be reversed: it comes back on its own (restart, firmware update) or one action in the app puts it back (turn on, motion detection on). Sounding the siren is disruptive. | `confirm: true` | `destructiveHint: true` |
| `destructive` | Cannot be undone from the app: recordings are deleted, the SD card is formatted, a camera is removed from the account. Getting back means a person sets it up again by hand, or the footage is gone. | `confirm: true` | `destructiveHint: true` |

**Picking an effect, in order:** every camera keeps watching, nobody is
disturbed and it is reversible, `write`. It cannot be undone from the app,
`destructive`. Otherwise `disruptive`. A command that stops watching on
purpose (turn off, motion detection off) is `disruptive` or a
`confirmWhen` write; the command that brings it back stays a `write`.

## Confirmation

- The engine checks before `run`: a `disruptive` or `destructive` command
  without `confirm: true` returns `needs_confirm` with a message for people:
  "Turns off Nursery. It stops streaming, recording and detecting motion
  until you turn it back on."
- **`confirmWhen` writes** ask only when this run reduces monitoring:
  `camera.motion_detection.set`, `camera.notifications.set`,
  `camera.smoke_alarm.set` and `camera.co_alarm.set` with
  `enabled: false`, and `camera.detection_zone.set` when any previously
  watched square is excluded. Changing Pan Scan and resetting position
  also ask because the camera can miss motion. `camera.ptz_tracking.set`
  never asks.
- The UI confirms in its dialog, the CLI needs `--confirm`, MCP agents pass
  `confirm: true` themselves. Never remembered between calls.

## Results and error codes

```ts
type ExecuteResult<R> =
  | { ok: true; result: R }
  | { ok: false; error: { code: ErrorCode; message: string; detail?: ErrorDetail } };
```

| Code | When |
| --- | --- |
| `unknown_command` | No spec with that id, or not offered on this surface. |
| `bad_params` | zod validation failed, a `Ref` matched nothing or several cameras, a value is out of range. |
| `needs_confirm` | `disruptive` or `destructive` without `confirm: true`, or a `confirmWhen` write that would reduce monitoring. |
| `access_denied` | The CLI or MCP access level does not allow it, or a `sensitive` command while its switch is off. |
| `not_signed_in` | No session for the brand the command needs, or it is dead after a refresh attempt. `detail.brand` says which. |
| `needs_verification` | Sign-in needs a verification code (`auth.login.verify`). |
| `not_supported` | The camera lacks the capability (no siren, not a Pan model, a brand without events). |
| `camera_offline` | Wyze or the stream server reports the camera offline. |
| `rate_limited` | The local budget or Wyze's limit was hit. `detail.retryAfterSec` set. |
| `brand_error` | The brand's API answered with an error. `detail` holds the brand, its code and message. |
| `stream_error` | The stream server failed to connect (timeout, DTLS failure, signaling failure, a refused source). `detail.path` says which. |
| `network_error` | Timeout, DNS or TLS failure, no connectivity. |

Messages are short, plain English, and never include tokens, keys, `enr`,
request headers or raw bodies.

## Catalogue

Status column: **v1** is planned for the first releases, **later** is
designed but waits on research ([../open-questions.md](../open-questions.md)).
The Needs column is the capability the camera must have (`needs`); `-`
means every camera can. Today only Wyze cameras have the extras.

### auth (`commands/auth.ts`, scope account, surfaces ui and cli)

`auth.login.start` takes `brand` and `fields`, an object of strings whose
names come from the brand's `SetupSpec` ([backends.md](backends.md)): every
field is required and no other is accepted (`bad_params`, naming the field's
label, never a value). Fields marked `secret` never reach a result or an
error; a brand failure that repeats one becomes "<Brand> did not accept the
sign-in." The audit log removes them by name. `auth.login.start` and
`auth.login.verify` answer `{ brand, state: "signed_in", account }`, or
`{ brand, state: "needs_verification", hint, offered }` (`offered`: `totp`,
`sms`, `email`, as the brand reports), which is a success: the window and
the CLI then ask for the code. A brand that never asks for a code answers
`not_supported` to `auth.login.verify`; with no sign-in waiting it answers
`bad_params`. While a sign-in waits for its code the brand counts as signed
out (`auth.status` shows `pending`). All three are `write`, offered on ui and cli,
never MCP, and emit `session.changed` when the session starts or ends.

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `auth.status` | query | | Per brand: signed in, account label, key id (last 4 only), session age, plus a one-line message (demo mode, or no brand set up or signed in) | v1 |
| `auth.login.start` | write | `brand`, `fields` (Wyze: `email`, `password`, `keyId`, `apiKey`) | Signs in. May answer state `needs_verification` | v1 |
| `auth.login.verify` | write | `brand`, `code` | Finishes a sign-in that asked for a code | v1 |
| `auth.logout` | write | `brand` | Signs out of that brand and forgets its tokens and camera keys on this computer | v1 |

### account (`commands/account.ts`, scope account)

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `account.get` | query | `brand?` | Per brand, signed in or not: email, name, camera count, plan; for Wyze, Cam Plus state (read only, never upsold). From the backend's optional `accountInfo`. Also the brand's `setup` (its `SetupSpec` as `SetupView`: field names, labels, `masked` for `secret`, second factor; never a value), which Settings builds its sign-in from | v1 |

### camera (`commands/camera.ts`)

| Id | Effect | Params | Needs | Notes | Status |
| --- | --- | --- | --- | --- | --- |
| `camera.list` | query | `group?` | - | Every camera from every signed-in brand, in wall order, with brand, state, model, capabilities, stream path and the local name, group and hidden flag (`CameraView`). An unknown group is `bad_params`. Poll 60s | v1 |
| `camera.get` | query | `camera` | - | One camera, with firmware, IP, signal, settings. Like `camera.list`, may include `guidance` with a companion app label and static help topic IDs. These grant no capabilities and carry no account data | v1 |
| `camera.settings.get` | query | `camera`, `group`, `fresh?` | group reader | One typed group on demand. No polling. See below | M8 |
| `camera.import` | write | `brand?` | - | Re-reads cameras and their stream sources from the brand (Wyze: connection keys) and stores them locally. Runs after sign-in and on `stream_error` auth failures. Answers each camera "Ready, local" (a stream source exists) or "Not supported", never a key | v1 |
| `camera.snapshot` | query | `camera`, `out?` | `snapshot` | A live frame from the Cam UI window's `<video>` when it plays the camera, else the brand's cloud thumbnail (`Backend.thumbnail`); `source` and `ageSec` say which. `sensitive: "image"`. The window saves to the snapshot folder; the CLI writes a file (`out`, CLI only); MCP returns an image. Neither: `not_supported`. In `commands/snapshot.ts` | v1 |
| `camera.rename` | write | `camera`, `name` | `rename` | Renames in the brand's account (the Wyze app shows it too). Cameras without `rename` are renamed locally with `app.cameras.set` | v1 |
| `camera.on` | write | `camera` | `power` | Turns a camera back on. Works on a camera that is off; an offline one answers `camera_offline` | v1 |
| `camera.off` | disruptive | `camera` | `power` | Privacy mode: stops streaming, recording and detection (and a sounding siren) | v1 |
| `camera.restart` | disruptive | `camera` | `restart` | Offline for about a minute | v1 |
| `camera.detection_zone.set` | write, `confirmWhen` coverage shrinks | `camera`, `enabled`, `mask`, `expected` | `detection_zone` | Returns the verified zone snapshot. Demo only | M8 |
| `camera.motion_detection.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected?` | `motion_detection` | Off stops motion events and alerts, so it asks | v1 |
| `camera.rules.set` | write, `confirmWhen` on reductions | `camera`, `expected`, `value` | `event_rules` | Save an event recording and alert draft. Returns the verified rules snapshot. Demo only | M8 |
| `camera.notifications.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected?` | `notifications` | The brand's push notifications for this camera; off asks | v1 |
| `camera.smoke_alarm.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected` | `smoke_alarm` | Listen for a smoke alarm sound. Demo only | M8 |
| `camera.co_alarm.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected` | `co_alarm` | Listen for a carbon monoxide alarm sound. Demo only | M8 |
| `camera.night_vision.set` | write | `camera`, `mode: auto\|on\|off`, `expected?` | `night_vision` | Over the camera session (`StreamServer.setting`) when the backend lists it in `sessionSettings`, else `setProperty` | v1 |
| `camera.night_switch.set` | write | `camera`, `mode: dusk\|dark`, `expected?` | `night_switch` | Automatic night vision only. Dusk switches earlier | M8 |
| `camera.infrared.set` | write | `camera`, `mode: far\|near\|off`, `expected?` | `infrared` | Use the reported subset when night vision is Auto or On | M8 |
| `camera.timestamp.set` | write | `camera`, `enabled`, `expected?` | `timestamp` | Show the timestamp independently of the logo | M8 |
| `camera.chime.set` | write, `confirmWhen` off | `camera`, `type`, `expected` | `chime` | Set the installed indoor chime without ringing it | M8 demo |
| `camera.ring_notifications.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected` | `ring_notifications` | Push alerts for doorbell presses only | M8 demo |
| `camera.record_sound.set` | write, `confirmWhen` off | `camera`, `enabled`, `expected?` | `record_sound` | Include camera sound in recordings. Turning it off asks first | M8 |
| `camera.status_light.set` | write | `camera`, `enabled`, `expected?` | `status_light` | Routed as night vision | v1 |
| `camera.flip.set` | write | `camera`, `flipped`, `expected?` | `flip` | Rotates the picture 180 degrees. Routed as night vision | v1 |
| `camera.logo.set` | write | `camera`, `enabled`, `expected?` | `logo` | Shows or hides the brand's logo on the picture; always over the camera session. `settings.logo` | v1 |
| `camera.spotlight.set` | write | `camera`, `on` | `spotlight` | Immediate output. `settings.spotlight` | demo only |
| `camera.floodlight.set` | write | `camera`, `on` | `floodlight` | Immediate output. `settings.floodlight` | demo only |
| `camera.light_policy.set` | write | `camera`, `expected`, `policy`, `confirm?` | `light_policy` | [Lighting policy](#lighting-policy). Returns the verified lights snapshot | demo only |
| `camera.siren.start` | disruptive | `camera` | `siren` | Loud; Wyze (and the demo) stop it after about 30s | v1 |
| `camera.siren.stop` | write | `camera` | `siren` | | v1 |
| `camera.firmware.update` | disruptive | `camera` | `firmware` | Restarts the camera | later |
| `camera.sd.get` | query | `camera` | `sd_card` | Fresh storage snapshot including card status and space | M8 demo |
| `camera.sd_recording.set` | write | `camera`, `enabled`, `mode`, `expected` | `sd_recording` | Local recording only. Confirm stopping or narrowing coverage | M8 demo |
| `camera.sd.format` | destructive | `camera`, `cardRevision` | `sd_format` | Erases the demo card. Requires Full access on CLI/MCP and the typed display name in the window | M8 demo |

The controls from `camera.rename` to `camera.siren.stop` call the camera's
backend (`setProperty` or `runAction`), invalidate `cameras` (and `streams`
for power and restart, `events` for a rename, since `event.list` shows the
name), and answer a `CameraChange`: `{ camera, name,
setting, value, message }`, where `setting` is the `Camera.settings` field
(or `name`, `on`, `restart`, `siren`), `value` the requested value (null for a
restart) and `message` one line for people ("Night vision on for
Driveway."), which the CLI's table output prints alone. An offline camera
answers `camera_offline`, except to `camera.rename`, which changes only the
brand's account; in the demo one that is off also does, except to
`camera.on` and `camera.rename`. Messages and confirms use the local name when there is one.

Power, restart and siren commands acknowledge the request only. For
example, the CLI prints “Requested restart of Driveway.” MCP returns the
same message. A successful request cannot confirm power, sound or recovery.
Check reported camera and stream state separately.

### Per-camera settings contracts (M8)

Call `camera.settings.get` with `{ camera, group: "alerts" }`. The
[typed snapshot](data-model.md#per-camera-settings) carries
`fields.notifications`. For `group: "detection"` use
`fields.motionDetection`. The registered groups also include `image` and
`lights`. A missing [reader](backends.md#settings-groups) or no visible
fields returns `not_supported`. Pass `fresh: true` in the params for
Refresh or Retry. The engine's third argument `{ fresh: true }` does the
same. No device properties for other cameras are needed.

For `group: "image"`, the fields are `nightVision`, `nightSwitch`,
`infrared`, `statusLight`, `flipped`, `timestamp`, `logo` and
`recordSound`. Each setter accepts its own last confirmed value as
`expected`. Use only reported choices. A fresh read checks the mode and
permissions in the camera queue before one write. A second fresh read
verifies the result, with at most one delayed recheck. A changed mode
is reported in the error message. Refresh the group before editing again.
These controls are [demo only](../wyze-api/settings-session.md#image-and-recorded-sound-m815).

For a draft, pass the camera **id** from the snapshot, the new boolean
`enabled` and the previous supported boolean `expected` (including false)
to `camera.notifications.set` or `camera.motion_detection.set`. Keep the
draft while confirming. Disabling needs `confirm: true` after approval
(`--confirm` in the CLI). Omitting `expected` preserves direct setters.
Use one pending edit per camera and field across views. Discard replies
after a navigation, camera or account change.

- For these two switches a fresh read confirms `CameraChange.value`.
  The Notifications warning names the camera and the risk of missed push
  alerts. The effects on other accounts and actual delivery remain unknown.
- On `brand_error` with `error.detail.setting.state` equal to `conflict`
  (before sending) or `mismatch` (after sending), show `setting.actual`,
  retain the draft and offer reload.
- For `state: "unverified"` preserve the prior confirmed value and draft.
  The reason is `timeout`, `partial` or `read_failed`. Offer a read-only
  refresh. Respect `rate_limited` and `detail.retryAfterSec`. Never
  resubmit automatically. Session loss clears the edit.
- A disabled or hidden field grants no write access. An unavailable
  value never means off. A matching read confirms configuration only.

#### Detection controls (M8.10, demo only)

Read `camera.settings.get` with `group: "detection"`. Each edit requires
`camera` and the field's current `value` as `expected`. Use the returned
`min`, `max` and `step` from the minimum for each integer separately.
Use only the returned `choices` for `warningSound`. The motion master
continues to use `camera.motion_detection.set`.

| Command | Effect | Additional params | Capability | Field |
| --- | --- | --- | --- | --- |
| `camera.motion_sensitivity.set` | write, confirm a decrease | `value` integer | `motion_sensitivity` | `motionSensitivity` |
| `camera.sound_sensitivity.set` | write, confirm a decrease | `value` integer | `sound_sensitivity` | `soundSensitivity` |
| `camera.motion_tagging.set` | write | `enabled` boolean | `motion_tagging` | `motionTagging` |
| `camera.motion_warning.enable` | disruptive | `confirm: true` | `motion_warning` | `motionWarning` |
| `camera.motion_warning.disable` | write | none | `motion_warning` | `motionWarning` |
| `camera.warning_sound.set` | write | `sound` (`voice` or `tone`) | `warning_sound` | `warningSound` |

Selection never plays a preview or enables a warning. The engine checks
the baseline in the camera queue and sends a changed value once. A fresh
read confirms the `CameraChange` result, including numeric sensitivity.
A conflict or mismatch reports the actual value in the error message.
Refresh to read again after a failure. No new Wyze route is verified.

#### Registering new groups

- Define a group's fields in `src/core/settings-groups/camera-<feature>.ts`.
  Register its schema once in `settingsSnapshot` in that directory's
  `index.ts`. This supplies the query choices and backend reader types.
- Reuse existing setters and their `CameraChange` results. Add new setters
  for individual settings or coupled edits in `commands/camera-<feature>.ts`.
  Export its `commands` array once from `commands/index.ts` and add the
  IDs here with the implementation. Never expose a property writer.
- Declare `needs`, strict typed inputs, effect and confirmation on each
  spec. Revalidate the target, field and draft in the camera queue.
  Read-only or hidden fields reject writes with `not_supported`. Invalid
  values return `bad_params`. A temporary read error permits a read retry.
  Send once and verify with fresh data. Narrowing coverage, recording or
  alerts requires confirmation. Destructive actions need independent
  permission even when status is readable.

### Notifications and alarm sounds

The `alerts` group can also report `fields.smokeAlarm` and `fields.coAlarm`.
For each recognition setter, pass that field's supported value as
`expected`. A missing field grants no access. Disabling recognition needs
confirmation even when push is off. The engine checks a fresh baseline,
sends one property and verifies that same field before returning
`CameraChange`. Neither alarm changes the push master, event types,
sound-triggered recording, recorded audio or siren.

### Doorbells (M8.18, demo only)

Read `camera.settings.get` with `group: "doorbell"`. Use the camera id and
the edited field's last confirmed `value` as `expected`. For `chime`, choose
`type` from the reported `choices`. Front door offers `mechanical` and
`off`. For `ringNotifications`, send a boolean `enabled`. Either off change
requires `confirm: true` after approval. Neither changes push delivery
settings, event rules or phone calls. Both return a verified group snapshot.
On conflict or failed verification, refresh before editing again.

### Detection zone

Read `camera.settings.get` with `group: "zone"`. Copy the camera id and
build `expected` from the snapshot's `view`, `fields.enabled.value` and
`fields.mask.value` as `{ view, enabled, mask }`. Both fields must be
supported and the snapshot fresh. Each mask is a string of `columns × rows`
digits, left to right from the displayed top left, row by row. A 1
includes the square. Rotation is already applied. Table output summarizes
coverage. Use JSON or MCP to edit. Audit redacts both masks.

Pass `camera`, `expected`, the new `enabled` flag and `mask` to
`camera.detection_zone.set`. Enable at least one square or turn the zone
off with the saved mask unchanged. Off covers the entire picture. Removing
any coverage needs approval even if the count stays the same. Changes
access is required on CLI and MCP. A changed view or baseline blocks the
write. On conflict, mismatch or failed verification read again before
editing. Never automatically replay a save.

### Event rules

Read `camera.settings.get` with `group: "rules"`. For each field, copy
its `value` into `expected` and put the desired values in a separate
`value` object. Both contain the same five keys.

- `motion` and `sound` are recording booleans. Sound also drives the Sound
  row in the Record column.
- `mode` is `all` or `smart`. The `record` array holds the saved Smart
  motion types, even in All events mode.
- `notify` holds the alert types, including sound when selected. Each
  array contains unique entries from that field's `choices` only.

Use the snapshot's camera id. Turning off a trigger, switching from All
to Smart or removing any selection asks for confirmation. Neither master
switch is part of this edit. A stale baseline blocks the save. On partial
readback the error describes the observed fields. Refresh with a fresh
query before editing again. See [Event recording](../ux/pages/camera.md#event-recording).

### microSD storage (M8.13, demo only)

`camera.sd.get` uses the same reader and typed snapshot as
`camera.settings.get` with `group: "storage"`. Check `fields.status` for
`ready`, `full`, `absent` or `unreadable`. A failed read is unavailable.
`totalMb` and `freeMb` use decimal megabytes. Unknown space has no value.

For a ready, editable card, pass the snapshot's camera ID, the desired
`enabled` and `mode` (`continuous` or `events_only`) and an `expected`
object containing the prior values of `cardRevision`, `enabled` and `mode`.
Stopping or changing from continuous to events only needs confirmation.
This example uses the initial values on the demo Driveway camera.

```json
{"camera":"Driveway","enabled":true,"mode":"events_only","expected":{"cardRevision":1,"enabled":true,"mode":"continuous"},"confirm":true}
```

The result is a fresh snapshot verified against the same card. A stale
edit or changed card requires a reload. Never retry an uncertain write.
Local recording leaves cloud event rules and notifications alone. Reading
or changing recording grants no permission to erase the card.

### Format card (M8.14, demo only)

Read `camera.sd.get` and pass that camera and its current positive
`fields.cardRevision.value`. Only a ready card with known space and a
separate `sd_format` grant qualifies. All surfaces require explicit
confirmation. Use `--confirm` on CLI or `confirm: true` on MCP. The window
uses the exact display name on the selected camera's page. Duplicate
names must be disambiguated before using the window.

Settings writes recheck the host grant after waiting in the camera queue.
Formatting checks the account, selection, permission and revision again
at dispatch. Success returns a fresh storage snapshot with the new
revision and all space free. Interruption or a mismatched readback can
leave the outcome unverified. Refresh with `camera.sd.get` only. Never
replay an erase request. A new CLI invocation starts a new demo world.

### Lighting policy

Read `camera.settings.get` with `group: "lights"`. Build `expected` from the
current field values and `policy` from the edited values. Both require
`mode` (auto or manual), `brightness` (low or high), `trigger`
(all_motion, smart or custom) and `custom` (a unique, nonempty list from
the offered event choices for custom, otherwise an empty array). Include
the boolean `ambient` only when offered. Manual mode retains the trigger
for the next switch to Auto. The manual output is outside both objects.
Custom lighting triggers have their own choices and selections. Changing
them leaves the recording and notification lists in `rules` untouched.

For example, to change Driveway's demo brightness, run
`pnpm cam-ui run --demo camera.light_policy.set --params` with this JSON
as one argument.

```json
{
  "camera": "Driveway",
  "expected": { "mode": "auto", "brightness": "high", "trigger": "custom", "custom": ["person", "vehicle"] },
  "policy": { "mode": "auto", "brightness": "low", "trigger": "custom", "custom": ["person", "vehicle"] }
}
```

Switching Auto to Manual, narrowing All motion, switching between Smart
and Custom, or removing a selected automatic trigger needs confirmation.
A stale baseline or differing readback returns `brand_error`. Reload the
group before editing again. A failed verification permits a fresh read
only. The setter never requests lamp output.

### ptz (`commands/ptz.ts`, needs `ptz` unless noted)

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `camera.ptz.move` | write | `camera`, `direction: up\|down\|left\|right`, `steps?` | One step per call; the UI repeats while held | v1 |
| `camera.ptz.goto` | write | `camera`, `pan`, `tilt` | Absolute position in degrees | v1 |
| `camera.ptz.home` | write | `camera` | | v1 |
| `camera.ptz.presets.list` | query | `camera` | Needs `ptz_presets` | later |
| `camera.ptz.preset.go` | write | `camera`, `preset` | Needs `ptz_presets` | later |
| `camera.ptz_tracking.set` | write | `camera`, `expected`, `enabled` | Track motion, needs `ptz_tracking` | demo |
| `camera.ptz_speed.set` | write | `camera`, `expected`, `speed` | Integer in the reported range and step, needs `ptz_speed` | demo |
| `camera.ptz_home_position.set` | write | `camera`, `expected`, `position` | Choose a Home destination without moving, needs `ptz_home_position` | demo |
| `camera.ptz_scan.set` | write | `camera`, `expected`, `enabled`, `confirm` | Start or stop Pan Scan, needs `ptz_scan` | demo |
| `camera.ptz.reset` | write | `camera`, `expected`, `confirm` | Request the default angle, needs `ptz_reset` | demo |

Read `camera.settings.get` with `group: "pan"` for the camera id, available
fields and read-only `waypoints` list. Copy the snapshot's `revision`
to `expected` on each new settings command. Use `home.choices` to select
a Home destination. Move, absolute positioning, Home and Reset report
requests only. They cannot confirm the camera's position. Settings
setters return the verified Pan snapshot. Refresh
after a changed view, stale draft or verification failure.

Starting Pan Scan switches off Nursery's detection zone. Stopping it
leaves the zone off. Both changes ask for confirmation. While scanning,
the zone snapshot reports `scanning: true` and read-only fields. Review
the retained squares in the current view and submit a new zone edit to
activate them. Earlier zone drafts expire, even after a full scan cycle.

### stream (`commands/stream.ts`, the local stream server)

In the window, `stream.status`, `stream.connect`, cached restarts, unsaved
quality changes, Pan and Talk can use the last
completed camera list to resolve known IDs while an account refresh is
pending or unavailable. Status and video still come from the local
stream server. Explicit fresh queries, unknown IDs, names, cloud controls,
CLI and MCP use normal resolution. Session changes, camera imports and power changes
clear this lookup. Restarts and camera setting writes refresh metadata
while keeping known playback IDs. An older pending read cannot restore
the previous list after sign-out. The window clears session data immediately
and ignores replies from the previous session.

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `stream.status` | query | `camera?` | Per camera: state, path (brand-defined; Wyze `tutk`, `webrtc`) and `reason` (`model`, `override` for a pin, `fallback` after two TUTK failures, [stream-server.md](stream-server.md#wyze-paths-per-camera)), route (`lan`, `direct`, `relay`), codec, resolution, fps, kbps, viewers, uptime, last error. kbps is measured from what the source plays, not what viewers pull: a live stream reports a number after its first measured second whether or not anyone watches (a one-shot `cam-ui run` usually lands in that first second); like resolution and fps it is `null` while not live. `viewers` is the stream server's count of attached players; `null` when no stream server counts them (simulated demo status). `onDemand: true` means a viewer offer opens a closed source. The optional `input` contains source packet and keyframe counters. The live engine keeps up to six recent failure and recovery events in `history`. The window exposes automatic recovery as `recovery.failures` and `recovery.next`, null when paused. Poll 2s | v1 |
| `stream.connect` | query | `camera`, `offer` (SDP, at most 64 KB, passed on unchanged: never trimmed, since an SDP ends in CRLF) | WebRTC signaling for the window's player: `{ answer }`, the stream server's SDP. `surfaces: ["ui"]`; not in the palette | v1 |
| `stream.restart` | write | `camera`, `cached?` | With `cached: true`, rearm the current path and retry budget using the existing source, without refreshing account details. By default Retry reads the camera's address and keys afresh from its brand (Wyze: the camera list, then `get_iotc_info` and `get_device_Info` for that camera, inside the client's limiter), then always redials it, even at an unchanged address and after the stream server gave up; a brand that cannot be read redials with what it has. Retry clears automatic fallback and starts on the preferred route. A pinned route is preserved. The camera keeps running | v1 |
| `stream.quality.set` | write | `camera`, `quality: hd\|sd`, `save?` (default true) | Tells the stream server, then keeps it in settings (`cameras[id].quality`; unset is HD). `save: false` only switches the running stream, and does nothing for a camera with a saved quality: the wall's tile-size choice. Needs `quality` | v1 |
| `stream.path.set` | write | `camera`, `path` (`auto` or one in the camera's `path.offered`) | Overrides the automatic choice, kept in settings (`cameras[id].path`, null for `auto`); any other path is `bad_params` naming the choices. Needs `stream_path` | v1 |
| `stream.talk.start` / `.stop` | write | `camera`, `viewer` | Hold to talk. Start opens the speaker for this viewer UUID and returns the mono codec and sample rate. Stop releases it. Window only. Needs `talk` and a compatible live session | v1 |

### event (`commands/event.ts`)

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `event.list` | query | `cameras?`, `types?`, `since?`, `before?`, `limit?` | Motion, sound, person and other events the brand stored, newest first, from every camera with `events` (or the `cameras` given: `not_supported` for one without). Each is a `CameraEvent` plus `name`, the camera's display name. The ISO time `before` is exclusive. `limit` 1 to 1000, default 200. The window loads 60 at a time. Poll 30s on Events, 60s elsewhere (`lib/events.ts`). Needs `events` | v1 |
| `event.get` | query | `event` | One event plus `thumbnail` and `clip` (null without one) as opaque `cam-media://event/<id>/thumbnail\|clip` refs the host serves to the window from core; the renderer never gets a brand's URL. On the CLI and MCP, also the thumbnail itself (`data`, base64, and `mimeType`) while Allow camera images is on. Never cached. Needs `events` | v1 |
| `event.clip.save` | write | `event`, `path?` (`out` on the CLI) | Saves the clip as MP4 into the snapshot folder, or `path`: a folder (made when missing) or a new `.mp4` name. Never over an existing file (`Name 2026-12-05 14.03.22 motion (2).mp4`), mode 600. Answers the event plus `path`, `bytes` and `mimeType`, never the video. An offline camera's clips still save (they are the brand's cloud recordings). `sensitive: "image"` on the CLI and MCP. Needs `event_clips` | v1 |
| `event.media` | query | `event`, `kind` | The window's read behind `cam-media://event/<id>/thumbnail\|clip`: the bytes and their type, from a small in-memory LRU when read lately. `surfaces: ["ui"]`, `sensitive: "image"`, scope app; lives in `src/core/media.ts`. Only the host's `cam-media://` handler runs it ([security.md](security.md#event-media)) | v1 |
| `event.delete` | destructive | `events: Ref[]` | Deletes recordings from the brand's cloud. Needs `event_delete` | later |

### app (`commands/app.ts`, scope app, no brand calls)

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `app.settings.get` | query | | Settings the CLI also needs | v1 |
| `app.info` | query | | Version, Electron, OS, architecture, install kind, update status and demo flag | v1 |
| `app.settings.set` | write | `autoUpdate?`, `updateChannel?` | Set at least one preference. Automatic checks default on. Channel is `latest` (default) or `beta` | v1 |
| `app.update.check` | write | | Check GitHub Releases now, even with automatic checks off. Window only | v1 |
| `app.update.install` | write | | Restart the app to install a ready update. Window only | v1 |
| `app.cameras.order` | write | `positions` | Saves an array of unique camera and order pairs in one local settings change. Validates the entire list first. Invalidates `cameras` and `settings` | v1 |
| `app.cameras.set` | write | `camera`, `hidden?`, `group?`, `order?`, `name?` | Wall membership, order and a local display name (local, never sent to the brand). `null` clears a field; the group must exist; an unknown camera is `bad_params`. Invalidates `cameras`, `settings` and `events` (a local name shows in `event.list`) | v1 |
| `app.groups.set` | write | `groups: string[]` | Group names, in order (at most 20, no duplicates). Cameras in a group left out move to no group | v1 |
| `app.snapshots.dir.set` | write | `path` | Where snapshots and saved clips go | v1 |
| `app.access.set` | write | `cli?`, `mcp?`, `secrets?`, `images?` | Window only: hidden from MCP, `bad_params` from the CLI | v1 |
| `app.audit.list` | query | `since?`, `limit?` | CLI and MCP calls this week, never their results | v1 |
| `app.cli.install` | write | | Puts `cam-ui` on PATH. Not an MCP tool | v1 |
| `app.demo.set` | write | `enabled` | "Restart in demo mode" and leaving it: relaunches Cam UI with or without the demo backend (as Mesh UI). Already in that mode: `{ demo, restarting: false }`, no relaunch. Window only: not an MCP tool, `bad_params` from the CLI. In `commands/app-demo.ts` | v1 |

### demo (`commands/demo.ts`, scope app, `demoOnly`)

| Id | Effect | Params | Notes | Status |
| --- | --- | --- | --- | --- |
| `demo.scenario.set` | write | `scenario` | Resets the demo fixtures to a scenario (`default`, `all_live`, `reconnecting`, `states`, `empty`, `slow`, `signed_out`), undoing every change. Registered only in demo mode | v1 |

Not commands: the wall layout, the group being viewed, mute, volume, full
screen, theme and panel sizes. They are view state in the renderer, as
Mesh UI keeps navigation and filters.

## Testing every command

Every command has a test that runs it through `engine.execute` against the
demo backend, including its `bad_params`, `needs_confirm` and
`not_supported` cases (the video-only demo camera covers the last). Each
brand's client is tested against its fake (`test/fake-<brand>/`); the stream server against recorded TUTK and WebRTC fixtures. See
[../testing.md](../testing.md).
