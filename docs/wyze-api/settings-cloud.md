# Wyze cloud settings evidence

Reviewed 2026-12-11 for [M8.2](../camera-settings.md#foundations-and-first-usable-release).
**Verify Notifications first. Keep motion as one coupled edit.
No new real-camera writes qualify from these captures.**
The captures describe the baseline at `fe69ca5`. See the
[M8 support matrix](settings-support.md) for current controls by model.

## What the captures establish

The 2026-12-06 [before](../../test/fixtures/wyze/properties.before.json) and
[after](../../test/fixtures/wyze/properties.json) snapshots contain string
values from `POST /app/v2/device/get_device_Info`, under `data.property_list`.
The [v3](../../test/fixtures/wyze/get_device_Info.WYZE_CAKP2JFUS.json) and
[v4](../../test/fixtures/wyze/get_device_Info.HL_CAM4.json) examples have
empty `device_setting` objects. Neither snapshot records a write request.

| Setting | Model | Observed in both runs unless noted | Write evidence and decision |
| --- | --- | --- | --- |
| Notifications | v3 `WYZE_CAKP2JFUS` | All five `P1=1` | Existing single-property setter. Verify off and account scope. |
| Notifications | v4 `HL_CAM4` | All three `P1=1` | Same candidate. No captured off transition. |
| Motion detection and event recording | v3 | Four `(P1047,P1001)=(1,1)`, one `(0,1)` | Existing ordered pair. A disagreement can predate the edit. |
| Motion detection and event recording | v4 | Three `(1,1)` | Existing ordered pair. No evidence for independent changes. |
| Sound-triggered events | v3 | All five `P1048=1` | Read candidate only. No observed toggle or setter. |
| Sound-triggered events | v4 | All three `P1048=1` | Same gap. Test separately from recorded audio. |
| Accessory | v3 | `P1056=2`, no `P1063` | No proof of an attached light or output control. |
| Built-in spotlight | v4 | `P1056=2`. One `P1063` changed from 2 to 1, the only property delta across both models. | Mobile correlation only. Keep disabled, see [Lighting](#lighting). |

**Firmware is unknown for every settings row.** The 2026-12-10
[stream capture](../../test/fixtures/wyze/paths/summary.json) reports v3
`4.36.11` and v4 `4.52.17` prefixes for the sampled stream paths. It cannot
establish a build or supported range for earlier settings reads. No other
model has a settings capture here. Each promotion needs its own model,
firmware, role, service eligibility and date. Unlisted combinations stay
unverified.

The [object list](../../test/fixtures/wyze/get_object_list.json) preserves
only integer **types** for `user_role`, `push_switch`, `event_master_switch`
and fields such as `device_params.motion_alarm_switch` and
`device_params.accessory_switch`. The [camera mapper](../../src/core/brands/wyze/cameras.ts)
does not decode them as permissions or settings. Values in the
[fake](../../test/fake-wyze/fixtures.ts) cannot establish polarity, scope
or whether a field describes support or current state.

## Existing cloud routes

The [property map](../../src/core/brands/wyze/properties.ts) and
[controls](../../src/core/brands/wyze/controls.ts) define what Cam UI sends.
The [model list](../../src/core/brands/wyze/models.ts) defines the names.
The table records current coverage only. A model entry alone cannot authorize
a new field or establish that a shared user can write it.

| Model | Notifications | Motion pair | Other relevant mappings |
| --- | --- | --- | --- |
| `WYZE_CAKP2JFUS` | Yes | Yes | Power, restart, siren |
| `HL_CAM4` | Yes | Yes | Power, restart, siren. Spotlight disabled |
| `WYZEC1-JZ` | Yes | Yes | Power, restart |
| `HL_CAM3P` | Yes | Yes | Power |
| `WYZECP1_JEF` | Yes | Yes | Power, restart |
| `HL_PAN2` | Yes | Yes | Power |
| `HL_PAN3` | Yes | Yes | Power |
| `HL_PANP` | Yes | Yes | Power |
| `HL_CFL2` | Yes | Yes | Power. Floodlight disabled |
| `WYZEDB3` | Yes | Yes | Restart, no power |
| `HL_DB2` | Yes | Yes | No power |
| `HL_WCO2` | Yes | No | Power. Outdoor exception below |

For the two masters, [wyzeapy's IDs](https://github.com/SecKatie/wyzeapy/blob/1525e097ef6a68eaf903a486d7cc806dff83978e/src/wyzeapy/types.py#L102-L120)
and [camera methods](https://github.com/SecKatie/wyzeapy/blob/1525e097ef6a68eaf903a486d7cc806dff83978e/src/wyzeapy/services/camera_service.py#L282-L328)
support the legacy route. Each step is one `POST /app/v2/device/set_property`
with the target device and model, `pid` and string `pvalue` (`"1"` on,
`"0"` off). Read the same IDs from fresh device info. Keep IDs inside the
backend. [Both commands](../../src/core/commands/camera.ts) require
confirmation before disabling the setting.

- **Notifications** (`camera.notifications.set`) reads and writes `P1`.
  Share one value across the overview, matrix and alerts. Check both
  directions against the signed-in user's Wyze app. Do not substitute
  `push_switch`, infer phone delivery or change global push.
- **Motion** (`camera.motion_detection.set`) writes `P1047` then `P1001`
  to the same value. The [settings reader](../../src/core/brands/wyze/settings.ts)
  requires both values to agree, including on the summary and fresh readback.
  A missing or split pair leaves the switch unavailable.
  [wyze-sdk](https://github.com/shauntarves/wyze-sdk/blob/0976d2d31c1a6e1196523dbdb716e78cc7b33cb0/wyze_sdk/models/devices/cameras.py#L83-L141)
  describes a motion alarm field, and its [recording notes](https://github.com/shauntarves/wyze-sdk/blob/0976d2d31c1a6e1196523dbdb716e78cc7b33cb0/wyze_sdk/models/devices/cameras.py#L30-L32)
  associate `P1047` with motion recording. Explain that changing motion can
  affect recording and alerts. There is no separate recording row on real cameras.
  Require isolated app changes and separate event and push observations
  before offering independent detection and recording switches.
- **Outdoor** has conflicting evidence. The wyzeapy ID comment names two
  properties but its Outdoor method sends `P1029` via `set_property_list`.
  No Outdoor read, dependency or successful write is captured. Keep it
  unmapped. Likewise, do not extend legacy calls to the client's
  [device-management models](https://github.com/SecKatie/wyzeapy/blob/1525e097ef6a68eaf903a486d7cc806dff83978e/src/wyzeapy/services/camera_service.py#L33-L39).
- **Actions** use [run_action](endpoints.md#devices). Power reads the list's
  `device_params.power_switch` (2 means off in Cam UI), with `P3` in the
  map. Restart has no state read. Siren actions use `siren_on` and
  `siren_off` (`P1049` maps 1 on, 2 off, absent from returned settings).
  Keep existing confirmations. An acknowledgement means requested.

### Verification and partial saves

Apply the [M8 write rules](../camera-settings.md#shared-design-decisions)
inside the camera queue. Recheck account generation, target, write access
and fresh original values before dispatch. A pre-existing split pair is
neither a confirmed master nor proof of a failed save. Show the discrepancy,
never normalize on read, and reject stale drafts. Explain which functions
may change before letting someone deliberately replace both values.

| Case to inject on the fake | Required outcome |
| --- | --- |
| Missing, malformed or unrecognized field | Unknown, never off. A failed fetch is unavailable with Retry. Do not overwrite unreadable dependencies. |
| First motion request refused or times out | Stop before the second. Invalidate even on error. A timeout can follow application. |
| Second fails, either reply is lost, or only one value changes | Report “Could not verify”. Preserve the draft and show observed fields separately when available. Offer read-only refresh. No rollback or replay of the pair. |
| Both requests accepted | Bypass the engine cache and ten-minute Wyze cache. Require **both** fresh values to match. Allow one delayed recheck after settling if budget permits. For a persistent mismatch show the actual state and error. |
| Rate limit, sign-out, camera removal or late response | Respect reset time. Stop stale work, discard late results and never resume an old write under another account. |

Apply the same checks to `P1` and each future matrix field. Preserve
unrelated bits and dormant selections, report partial results per field
and reject unsafe replacements. No blind write retries. The existing
[client](../../src/core/brands/wyze/client.ts) handles an explicit expired
token separately. A matching read verifies configuration only.

## Detection, recording and alerts

Wyze describes [v3](https://support.wyze.com/hc/en-us/articles/360050724832-Event-Recording-and-Schedules-on-Wyze-Cam-v3)
and [v4](https://support.wyze.com/hc/en-us/articles/23746489340059-Event-Recording-and-Schedules-on-your-Wyze-Cam-v4)
behavior. These are product instructions. Except for the routes above,
**no cloud setter is established**. Use app guidance where applicable,
otherwise hide the real field. Demo controls may exercise the proposed UX.

| Setting and product scope | Read evidence | Missing proof before enabling |
| --- | --- | --- |
| [Motion sensitivity](https://support.wyze.com/hc/en-us/articles/360051212491-Detection-Settings-and-Zones), v3/v4 | App slider only | Field, bounds, direction and step. Check one saved change and actual threshold. |
| [Sound sensitivity](https://support.wyze.com/hc/en-us/articles/24161969720219-My-Wyze-Cam-v4-does-not-record-events-or-notifications), v4 | App slider only | Separate scale and setter. Verify independently of alarm recognition. |
| Motion tagging, v3/v4 | No verified overlay flag | Show that changing the overlay leaves tracking, detection and event labels alone. |
| Detection zone | No cloud mask contract | M8.3/M8.9 need geometry, orientation and round-trip proof. |
| [Motion warning](https://support.wyze.com/hc/en-us/articles/23592536620955-How-to-use-Motion-Warning-on-your-Wyze-Cam), v4, Floodlight v2, Doorbell v2 | App offers off, tone or voice | Prove mode encoding and entitlement. Do not assume two switches. Enabling is disruptive. |
| Warning sound and repeat | Same app choices, repeat depends on AI detection | Need supported choices, repeat units and a silent selection path. Never preview on edit. |
| Sound event recording, v3/v4 | SDK names `P1048` (0/1). `audio_alarm_switch` is type-only. | Compare isolated on/off captures and app state. Need a documented setter and dependency check. Keep microSD mode and Record sound independent. |
| All vs Smart events, v3/v4 | SDK calls `P4` an event switch. Only 1 observed. `records_event_switch` is type-only. | No verified enum, master relationship or write route. Do not repurpose a boolean. |
| Schedule, v3/v4 | Wyze documents Automations | App only. No camera-local schedule or override precedence established. |
| Smoke alarm recognition, v3/v4 | `smoke_alarm_switch` type only | Need an isolated read change and setter for smoke. Confirm disabling. |
| CO alarm recognition, v3/v4 | `co_alarm_switch` type only | Require separate CO proof. Neither alarm depends on general sound being on in Wyze's guides. |
| Ring notifications, Doorbell and Doorbell v2 | No ring-specific read | Verify separately from `P1`, [chime type](https://support.wyze.com/hc/en-us/articles/19797589176859-My-existing-chime-won-t-ring) and [v2 calls](https://support.wyze.com/hc/en-us/articles/26141395081115-How-do-I-enable-VOIP-calls-on-Wyze-Video-Doorbell-v2). Calls and quick responses stay in the app where offered. No test ring. |

### Record and Notify

[Wyze's v4 guide](https://support.wyze.com/hc/en-us/articles/24161969720219-My-Wyze-Cam-v4-does-not-record-events-or-notifications)
calls the columns **Tag** and **Notify**. Tagging need not control whether
footage exists. The Notify summary must use the same verified choices as
the matrix. Never derive selections from past events or the integer shape
of `ai_notification_v2`. The [v3](../../test/fixtures/wyze/get_event_list.WYZE_CAKP2JFUS.json)
and [v4](../../test/fixtures/wyze/get_event_list.HL_CAM4.json) samples
contain [event labels](endpoints.md#events), with no rule reads or writes.

| Type | Captured output | What the adapter still needs for each column |
| --- | --- | --- |
| Person | v3 tag 101 | Per-camera eligibility and independent record/tag and push fields |
| Friendly faces | No sample | Explicit regional and service eligibility, category flag only. Never fetch identities. |
| Pet | v4 tag 103 | Eligible model and separate rule fields |
| Vehicle | v3 tag 102 | Eligible model and separate rule fields |
| Package | No sample | Supported type, eligibility and both rules |
| Other motion | Both return event value 13 | Prove residual category semantics and interaction with All and the motion pair |
| Sound | No sample | Separate ordinary sound, AI sound and alarm options from the sound master |

For each type, verify the read shape, legal combinations, update granularity
and fresh read after changing one column. Check new footage and actual
push separately. Until then, never force Record when Notify is selected,
clear choices when a master changes, or send event codes as setting IDs.

## Lighting

| Setting and model | Read evidence | Write evidence and decision |
| --- | --- | --- |
| Spotlight output, `HL_CAM4` | [Mobile change](endpoints.md#property-ids) correlates with `P1063` (2 on, 1 off). `spotlight_status` is type-only. | A matching echo can leave the lamp dark. Keep the capability absent and refuse direct writes. |
| Floodlight output, `HL_CFL2` | No capture for this model | [M6](../reviews/M6.md) kept `P1056` (1 on, 2 off) provisionally. [wyzeapy](https://github.com/SecKatie/wyzeapy/blob/1525e097ef6a68eaf903a486d7cc806dff83978e/src/wyzeapy/services/camera_service.py#L243-L273) uses a generic accessory route. A [model-specific report](https://github.com/jdeath/WYZE-HL_CFL2-LightToggle/blob/80b7a5da1e676808ff023b3dbd1ac0f875053d11/README.md#L3) says it fails. M8.16 removed the mapping pending physical proof. |
| Brightness, v4 | No verified scale | Need actual choices and visible levels. Do not infer Low/High from the mockup. |
| [Brightness](https://support.wyze.com/hc/en-us/articles/21939362477851-Can-I-change-the-brightness-of-the-floodlights), Floodlight v2 | Dimming documented | Need units, range, steps and observed levels. Lumens do not define wire values. |
| Manual vs automatic, v4 | [Wyze](https://support.wyze.com/hc/en-us/articles/24155558345115-The-spotlight-on-my-Wyze-Cam-v4-isn-t-turning-on-when-motion-is-detected) separates live toggle from Motion | Need stored mode and override lifetime. Do not fire the lamp to save policy. |
| All motion, v4 | App option only | Need trigger field, timing, darkness and zone behavior |
| [Motion activation](https://support.wyze.com/hc/en-us/articles/22287385482011-The-lights-aren-t-turning-on-when-Wyze-Cam-Floodlight-v2-detects-motion), Floodlight v2 | App has PIR, sensitivity, timer and schedule | Need separate mode, sector, timer and schedule semantics. No v4 inheritance. |
| Smart triggers, either lamp | No verified model or service eligibility | Need available types and confirmed motion filter behavior |
| Custom triggers, either lamp | No verified selections | Need independent encoding and preservation tests. Never reuse event-rule bits. |
| Ambient light, Floodlight v2 | Wyze documents a dim mode | Need enable, level, schedule and transition proof independent of main brightness |

The [echo fixture](../../test/fake-wyze/lights.ts) mirrors changes without
output. [Adapter tests](../../src/core/brands/wyze/controls.test.ts) and
[CLI and MCP tests](../../src/cli/camera-lights.test.ts) verify refusal with
zero writes for both models. Check actual on/off, brightness
and automatic triggers separately on test hardware, restoring the original
state. A session route needs its own M8.3 evidence.

## Accounts and services

Check read and write grants separately in the backend for every surface.
Keep a verified read visible as read-only when editing is denied. Hide
unentitled fields and reject unsupported commands with `not_supported`.
Changing accounts must discard previous grants, values and pending edits.

| Scope | Product evidence and restrictions | Cloud adapter decision |
| --- | --- | --- |
| Shared access | [Wyze](https://support.wyze.com/hc/en-us/articles/360033251732-Wyze-App-Notifications) reserves detection and alarm changes for the primary user. Shared users can manage their own notifications. | No proven `user_role` values or per-setting grants. Require role and scope evidence before granting edits. Prove shared `P1` isolation with two users. |
| Global notifications and snooze | Global, phone and snooze settings can suppress delivery while events continue | No global read or write here. Keep these in the Wyze app. |
| Cloud recording and smart types | [Service comparison](https://support.wyze.com/hc/en-us/articles/360046278491-About-Cam-Plus) distinguishes basic alerts and images from cloud video and AI. The v3 sample has images only, v4 includes video. | No entitlement endpoint captured. Require current account and camera assignment. Neither file types nor plan names grant a capability. |
| [Friendly faces](https://support.wyze.com/hc/en-us/articles/5876322908315-How-do-I-set-up-Friendly-Faces) | Assigned qualifying service and region required. Individual Cam Plus is insufficient. | No eligibility read. Hide when unknown or denied. No face data, lock badges or upsells. |
| [Device sharing](https://support.wyze.com/hc/en-us/articles/360032408852-How-do-I-share-a-device-in-the-Wyze-app) | Managed in the app | No verified permission or invitation API. Never list or modify recipients. |
| [Device Access History](https://support.wyze.com/hc/en-us/articles/58969650656923-What-is-Device-Access-History) | Wyze documents v4 only, 14 days of live views | App guidance only. No history retrieval or account identifiers in Cam UI. |
| [Reset Services](https://support.wyze.com/hc/en-us/articles/25383638384411-How-do-I-reset-my-service) | Wyze documents Cam Unlimited. Reset can clear service settings and assignments and require monitoring setup again. | No proven eligibility, safe action or recovery. App guidance only where applicable. Never alias restart. |
| [Firmware](https://support.wyze.com/hc/en-us/articles/360024852172-Release-Notes-Firmware) | List supplies `firmware_ver` | Keep existing read. No verified update or completion route. Use the app for updates. |
| [RTSP](https://support.wyze.com/hc/en-us/articles/49431832406939-Wyze-Cam-RTSP) | Firmware-specific support, including separate firmware for older models | No cloud status or setter here. App guidance only where offered. Never expose credentials or URLs. |

## Evidence needed for promotion

Start with [property tests](../../src/core/brands/wyze/properties.test.ts),
[loopback controls](../../src/core/brands/wyze/controls.test.ts) and
[shape checks](../../test/fake-wyze/shapes.test.ts). They exercise our
mapping, request order, refusals, caching and v4 spotlight exclusion.
Add the failure cases above plus owner, shared, unentitled and revoked
profiles. Assert zero writes on denied or unsupported operations and
confirmation before any reduction in coverage, alerts or recording.

For each remaining field, collect a maintainer-reviewed [sanitized comparison](captures.md)
with one app setting changed at a time and restored. Record only model,
firmware range, eligibility class, date and outcome. Require independent
write evidence and a fresh read, including unrelated fields. Keep physical
checks with the [M8 review](../camera-settings.md#acceptance-across-stories).
Do not enable anything for which a safe check is unavailable.
