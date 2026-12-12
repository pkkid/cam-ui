# Camera session and device settings

M8.3 · [#185](https://github.com/pkkid/cam-ui/issues/185) · Checked 2026-12-11 against `fe69ca5`.

**No new session setting qualifies for a real Wyze write.** Preserve the existing Pan v3 movement commands as requests. Keep Cam v4 spotlight disabled. M8.16 also withholds the Floodlight v2 output switch at the backend until an owner verifies the lamp.

See the [M8 support matrix](settings-support.md) for direct controls,
mobile instructions, demo profiles and outstanding device checks.

## Which models have a route?

The [model table](../../src/core/brands/wyze/models.ts) selects playback paths. LAN means the worker can try TUTK with DTLS firmware. Only an already open LAN session can carry the worker's camera controls. WebRTC via KVS supplies no such channel. The [December 10 capture](../../test/fixtures/wyze/paths/summary.json) identifies two firmware prefixes and returned signaling details. It establishes no settings support range, even for those builds.

| Model | Playback and observed firmware prefix | Session and lamp evidence | microSD product limit |
| --- | --- | --- | --- |
| Cam v2 `WYZEC1-JZ` | LAN, unknown | App guidance only | 32 GB |
| Cam v3 `WYZE_CAKP2JFUS` | LAN and KVS, `4.36.11` | Cloud shape only | 256 GB |
| Cam v3 Pro `HL_CAM3P` | LAN, unknown | No session setting verified | 256 GB |
| Cam v4 `HL_CAM4` | LAN and KVS, `4.52.17` | Cloud shape and spotlight counterexample | 256 GB |
| Cam Pan `WYZECP1_JEF` | LAN, unknown | No PTZ grant | 32 GB |
| Cam Pan v2 `HL_PAN2` | LAN, unknown | No PTZ grant | 256 GB |
| Cam Pan v3 `HL_PAN3` | LAN, unknown | PTZ send only | 256 GB |
| Cam Pan Pro `HL_PANP` | LAN, unknown | No PTZ grant | Unknown |
| Cam Outdoor v2 `HL_WCO2` | LAN, unknown | No verified zone or recording route | 256 GB |
| Cam Floodlight v2 `HL_CFL2` | LAN, unknown | Disputed cloud lamp write | 256 GB |
| Video Doorbell `WYZEDB3` | LAN, unknown | No chime, ring-specific or power grant | No slot |
| Video Doorbell v2 `HL_DB2` | LAN, unknown | No chime, ring-specific or power grant | 256 GB |

[Wyze's card limits][sd] describe compatible media. Actual card presence, capacity and free space are unknown. Models with no path (including `GW_BE1`, `GW_DBD`, `HL_PAN4` and `LD_CFP`) and unknown models get no session controls. A similar product name grants nothing.

For every row below, require a signed-in account with access to that camera and evidence for the specific operation, model, firmware and role. The [v3](../../test/fixtures/wyze/get_device_Info.WYZE_CAKP2JFUS.json) and [v4](../../test/fixtures/wyze/get_device_Info.HL_CAM4.json) shapes show integer `user_role` and `device_setting_channel`, an empty `device_setting` object and a `property_list`. They give no role or channel semantics. [Wyze sharing][share] distinguishes Pan movement from access to card footage. Never infer management or erase permission from playback, ownership guesses or a successful read.

## What the worker proves

- [Sources](../../src/core/brands/wyze/sources.ts) derive `settings` and `ptz` from capabilities. [Source acceptance](../../streamd/api.go) treats KVS separately. The [private pipe](../../streamd/pipe.go) dispatches paths in memory. The [LAN holder](../../streamd/wyze.go) sends to the active producer and clears it on disconnect. Never dial for a setting or switch paths to satisfy one.
- [POST /cameras/{id}/settings](../../streamd/settings.go) accepts one name and value within 1 KiB. Only `night_vision` (auto, on, off), `status_light`, `flip` and `logo` (booleans) validate. Demo retains values. The [property map](../../src/core/brands/wyze/properties.ts) offers none over a session and the Wyze frame map is empty. Even an explicitly offered setting returns 501 with zero frames in [TestWyzeSettingFramesEmpty](../../streamd/wyzesettings_test.go). There is no settings GET.
- [PTZ](../../streamd/ptz.go) and settings return 204 with no payload for successful dispatch. [The client](../../src/core/streams/client.ts) maps 501 to `not_supported`, 409 (no connection) to `camera_offline`, and 400 (invalid body) or 502 (send failure) to `stream_error`. The [camera result](../../src/core/commands/camera.ts) contains the requested value. [PTZ](../../src/core/commands/ptz.ts) returns a camera and message. Neither establishes the physical result.
- The [local Wyze client](../../streamd/internal/camera/wyze/client.go) and [upstream client](https://github.com/AlexxIT/go2rtc/blob/41e43dc4ee052b7dcb8e520ecc13846ee7326ad5/pkg/wyze/client.go) handle authentication, media channels and resolution. [kroo/wyzecam](https://github.com/kroo/wyzecam/blob/2313de655cbde6aebb476acb33e62a359a39128e/wyzecam/tutk/tutk_protocol.py#L266-L402) parses camera info as JSON and names night and spotlight queries. It supplies no usable per-model settings schema, mode decoder or matching setter for these. See the [protocol source review](endpoints.md#camera-session-settings).

## Detection zone and detection controls (M8.9, M8.10)

“No read” below means no verified route or return schema for this field in the reviewed evidence. “No write” means no qualified device operation. Product links describe the Wyze app. Keep unsupported controls hidden, with guidance only where applicable. A missing mapping says nothing about the underlying transport. Models omitted from a setting have no verified read or write for that setting. Shared rows apply the same decision to each named model.

| Setting and model | Read evidence | Write evidence and limit |
| --- | --- | --- |
| Zone enable and mask, Cam v3 | No read. A [community report][grid] describes a 16×9 editor (144 cells) in a discussion of `4.36.1.4`. | No write. [Wyze documents a grid][motion] without dimensions. Do not apply the reported size to any firmware. |
| Zone enable and mask, Cam v4 | No read. [Wyze's spotlight checks][spot] mention disabling a zone. | No write. Grid size unknown. |
| Zone and associated position, Pan and Pan v3 | No read. [Pan][zones] uses the current view. [Pan v3][pan3] can return to it after 15 idle seconds. | No write. No saved pose, retention or geometry contract. See Pan Scan below. |
| Zone, Doorbell and Doorbell v2 | No read. [Original doorbell][doorzone] lists app 2.19+ and current firmware. [v2][door2zone] has a zone toggle. | No write. Neither establishes portrait dimensions or orientation. |
| Zone, Outdoor v2 | No read. [Outdoor guidance][outdoor] distinguishes PIR coverage from the pixel grid. | No write. Need v2-specific mask and PIR interaction evidence. |
| Motion and sound sensitivity, Cam v3/v4 | No read. [One guide][zones] gives 1–100 for motion, [another][motion] uses Low to High. [v4 sound][audio] has a separate slider. | No write. Need per-field units, endpoints and step. |
| Motion tagging, Cam v3 | No read. [Wyze][tag] describes a visible box that can overlap a zone. | No write. Check recorded overlays separately from trigger decisions. |
| Motion warning and sound, v4, Floodlight v2, Doorbell v2 | No read. [Wyze][warning] describes zone-based warnings with a tone or spoken message. | No write. Need enabled state, sound choices and account requirements per trigger. Confirm audible activation. Never play on selection. |

**Geometry gate.** For every model, obtain the enable flag, dimensions, active polarity, cell origin, traversal, bit order, padding, length and orientation relative to the sensor and rotated video. Determine whether disabling preserves the mask and how the camera handles an empty selection. No fixture supplies those answers. Never derive a grid from resolution. In demo round-trip asymmetric corners and an interior cell on a non-16×9 grid, with letterboxing and 180° rotation. Reject empty active masks, invalidate drafts after a pose or rotation change and confirm coverage loss. Keep masks and imagery out of logs and captures.

## Image and recorded sound (M8.15)

The [December 6 comparison](endpoints.md#property-ids) found no distinct v4 property change for night vision, status light, flip or logo. The [mapping tests](../../src/core/brands/wyze/properties.test.ts) exclude all four on every model. [Worker tests](../../streamd/settings_test.go) cover validation and demo storage. Tests that send settings inject a temporary frame map. None of the app choices below establishes wire values.

| Setting and model | Read evidence | Write evidence and limit |
| --- | --- | --- |
| Night vision, Cam v3, v4, v3 Pro, Pan v2/v3, Floodlight v2, both doorbells | No read. [v3][near] and [Wyze's model guide][night] offer Auto, On and Off. | No write. Need configured mode separately from current filter state. |
| Automatic threshold, Pan v2 | No read. [Dusk switches earlier than Dark][dusk]. | No write. Do not assume these choices on v4 or with manual mode. |
| IR lights, Cam v3 | No read. [Far, Near and Off][near] when using night vision. | No write. A boolean loses a choice. Need independent v4 evidence. |
| Status LED, Cam v4 | No read. [Wyze][led] distinguishes enablement from changing LED colours. | No write. Need enabled state and visible effect. |
| Rotate 180°, Cam v2, Pan, v4 | No read. [Advanced Settings][advanced] documents the older models. v4 comparison above. | No write. Verify both axes and the zone relationship before enabling. |
| Timestamp overlay, Cam v2, Pan, v4 | No read. [Wyze][advanced] describes live and recorded overlays on the older models. No v4 mapping. | No write. Distinct from clock sync. |
| Logo, Cam v2, Pan, v4 | No read. [Older models][advanced] have an overlay toggle. v4 comparison above. | No write. Verify independently of timestamp. |
| Record Sound, Cam v2, Pan, v4 | No read. [Older models][advanced] and [v4][audio] distinguish recorded audio from sound events. | No write. Verify impact on local and event recordings separately. Share one field with Storage. |

The worker reads `cameraInfo.channelRequestResult.audio` at authentication for the live channel (`"1"` enables audio, missing data defaults to enabled). This cannot establish recording permission or state. Likewise the [object list](../../test/fixtures/wyze/get_object_list.json) contains `audio_alarm_switch` and `records_event_switch` integers without a Record Sound mapping. A recording edit must leave listening, Talk and PC microphone permission alone.

## Lamp output and policy (M8.16)

| Setting and model | Read evidence | Write evidence and decision |
| --- | --- | --- |
| Manual spotlight, Cam v4 | [Before](../../test/fixtures/wyze/properties.before.json) and [after](../../test/fixtures/wyze/properties.json) differ only in one v4 `P1063`, 2 to 1 (on to off in that comparison). No measured lamp state. | **Keep disabled.** [A property echo can leave the lamp dark](../camera-settings.md#what-exists-and-what-needs-proof). No fallback to that property. |
| Manual floodlight, Floodlight v2 | The earlier mapping read `get_device_Info.property_list` via `P1056` (1 on, 2 off, else null). Both captured models have 2. Neither is a Floodlight v2. | **Withhold in M8.** The provisional `set_property` write used the same values. No target capture or physical verification. M8.16 removed the capability and rejects direct writes. |
| Automatic spotlight and brightness, Cam v4 | No read. [Wyze][spot] describes Motion and All Motion. | No write. Need separate manual/auto state, brightness range and step, smart/custom choices and entitlements. |
| Floodlight brightness, Floodlight v2 | No read. [Wyze][bright] rates up to 2800 lumens. | No write. Output rating gives no slider scale or step. |
| Motion policy, Floodlight v2 | No read. [Wyze][motionlight] describes sensitivity, schedule and lights-off timer. | No write. Need trigger enums, timer units and interaction with manual overrides. |
| Ambient light, Floodlight v2 | No read. [Wyze][ambient] describes separate enablement, brightness and schedule. | No write. Verify independently from motion and manual output. |

[M6 kept the unverified mapping](../reviews/M6.md). Under the [M8 evidence rule](../camera-settings.md#support-decisions), M8.16 suppresses both controls and tests for zero sends, including through the CLI and MCP. A [third-party report](https://github.com/jdeath/WYZE-HL_CFL2-LightToggle/blob/80b7a5da1e676808ff023b3dbd1ac0f875053d11/README.md) disputes cloud control and describes a LAN tool. Its status groups Auto with On and its write output repeats the request without readback. The author attributes the protocol to mobile app internals. Exclude that protocol as an implementation source. Require independent permitted documentation, a target reply distinguishing mode from output, and a physical check of each function. A fake that echoes every change must qualify none of them.

## microSD (M8.13, M8.14)

| Setting and model | Read evidence | Write evidence and limit |
| --- | --- | --- |
| Card status and space, all slot models above | No read. Need absent, unreadable, full and ready states plus total and free units and a way to detect replacement. | Read only if proven. Never represent unknown as zero or derive capacity from the product limit. |
| Local recording, powered slot cameras including v3, v4, Pan v3, Floodlight v2 and Doorbell v2 | No read. [Wyze][record] documents local recording without a subscription and continuous power for continuous recording. | No write. Require separate enablement and Continuous versus Events Only readback. Check power restrictions per model. Confirm stopping or narrowing. Keep cloud rules independent. |
| Format, each slot model | No progress, completion or same-card proof. | **Demo only.** Require independent authorization and a fresh card check, typed camera name in the window, Full access on CLI/MCP and destructive confirmation. Never retry interruption. |

[The catalogue](../architecture/commands.md) lists `camera.sd.get`, `camera.sd_recording.set` and the independently gated `camera.sd.format` as demo only. No Wyze format route or action mapping is registered. Stream quality `sd` concerns resolution only. Card readability grants no format capability.

## Pan (M8.17)

| Operation and model | Read evidence | Write evidence and limit |
| --- | --- | --- |
| Relative move, `HL_PAN3` | No position returned. [Upstream test](https://github.com/AlexxIT/go2rtc/pull/2761) reports a small horizontal move and inverse on Pan v3. | Existing LAN `K11000`, 1–5 steps, default 1. Worker uses 10 pan or 5 tilt units per step and speed 5. Actual travel is uncalibrated. |
| Absolute move, `HL_PAN3` | No position readback. | Existing `K11018`, integer pan −180…180 and tilt −90…90 degrees at the command boundary. Worker wraps pan and offsets tilt by 90. Hardware stops unknown. |
| Home, `HL_PAN3` | No completion or home coordinate returned. | Existing `K11004` requests a reset of both axes. Keep Home. No proof this sets a saved home or duplicates [app recalibration][reset]. |
| Tracking, Pan v3 | No read. [Track Motion][track] can change the view. | No write. Need state and interaction with a saved zone. |
| Rotate speed, original Pan | No read. [Manual speed slider][advanced] exists. | No write. A constant in a move gives no persistent speed range. |
| Pan Scan, original Pan and Pan v3 | No read. [Original Pan][pan] disables the zone during scanning and requires re-enabling it. [Pan v3][pan3] documents a conflict. | No write. Confirm coverage changes and preserve the mask where possible. Do not assume automatic restoration. |
| Waypoints, original Pan and Pan v3 | No list. [Original Pan][pan] defaults to four stops and 10 seconds per stop. | No write. No proven maximum, coordinate system or v3 dwell time. Edit in the Wyze app. |

[Worker tests](../../streamd/ptz_test.go) verify bytes and failures through `POST /cameras/{id}/ptz`. Only demo reports virtual position. No independent hardware evidence here for absolute motion or Home. Keep PTZ off for all other models.

## Doorbell and time (M8.18, M8.19)

| Setting and model | Read evidence | Write evidence and limit |
| --- | --- | --- |
| Chime type, Doorbell v2 | No read. [Wyze][chime] distinguishes mechanical and digital chimes. [Camera as chime][camchime] is separate. | No write. Need installed hardware, allowed types and duration bounds. Do not transfer to the original doorbell or sound a test ring. |
| Ring alerts, both doorbells | No ring-specific read. [Push][db] and [v2 phone calls][voip] can differ. The mapped notification master gives no ring flag. | No write. Confirm disabling alerts. Leave calls and quick replies in the app. Neither model inherits camera power. |
| Sync time, Cam v3 and v4 | Device info gives `timezone_name` (string) and `timezone_gmt_offset` (integer). No device clock, offset units, sign, drift or sync result. | No write. [Wyze][clock] uses phone/tablet time on supported models and warns about fractional offsets for notifications. Give app guidance only. Verify source, epoch units, timezone, DST and independent before/after clock readings. |

## Verification before enablement

Use [the feature gates](../camera-settings.md#bringing-a-feature-to-real-cameras) separately for every field. First obtain an acceptable public route and a sanitized model and firmware response. Test unsupported model, unentitled account, wrong path, missing session, malformed reply and stale target with fakes. Require zero writes on rejection. Serialize LAN reply handling with existing resolution and Talk exchanges. Test session loss and late replies without redial or playback interruption. For readable settings send once, bypass both engine and property caches, then allow one delayed recheck within budget. For actions show Requested until the outcome is observable. A mismatch returns the observed value. Timeout or partial application stays unverified. Never replay or blindly undo.

Only a maintainer with a suitable test device can close these checks after protocol review. Record model, firmware and outcomes only. Restore the prior safe configuration deliberately. If a check is unsafe, withhold the operation.

- MANUAL: Zone | Compare motion wholly inside and outside an asymmetric mask before and after rotation | Only intended regions trigger, including after re-read | Missed events
- MANUAL: Detection | On an isolated unit check tagging, sensitivity and a deliberately enabled warning separately | Only the configured trigger produces the selected warning, opening settings is silent | Noise and missed alerts
- MANUAL: Image and sound | Change one setting at a time and compare live indicators and new test recordings | Overlay, filter, LED and audio match their own setting, listening stays unchanged | Privacy and reduced visibility
- MANUAL: Lamp per model | Observe manual output in both states, then independently check brightness, triggers and ambient policy and restore | Light and fresh status agree, policy edits cause no test flash | Glare and disturbed occupants
- MANUAL: Storage | On spare media compare status and new recordings in each mode and check alerts separately | Correct space and coverage, alerts unchanged | Recording gaps. Never erase a populated card
- MANUAL: Pan | Check a bounded move, Home, return to zone and scan conflict separately | Direction, actual pose and retained mask agree with the app | Coverage changes
- MANUAL: Doorbell | Check settings silently, then arrange one deliberate press | Expected chime and ring alert independently | Noise or missed alerts
- MANUAL: Clock | Compare trusted local time, device time and event time around a sync on a test unit | Correct offset and independently observed result | Misordered recordings

[zones]: https://support.wyze.com/hc/en-us/articles/360030147091-Detection-Settings-and-Zones
[grid]: https://forums.wyze.com/t/what-does-added-support-for-a-custom-motion-detection-zone-mean/180004
[doorzone]: https://support.wyze.com/hc/en-us/articles/360055826611-Does-Wyze-Video-Doorbell-support-detection-zone-settings
[door2zone]: https://support.wyze.com/hc/en-us/articles/19797234691483-My-Wyze-Video-Doorbell-v2-is-missing-or-not-recording-events
[outdoor]: https://support.wyze.com/hc/en-us/articles/360037908391-Motion-Detection-and-PIR-Effective-Area
[warning]: https://support.wyze.com/hc/en-us/articles/23592536620955-How-to-use-Motion-Warning-on-your-Wyze-Cam
[tag]: https://support.wyze.com/hc/en-us/articles/360037908211-Motion-Tagging-on-your-Wyze-Cam
[motion]: https://support.wyze.com/hc/en-us/articles/360051212491-Detection-Settings-and-Zones
[advanced]: https://support.wyze.com/hc/en-us/articles/360030850012-Advanced-Settings-Menu
[audio]: https://support.wyze.com/hc/en-us/articles/24155459120923-My-Wyze-Cam-v4-has-poor-audio-quality
[night]: https://support.wyze.com/hc/en-us/articles/22547063106075-How-do-I-use-Night-Vision-in-the-Wyze-app
[near]: https://support.wyze.com/hc/en-us/articles/7405301896987-Wyze-Cam-v3-Features
[dusk]: https://support.wyze.com/hc/en-us/articles/4408094490779-What-are-Dusk-and-Dark-for-Color-Night-Vision
[led]: https://support.wyze.com/hc/en-us/articles/24191189800475-Understanding-your-Wyze-Cam-v4-Status-Light
[sd]: https://support.wyze.com/hc/en-us/articles/46547872366107-What-is-the-microSD-card-size-limit-for-my-Wyze-Cam
[record]: https://support.wyze.com/hc/en-us/articles/32776621952539-Is-24-7-Local-Recording-going-away
[share]: https://support.wyze.com/hc/en-us/articles/360051210431-How-do-I-share-my-Wyze-Cam-v3
[clock]: https://support.wyze.com/hc/en-us/articles/360033660511-The-timestamp-on-my-recordings-is-incorrect
[spot]: https://support.wyze.com/hc/en-us/articles/24155558345115-The-spotlight-on-my-Wyze-Cam-v4-isn-t-turning-on-when-motion-is-detected
[ambient]: https://support.wyze.com/hc/en-us/articles/22286963274523-The-Ambient-Light-settings-aren-t-working-for-my-Wyze-Cam-Floodlight-v2
[bright]: https://support.wyze.com/hc/en-us/articles/21939362477851-Can-I-change-the-brightness-of-the-floodlights
[motionlight]: https://support.wyze.com/hc/en-us/articles/22288455491227-My-Wyze-Cam-Floodlight-v2-is-missing-motion-events-or-motion-light-triggers
[pan]: https://support.wyze.com/hc/en-us/articles/360029846792-Pan-Scan-and-Waypoints-on-Wyze-Cam-Pan
[pan3]: https://support.wyze.com/hc/en-us/articles/11853388030235-My-Wyze-Cam-Pan-v3-s-waypoints-are-not-accurate
[track]: https://support.wyze.com/hc/en-us/articles/11852930394907-Wyze-Cam-Pan-v3-s-position-doesn-t-stay-set-after-I-move-it
[reset]: https://support.wyze.com/hc/en-us/articles/12016177412123-How-do-I-reset-the-position-of-my-Wyze-Cam-Pan-v3
[db]: https://support.wyze.com/hc/en-us/articles/7870010168219-Wyze-Video-Doorbell-Features
[voip]: https://support.wyze.com/hc/en-us/articles/26141395081115-How-do-I-enable-VOIP-calls-on-Wyze-Video-Doorbell-v2
[chime]: https://support.wyze.com/hc/en-us/articles/19797589176859-My-existing-chime-won-t-ring
[camchime]: https://support.wyze.com/hc/en-us/articles/22710192953755-Can-I-use-a-Wyze-Cam-as-a-chime-for-Wyze-Video-Doorbell-v2
