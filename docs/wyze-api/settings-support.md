# Camera settings support in M8

Reviewed 2026-12-12 for [#202](https://github.com/pkkid/cam-ui/issues/202).
The [profile test](../../test/settings-profiles.test.ts) checks the model
rows against the camera mapper, controls, actions and search results.
[Cloud evidence](settings-cloud.md) and [session evidence](settings-session.md)
record the sources and missing proof. No firmware range has been qualified
by the integration tests. A synthetic camera with a similar name grants
no device support.

## Direct controls and mobile instructions

Every model in this table has **Notifications**. **Motion** means one
coupled control for motion detection and motion event recording. Both
controls check the current values before saving and verify them on a fresh
read. Missing or disagreeing values block the edit. A match verifies the
configuration only. Delivery, actual recordings and the scope of a shared
account still need independent checks.

**Actions** are requests. Power means on and off. Pan movement includes
the direction pad, absolute positioning by command and Home over an active
LAN session. No action acknowledgement proves a physical outcome.

| Wyze model | Motion | Actions | Additional Wyze app instructions |
| --- | --- | --- | --- |
| Cam v2 | Yes | Power, restart | RTSP |
| Cam v3 | Yes | Power, restart, siren | RTSP, Sync time |
| Cam v3 Pro | Yes | Power | None |
| Cam v4 | Yes | Power, restart, siren | Device Access History, Sync time |
| Cam Pan | Yes | Power, restart | RTSP |
| Cam Pan v2 | Yes | Power | None |
| Cam Pan v3 | Yes | Power, Pan movement | RTSP |
| Cam Pan Pro | Yes | Power | None |
| Cam Outdoor v2 | Unknown | Power | None |
| Cam Floodlight v2 | Yes | Power | None |
| Video Doorbell | Yes | Restart | Calls, quick responses |
| Video Doorbell v2 | Yes | None | Calls |

- **On this computer** the local name, HD or SD and stream path persist in
  app settings. The path menu offers Auto and LAN, plus Wyze cloud on Cam
  v3 and v4. [Hardware decoding](clock-and-decoder.md) is automatic.
  There is no verified decoder status or per-camera override.
- **Device details** show reported model, firmware and network information.
  Live resolution, bitrate and route require a playing stream. All listed
  models have Wyze app instructions for updates, sharing and Reset Services
  if offered. The app determines eligibility. Cam UI never requests access
  history, invitees or RTSP credentials. Keep account-wide push and snooze
  in the mobile app.
- **Other models** with no path in the [model table](../../src/core/brands/wyze/models.ts)
  and unknown models have no device settings, actions or playback preferences.
  Local naming and available device details remain. A known model also needs
  a signed-in account with access to that camera. The cloud adapter cannot
  infer per-user permissions from the role number. A server refusal can
  therefore occur even when a control is present.

## What remains unverified on hardware

These controls are **demo only**. On real cameras the corresponding fields
are hidden across all models. The middle column identifies where to seek
evidence first. For any other combination the route, availability and
firmware support remain unknown. Use the Wyze app where it offers the
feature. Only the instructions listed above appear on real camera pages.

| Feature | Relevant device work | Evidence needed before enablement |
| --- | --- | --- |
| Zone, saved mask and enablement | v3/v4, Pan and Pan v3, both doorbells, Outdoor v2 | Geometry, sensor orientation, encoding, saved pose and PIR interaction. Verify asymmetric inside/outside motion after rotation. |
| Motion and sound sensitivity, tagging | v3/v4 | Separate scales, steps and overlay state. Verify threshold and actual tagging independently. |
| Motion warning and sound | v4, Floodlight v2, Doorbell v2 | Allowed sounds, grants, silent selection and separately confirmed audible activation. |
| Motion recording independent of detection, sound recording trigger, All or Smart events, Record and Notify selections | v3/v4 first | Separate trigger, tagging, recording and push fields, role and service eligibility. Check new footage and push separately. Scheduling stays in Wyze Automations. |
| Notify for summary, smoke and CO recognition | v3/v4 first | Confirm actual per-type push settings and two independent alarm flags. Neither the push master nor ordinary sound events establish these. |
| Card status, capacity, free space, local recording and Continuous or Events only | [Slot models](settings-session.md#which-models-have-a-route) | Units, replacement identity, absent/full/unreadable states and actual footage per mode. Original Doorbell has no slot. Pan Pro slot support is unknown. |
| Format card | Each slot model separately | Independent erase permission, same-card guard, progress and completion. No Wyze format route. Keep withheld without a safe disposable-media test. |
| Night vision, switch threshold, infrared, status light, rotation, timestamp, logo and Record sound | [Image evidence by model](settings-session.md#image-and-recorded-sound-m815) | Read and verify each field and its choices separately, then inspect output. Check zone orientation and audio on local and cloud recordings. |
| Spotlight and floodlight output, brightness, Auto or Manual, all motion, Smart and Custom triggers, ambient light | v4 spotlight and Floodlight v2 separately | **Both outputs withheld.** A property echo can leave the lamp dark. Verify visible output and restoration, then each level and automatic trigger separately. Ambient mode needs its own Floodlight v2 evidence. |
| Tracking, rotation speed, saved Home, reset position, Pan Scan and waypoints | Cam Pan and Pan v3 first | Pose and scan readback, motor limits, zone conflict and mask retention. Edit waypoints in the mobile app. |
| Chime and ring alerts | Both doorbells, installed chime on v2 | Hardware choices, ring-specific push and silent settings changes. Keep phone calls and quick replies separate. |

Before enabling any row, record model, firmware, date, role and service
eligibility. Establish a permitted route and a sanitized read, a separate
write and a fresh result. Test the wrong model, revoked grant, missing
session and stale baseline with zero sends. See the [requirements for enabling a feature](settings-session.md#verification-before-enablement).

## Demo profiles

These are the default [invented fixtures](../../src/core/demo/fixtures.ts).
All six camera profiles have the two masters, both sensitivity sliders,
motion tagging, night vision, status light, restart and local playback
preferences. All except Front door have power, rotation, timestamp, night
switch conditions, IR, Record sound and local card recording. Siren is
available on Driveway, Backyard, Nursery and Garage.

Front door, Driveway, Backyard, Nursery and Garage have Wyze app guidance
for updates, sharing and Reset Services. Driveway adds access history.
Driveway and Backyard include Sync time. Backyard and Nursery include
RTSP. Living room and Shed have no mobile instructions.

| Profile | Zone and detection | Rules and alarms | Other demo controls |
| --- | --- | --- | --- |
| Driveway, v4 | 16×9, warning with voice or tone | All seven types. Smoke and CO | Spotlight with Smart and Custom triggers, logo, format |
| Backyard, v3 with accessory | No zone, warning with voice or tone | All except friendly faces. Smoke and CO | Floodlight with Smart, Custom and ambient light. No format |
| Nursery, Pan v3 | 13×7, no warning | Person, pet, other motion and sound. Smoke only | Pan controls and scan, waypoint list, format. IR offers Far and Off |
| Front door, Doorbell v2 | 9×13, voice warning | Person, package, other motion and sound. No alarms | Installed chime or Off, ring notifications, calls and quick response guidance |
| Garage, v3 Pro | 16×9, no warning | Person, other motion and sound. Smoke and CO | Offline initially. Spotlight with all motion only. No format |
| Living room, OG | No zone or warning | No matrix or alarms | Off initially. Spotlight with all motion only. No format |
| Shed, video only | None | None | Local name and details only |

The seven [rule types](../../src/core/demo/camera-rules.ts) are person,
friendly faces, pet, vehicle, package, other motion and sound. The face
option is a category flag only. The five matrix profiles include scheduling
instructions. Both demo lamp types have manual output, brightness, Auto
or Manual policy and all motion. Demo changes never alter bundled clips.

The limited demo profile removes device write capabilities. Available
read-only fields can still show values, including card details, without
granting format. The [limited cloud fake](../../test/fake-wyze/settings.test.ts)
instead refuses writes at the server. Neither fixture establishes real
shared-user grants. [Playback tests](../../test/e2e/settings-playback.test.ts)
exercise all four initially playing camera profiles and check producer
starts independently of viewer identity.
