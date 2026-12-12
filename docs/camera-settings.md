# M8 | Per-camera settings

Started December 11, 2026 · [Parent #182](https://github.com/pkkid/cam-ui/issues/182) · [Interactive mockup](mockups/08-camera-settings.html) · [Roadmap](roadmap.md)

**Goal.** Open a camera, change what it watches, records or alerts on, and see what the camera actually accepted. Keep live video, listening and Talk working throughout. A slow settings request must never make a playing camera look offline.

**First usable checkpoint (M8.1 to M8.8).** Deliver the searchable overview with today's working controls, device details and local preferences. Prove one complete write with Notifications, including a delayed or contradictory response. Then add the zone editor and event rules as the first new workflows. Enable each real device feature as its evidence permits. Unknown protocols for one camera must not hold up improvements for the others.

The maintainer approved M7 commit [`ecc1ca6`](https://github.com/pkkid/cam-ui/commit/ecc1ca6dae9765bb6db342493ae1fa7ff1eba0b7) as the baseline for `milestone/M8`. M7.R and its [streaming and release checks](wyze-streaming.md) remain open.

**Review prepared December 12, 2026.** The [M8 review](reviews/M8.md)
records the checks and [remaining manual work](reviews/M8.md#manual-checks).
See the [support matrix](wyze-api/settings-support.md) for each model.
Notifications and coupled motion now check fresh configuration. The new
device workflows remain demo only. Both real lamp outputs are withheld.
Maintainer approval and merge into `main` are pending.

## What exists and what needs proof

| Starting point at `ecc1ca6` | Consequence for M8 |
| --- | --- |
| [Camera](ux/pages/camera.md) already mounts the player, control bar, Today strip, PTZ, details and actions. [ControlsSection](../src/renderer/src/features/camera/ControlsSection.tsx) optimistically changes switches. | Keep one mounted player. Share one confirmed value and pending state between the overview and every detail page. Preserve all current controls and shortcuts. |
| [Wyze controls](../src/core/brands/wyze/controls.ts) cache device properties for ten minutes. [The engine](../src/core/engine.ts) caches queries separately, queues writes per camera and invalidates after a write. | A fresh UI query can still return old properties. Add targeted readback that goes through both layers. Avoid fetching details for every camera on the wall. |
| [The property map](../src/core/brands/wyze/properties.ts) writes both `P1047` and `P1001` for motion, reads one, and uses `P1` for notifications. | Prove whether detection and motion recording are independently configurable. If coupled, show one control explaining both effects. Do not build independent switches over the same bits. |
| The Cam v4 spotlight property `P1063` can echo a change while the lamp stays dark. Floodlight `P1056` also has an unresolved hardware check in [M6](reviews/M6.md). | Keep the v4 spotlight disabled at the capability source. Check the existing floodlight mapping separately. Suppress misleading controls on affected models. A successful API reply alone cannot qualify a lamp. |
| Night vision, status light, rotation and logo have commands, but the Wyze frame map in [streamd/settings.go](../streamd/settings.go) is empty. | Reuse the commands. No device support claim until a route, allowed values and verification method exist. Use the M7 worker and private pipes for session operations. |

### Support decisions

Maintain separate cloud and session tables under [wyze-api](wyze-api/endpoints.md) with one row per setting, model and applicable firmware range. Record account prerequisites, transport, read and write evidence separately, valid values, interactions, date, test and remaining manual check. Unknown model or firmware combinations inherit no speculative support.

| Evidence | What the person sees |
| --- | --- |
| Existing local preference | “On this computer”, with its real scope and persistence. |
| Confirmed read, no safe write | Current value with a read-only explanation. |
| Verified setting or action | A control if the device and account offer it. Session-only controls explain when a live connection is needed. |
| Documented mobile-only task applicable to this device | A short “Wyze app” instruction, without a fake switch, external navigation or new credentials. |
| Unknown, unsupported or unavailable to the account | Hide the control, search result and empty category. Direct unsupported commands return `not_supported`. An ordinary read failure instead shows “Unavailable” with Retry. |
| Demo only | Interactive in demo, absent from real capability lists. Never substitute demo pictures, values or controls for missing data. |

Use public documentation for behavior and permissible public protocol references for mappings. Check existing [sanitized captures](wyze-api/captures.md) before mapping responses. No mobile app reverse engineering, guessed property IDs or copied AGPL code. An invented fake verifies our handling of a protocol, never its existence on a real camera.

## Shared design decisions

1. **Navigation.** Enter Camera settings from the existing Camera view. Keep the camera switcher, video, audio controls, Today strip and current stream identity. Use the mockup's quick controls and searchable categories, with Back returning to the same scroll position and focus. Stack sections on narrow windows. The mockup's demo tabs and Reset demo stay out of production. Use [Cam UI components and theme tokens](design/design-system.md).
2. **Commands.** Retain current IDs and result shapes. Propose a camera-scoped `camera.settings.get` for one group at a time. Return typed values, supported choices or bounds, availability and freshness. Keep `camera.list` lightweight. Use explicit validated setters per setting or coupled group, never a public arbitrary property writer. Add IDs to the [command catalogue](architecture/commands.md) with their implementation. All surfaces use `engine.execute`, capability checks and the same errors. The renderer gets no raw Wyze property or action IDs, secrets or source URLs.
3. **Reads.** Key state by account generation, camera and group. Fetch on entry when stale, on deliberate refresh and after writes. Share concurrent device reads across groups. Reuse the existing Wyze limiter, respect its reset time and leave room for streaming and Events. No new background polling. Clear caches on logout or device removal. Discard late responses after writes, account changes or navigation.
4. **Writes.** Show the draft or “Saving” separately from the last confirmed value. Serialize with the engine queue. Revalidate the target and coupled values inside the queue. For edits based on a previous read, reject a stale draft and offer reload before overwriting someone else's change. Send once. For readable settings, bypass stale caches and check the affected fields, allowing one delayed recheck after the existing settle interval if budget permits. A matching fresh read commits the configuration value. It cannot prove physical output. On mismatch show the actual value and the error. On timeout or a partial multi-field write show “Could not verify”, preserve the draft and offer a read-only refresh. Never retry a write or blindly undo it. For one-shot actions report “Requested” until the outcome is observable.
5. **Safety.** Normal reversible changes use `write`. Use `confirmWhen` for changes that can reduce coverage, recording or alerts, including narrower zones and rules. Explain the affected camera and consequence before sending. Audible warnings, siren, restart and power off require disruptive confirmation. Formatting is destructive and requires typed camera name in the window and Full access on CLI/MCP. Enforce confirmations in core even when called without the UI. Never log zone masks, access records, account data or credentials. No extra image capture or persistence.

## Stories and dependencies

Use one PR per story into `milestone/M8`. Tick the task and add its PR number here. “After” lists hard dependencies. Independent stories can start as soon as their prerequisites land. Each story inherits the [shared checks](#acceptance-across-stories). Small additive registration and command catalogue edits are shared. Coordinate other shared changes with the lead. Paths starting with `settings/` are relative to `src/renderer/src/features/camera/`.

### Foundations and first usable release

- [x] **M8.1 Contracts** ([#183](https://github.com/pkkid/cam-ui/issues/183)) ✅ ([#205](https://github.com/pkkid/cam-ui/pull/205))
  - **After** Shared planning PR
  - **Scope** Own `src/core/model.ts`, `backend.ts`, capability checks, command registration conventions and the settings section of the command catalogue. Define typed groups, availability, validation, pending outcomes and a small shared event type vocabulary.
  - **Files** `src/core/model.ts`, `src/core/backend.ts`, `src/core/settings-groups/*` contracts, capability/registry tests, `docs/architecture/{commands,backends,data-model}.md`.
  - **Acceptance** Fixtures cover supported, read-only, unknown, temporarily unavailable and unentitled cases. Existing command shapes still pass. Give each feature its own module and registration point.

- [x] **M8.2 Cloud evidence** ([#184](https://github.com/pkkid/cam-ui/issues/184)) ✅ [PR #206](https://github.com/pkkid/cam-ui/pull/206) · [Cloud support table](wyze-api/settings-cloud.md)
  - **After** Shared planning PR
  - **Scope** Own the cloud support table. Inventory motion, recording, alert, lighting and account settings against existing captures, public sources and Wyze mappings.
  - **Files** `docs/wyze-api/settings-cloud.md`.
  - **Acceptance** Document the two-property motion write, missing reads, account restrictions and partial failure cases. For each feature identify a safe adapter candidate or the exact missing evidence.

- [x] **M8.3 Session and device evidence** ([#185](https://github.com/pkkid/cam-ui/issues/185)) ✅ [PR #207](https://github.com/pkkid/cam-ui/pull/207) · [Session support table](wyze-api/settings-session.md)
  - **After** Shared planning PR
  - **Scope** Own a separate session support table. Check zones, image, audio, light output, SD, Pan, doorbell and clock behavior against available sources and the local worker.
  - **Files** `docs/wyze-api/settings-session.md`.
  - **Acceptance** Record per-model routes, return data, grid geometry and limits where known. Flag physical checks separately. Include an explicit decision on the existing floodlight and disabled spotlight. No speculative frames.

- [x] **M8.4 Settings reads and writes** ([#186](https://github.com/pkkid/cam-ui/issues/186)) ✅ ([#210](https://github.com/pkkid/cam-ui/pull/210))
  - **After** M8.1
  - **Scope** Own `engine.ts`, `poll.ts`, Wyze cache lifecycle and the shared group query. Use Notifications as the reference implementation.
  - **Files** `src/core/{engine,poll}.ts`, `src/core/commands/camera-settings.ts`, `src/core/brands/wyze/{backend,controls,settings}.ts`, query/cache tests, `docs/architecture/wyze-client.md`.
  - **Acceptance** A warm ten-minute cache cannot hide an external change on refresh. An old account cannot repopulate the cache. Tests for old reads, queued edits, partial failure, logout and rate limits pass. Opening a category adds no device reads for unrelated cameras.

- [x] **M8.5 Camera shell** ([#187](https://github.com/pkkid/cam-ui/issues/187)) ✅ ([#209](https://github.com/pkkid/cam-ui/pull/209))
  - **After** M8.1
  - **Scope** Own `CameraView.tsx`, settings navigation, group composition, shared rows, draft controls and search. Build against typed demo fixtures.
  - **Files** `src/renderer/src/features/camera/{CameraView,VideoPane}.tsx`, `settings/{index,Shell,Navigation,Rows,Overview,drafts,search}.*`, shared settings UI tests and demo shots.
  - **Acceptance** Keyboard navigation, search, no matches, unsaved changes, camera switch, narrow layout and light/dark themes work. Opening a section does not remount video or capture arrow keys meant for controls.

- [x] **M8.6 Test fixtures** ([#188](https://github.com/pkkid/cam-ui/issues/188)) ✅ ([#208](https://github.com/pkkid/cam-ui/pull/208))
  - **After** M8.1
  - **Scope** Own the demo and fake entry points, deterministic fault controls and request counters. Provide v4, Pan, doorbell, floodlight and limited-permission profiles.
  - **Files** `src/core/demo/{backend,settings,fixtures}.*`, `test/fake-wyze/{server,fixtures,settings,README}.*`, test helpers and tests for deterministic failure profiles.
  - **Acceptance** Tests can inject stale reads, accepted-but-unchanged writes, partial application, offline sessions, 429s, account changes and missing features. Fixtures reset between tests and never reach Wyze.

- [x] **M8.7 First end-to-end control** ([#189](https://github.com/pkkid/cam-ui/issues/189)) ✅ ([#212](https://github.com/pkkid/cam-ui/pull/212))
  - **After** M8.4, M8.5, M8.6
  - **Scope** Connect the overview, quick controls and existing actions. Reuse the shared confirm flow and pending state across views.
  - **Files** `src/renderer/src/features/camera/{ControlsSection,ActionsSection}.tsx`, `settings/{QuickControls,useCameraWrite}.*`, current control tests, `test/e2e/camera-settings-fake.test.ts`.
  - **Acceptance** Toggle Notifications in demo and on the fake, cancel disabling it, simulate a false success, refresh and switch cameras mid-save. UI, CLI and MCP agree. Existing motion, PTZ, siren, restart, power and supported light controls remain reachable.

- [x] **M8.8 Device and playback** ([#190](https://github.com/pkkid/cam-ui/issues/190)) ✅ ([#211](https://github.com/pkkid/cam-ui/pull/211))
  - **After** M8.5
  - **Scope** Own Device & access and Advanced. Reuse `app.cameras.set` for local name, existing details, `stream.path.set` and `stream.quality.set`. Add relevant Wyze app guidance for firmware updates, RTSP, sharing, access history and Reset Services.
  - **Files** `src/renderer/src/features/camera/settings/{Device,Advanced,Playback}.*`, stream preference tests and `src/core/commands/stream.ts` if needed.
  - **Acceptance** Device details stay accurate when offline. Local names preserve group and order. HD/SD and offered paths agree with the control bar and Settings. Only offer Auto quality if it actually clears a saved choice. No RTSP URLs or account details cross IPC.

### Feature stories

Each feature owns its section under `src/renderer/src/features/camera/settings/`, its command module under `src/core/commands/`, demo behavior, domain fixtures and tests. Use the shared contracts from M8.1. The following stories include real adapters where the evidence is ready. A demo-only outcome must be labelled as such in the PR and review. Record remaining device work using the follow-up rule below.

- [x] **M8.9 Detection zone** ([#191](https://github.com/pkkid/cam-ui/issues/191)) ✅ ([#216](https://github.com/pkkid/cam-ui/pull/216))
  - **After** M8.3, M8.4, M8.5, M8.6
  - **Scope** Overlay the existing video. Support on/off, paint, erase, undo per stroke, select all, clear, count, Save and Cancel.
  - **Files** `src/renderer/src/features/camera/settings/zone/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-zone.ts`, `test/fake-wyze/zone.ts`, matching tests and domain docs.
  - **Acceptance** Derive grid size, orientation and bit order from the device contract. Round-trip asymmetric masks, including rotation, letterboxing and non-16×9 grids. Arrow keys and Space edit without PTZ or Talk. Disable editing without usable video. Reject empty active masks. Cancel and failed saves preserve confirmed state.

- [x] **M8.10 Detection controls** ([#192](https://github.com/pkkid/cam-ui/issues/192)) ✅ ([#218](https://github.com/pkkid/cam-ui/pull/218))
  - **After** M8.2, M8.3, M8.7
  - **Scope** Motion and sound sensitivity, tagging, motion warning and warning sound.
  - **Files** `src/renderer/src/features/camera/settings/detection/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-detection.ts`, `test/fake-wyze/detection.ts`, matching tests and domain docs.
  - **Acceptance** Honor actual bounds and steps. One slider commit sends one change. No audio plays on selection. Enabling an audible warning asks first. The motion master agrees with the overview.

- [x] **M8.11 Event rules** ([#193](https://github.com/pkkid/cam-ui/issues/193)) ✅ ([#215](https://github.com/pkkid/cam-ui/pull/215))
  - **After** M8.2, M8.4, M8.5, M8.6
  - **Scope** Own the Record/Notify matrix, motion and sound recording, All events vs Smart events, per-type recording and notification selections, and scheduling guidance.
  - **Files** `src/renderer/src/features/camera/settings/rules/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-rules.ts`, `test/fake-wyze/rules.ts`, matching tests and domain docs.
  - **Acceptance** Exercise person, friendly faces, pet, vehicle, package, other motion and sound. Filter by account and model. Preserve unknown flags and dormant choices. Apply only verified dependencies between columns. Report partial saves. Never silently turn off notifications or motion detection.

- [x] **M8.12 Notifications and alarms** ([#194](https://github.com/pkkid/cam-ui/issues/194)) ✅ ([#219](https://github.com/pkkid/cam-ui/pull/219))
  - **After** M8.2, M8.7
  - **Scope** Own push master, active summary, Manage link to the matrix, smoke and CO alarm sound detection.
  - **Files** `src/renderer/src/features/camera/settings/alerts/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-alerts.ts`, `test/fake-wyze/alerts.ts`, matching tests and domain docs.
  - **Acceptance** All entry points reflect one master. Alarm recognition, general sound triggers, recorded audio and siren are distinct. Disabled alerts explain their effect. Integration checks the summary against M8.11.

- [x] **M8.13 microSD recording** ([#195](https://github.com/pkkid/cam-ui/issues/195)) ✅ ([#214](https://github.com/pkkid/cam-ui/pull/214))
  - **After** M8.3, M8.4, M8.5, M8.6
  - **Scope** Card status, capacity, free space, local recording, continuous vs events only. Link to the shared recorded-audio field.
  - **Files** `src/renderer/src/features/camera/settings/storage/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-storage.ts`, `test/fake-wyze/storage.ts`, matching tests and domain docs.
  - **Acceptance** Cover absent, full, unreadable and changing cards. Cloud recording and local mode remain independent. Stopping or narrowing recording asks first. Use `camera.sd.get` for card details when supported.

- [x] **M8.14 Format card** ([#196](https://github.com/pkkid/cam-ui/issues/196)) ✅ ([#221](https://github.com/pkkid/cam-ui/pull/221))
  - **After** M8.13
  - **Scope** Isolate `camera.sd.format` from routine writes.
  - **Files** `src/renderer/src/features/camera/settings/format/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-format.ts`, `test/fake-wyze/format.ts`, matching tests and domain docs.
  - **Acceptance** A readable card alone grants no format permission. Wrong name, camera switch, changed card, cancelled confirm and insufficient access cause zero writes. Show progress and re-read status. Simulate interruption without automatic retry. Default to demo until independently proven safe.

- [x] **M8.15 Image and audio** ([#197](https://github.com/pkkid/cam-ui/issues/197)) ✅ [PR #213](https://github.com/pkkid/cam-ui/pull/213)
  - **After** M8.3, M8.4, M8.5, M8.6
  - **Scope** Night vision mode, switch conditions, IR, status LED, rotate 180°, timestamp, logo and Record sound. Own the audio field used by Storage.
  - **Files** `src/renderer/src/features/camera/settings/image/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-image.ts`, `test/fake-wyze/image.ts`, matching tests and domain docs.
  - **Acceptance** Conditional choices follow the reported modes. Rotation invalidates stale zone drafts. Changing recorded audio never unmutes playback or requests the PC microphone. Verify image controls against session availability.

- [x] **M8.16 Lighting** ([#198](https://github.com/pkkid/cam-ui/issues/198)) ✅ ([#217](https://github.com/pkkid/cam-ui/pull/217))
  - **After** M8.2, M8.3, M8.4, M8.5, M8.6
  - **Scope** Separate lamp output from automatic policy. Cover spotlight and floodlight, brightness, auto/manual, all motion, smart and custom triggers, plus ambient light.
  - **Files** `src/renderer/src/features/camera/settings/lights/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-lights.ts`, `test/fake-wyze/lights.ts`, matching tests and domain docs.
  - **Acceptance** An echo-only lamp fixture cannot qualify a model. No unsupported manual output switch. Test policy changes without firing the lamp. Record separate evidence for actual light, brightness and triggers before enabling each.

- [x] **M8.17 Pan cameras** ([#199](https://github.com/pkkid/cam-ui/issues/199)) ✅ ([#220](https://github.com/pkkid/cam-ui/pull/220))
  - **After** M8.3, M8.4, M8.5, M8.6
  - **Scope** Tracking, speed, home, reset position, Pan Scan and waypoint list. Keep editing waypoints in the mobile app until supported.
  - **Files** `src/renderer/src/features/camera/settings/pan/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-pan.ts`, `test/fake-wyze/pan.ts`, matching tests and domain docs.
  - **Acceptance** Only show supported operations. Preserve D-pad and Home. If scanning conflicts with a zone, explain the loss of coverage, require confirmation and retain the mask where supported. Test this interaction with M8.9 at integration.

- [x] **M8.18 Doorbells** ([#200](https://github.com/pkkid/cam-ui/issues/200)) ✅ ([#222](https://github.com/pkkid/cam-ui/pull/222))
  - **After** M8.2, M8.3, M8.4, M8.5, M8.6
  - **Scope** Chime type and ring notifications, with guidance for phone calls and quick responses.
  - **Files** `src/renderer/src/features/camera/settings/doorbell/`, `src/core/{commands,settings-groups,demo,brands/wyze}/camera-doorbell.ts`, `test/fake-wyze/doorbell.ts`, matching tests and domain docs.
  - **Acceptance** Show valid chime choices only. No test ring on opening a page. Confirm disabling alerts. A doorbell without power control never inherits one from the standard camera panel.

- [x] **M8.19 Advanced feasibility** ([#201](https://github.com/pkkid/cam-ui/issues/201)) ✅ ([#223](https://github.com/pkkid/cam-ui/pull/223))
  - **After** M8.3, M8.8
  - **Scope** Check PC hardware decoding scope and camera clock sync separately.
  - **Files** Advanced playback section under `src/renderer/src/features/camera/settings/`, `docs/wyze-api/clock-and-decoder.md`, corresponding command and tests if verified.
  - **Acceptance** Show an effective decoder status only if observable. If global or restart-bound, place a supported preference in app Settings and explain its scope. Never simulate a per-camera switch. For Sync time verify clock source, offset and result. Keep unproven operations guidance-only.

### Bringing a feature to real cameras

For each setting with adequate evidence, the owning feature PR implements the following path. Start with a failing test for a known value and for a camera that must refuse the same operation.

1. Add the typed setting or action and command schema. Keep read, change and destructive permissions distinct. Recheck support in the backend before dispatch. A CLI or MCP caller cannot bypass a hidden or read-only control.
2. For cloud settings, extend [the Wyze backend](../src/core/brands/wyze/backend.ts) through its existing client. Map units, enums and composite values in a feature module. The current boolean setter cannot represent masks, ranges or rules. Validate both directions and preserve unrelated bits. Reject unknown destructive combinations.
3. For a proven session setting, extend [the streams contract](../src/core/streams.ts), its TypeScript client, Go validation and the active session handler together. Add a matching fake and Go protocol test. Check whether the chosen path supports the operation. Never redial a camera or silently switch from cloud to LAN to edit a setting.
4. Exercise the read, change, fresh read and failure paths via the fake. Compare with the evidence table. If a real-world effect needs a maintainer check, keep the mapping out of the production allowlist until it passes. Record the result separately for every control in that group.

### Integration and review

- [x] **M8.20 Integration and regression** ([#202](https://github.com/pkkid/cam-ui/issues/202)) ✅ ([#224](https://github.com/pkkid/cam-ui/pull/224))
  - **After** M8.7 through M8.19
  - **Scope** Own cross-section behavior, access tests, final UX documentation and support matrix reconciliation.
  - **Files** `test/e2e/settings-*.test.ts`, security and regression tests, `docs/ux/pages/camera.md`, `docs/wyze-api/settings-*.md`, narrowly scoped integration fixes.
  - **Acceptance** All scenarios below pass. Every setting has a recorded disposition per relevant profile. Ship a list of what works directly, what needs the mobile app and what remains unknown.

- [x] **M8.7-fix Action feedback** ([#246](https://github.com/pkkid/cam-ui/issues/246)) ✅ [PR #247](https://github.com/pkkid/cam-ui/pull/247). Clarify missed push alerts, distinguish requests from observed results and fix the image evidence link.

- [x] **M8.R Maintainer review** ([#203](https://github.com/pkkid/cam-ui/issues/203)) ✅ [Review prepared](reviews/M8.md). Approval and merge remain with the maintainer.
  - **After** M8.20 and any device enablement selected for this release
  - **Scope** Collect manual checks in `docs/reviews/M8.md` and review evidence against each advertised capability.
  - **Files** `docs/reviews/M8.md`, `docs/roadmap.md`, `docs/camera-settings.md`.
  - **Acceptance** Record tested model and firmware ranges without identifiers. Remove or withhold failed mappings. List remaining gaps with owners and evidence needed. Maintainer decides release and merge.

### How to divide the work

- **M8.1, M8.2 and M8.3 can start together** because they have disjoint files. After M8.1, start M8.4, M8.5 and M8.6 together. M8.8 can start once the shell lands.
- **Prioritize M8.7, M8.9 and M8.11** for the first feature branches. They exercise a normal switch, a visual draft and coupled rules. Storage, image, lighting, Pan and doorbell can proceed independently as their prerequisites clear. M8.10 and M8.12 share the tested master switches from M8.7. M8.14 follows Storage. Run integration scenarios as soon as the relevant pair of sections lands. M8.20 is the final pass.
- **Keep shared edits small.** Each feature adds one registration and a small catalogue entry. The contract owner handles changes to shared types and backend interfaces. The shell owner handles shared navigation and player edits. The fixture owner handles fake routing. Place feature logic in separate files. Serialize edits to the same Wyze mapping or worker dispatcher. Avoid concurrent rewrites of shared tables.
- **Link sections by capability.** Register destinations and fields once. Hide links until their targets land. M8.11 owns per-type notification choices, M8.12 owns the master and M8.15 owns recorded audio. M8.20 checks the combined behavior. No second copy of a setting.
- **Split out device work when needed.** For a large adapter or one awaiting evidence, create a follow-up per feature and model family. Depend on the relevant evidence and feature stories. Name the missing proof, supported firmware, route, negative fixture and acceptance test. Keep the item blocked until evidence exists. Promote a mapping only after its checks pass. A missing lamp command cannot block unrelated controls.
- **GitHub handoff.** Track dependencies and status under [#182](https://github.com/pkkid/cam-ui/issues/182) on [project 7](https://github.com/users/pkkid/projects/7). Include the relevant mockup section, dependencies, file owner, acceptance checks and manual evidence in each story. Start parallel work once the plan, roadmap and mockup land on the shared base. Only the maintainer merges the final milestone PR into `main`.

## Acceptance across stories

1. **Commands and security.** Follow [testing](testing.md) and [security](architecture/security.md). Test every command through the demo engine for success, bad parameters, unsupported devices, confirmation and access denial where applicable. Exercise CLI table/JSON and MCP schema, grants and execution. Check audit, IPC and error redaction with planted secrets. No raw Wyze payloads, URLs, face identities or access history in outputs.
2. **Deterministic failures.** Run the fake with an isolated profile and loopback origin. A delayed old read cannot overwrite a new value. Simulate two concurrent editors, an external change, one failed field in a pair, a disappearing capability, wrong camera, session loss and sign-out during a save. Assert actual request counts, no repeated writes, no polling loop and no traffic during a rate-limit pause.
3. **Playback.** While playing a synthetic stream, open every category, edit a draft, trigger a slow or failed read and return. Assert zero extra camera dials from navigation or ordinary settings changes, continuing decoded frames and unchanged audio state. Talk still releases on focus loss. Other tiles remain playable. Deliberate path changes and restarts have separate recovery checks.
4. **UX.** Capture headless demo shots with `pnpm ui:shot` in Gruvbox Hard dark and a light theme, wide and narrow. Check keyboard-only zone editing, screen reader labels, contrast, focus after Cancel, dirty navigation and search filtering. Never show invented imagery on a failed real stream.
5. **Gates.** Run `pnpm check` per story. Run relevant fake end-to-end tests as each flow lands. Run `pnpm test:e2e` and `pnpm test:streaming` for integration and worker changes. Update [Camera UX](ux/pages/camera.md), [command docs](architecture/commands.md), [backend docs](architecture/backends.md) and [worker docs](architecture/stream-server.md) alongside the corresponding behavior.

**Hardware boundary.** Agents use demo and fakes. Only the limited, sequential read-only metadata checks in [AGENTS.md](../AGENTS.md) are permitted on real devices. Filter through `jq` to shapes, counts and booleans. No real pictures, streams or writes. Collect remaining checks once for the maintainer using `MANUAL: what | steps | expected | risk`. For a lamp, check visible output and return to the prior state on a test device. For a zone, check motion inside and outside an asymmetric mask. For recording, verify actual new footage and the separate notification outcome. Never require erasing a populated card. If a safe check is unavailable, keep that capability withheld.

## Coverage of the original request

| Original items | Responsible stories |
| --- | --- |
| 1 to 5, zone, warning, tagging and sensitivities | M8.9, M8.10 |
| 6 to 10, recording triggers, preferences and event types | M8.11 |
| 11, microSD | M8.13, M8.14 |
| 12 to 15, push settings, smoke and CO | M8.7, M8.11, M8.12 |
| 16 to 18, spotlight policy and triggers | M8.16 |
| 19 to 26, night vision, picture and audio | M8.15 |
| 27 to 29, decoder, time and RTSP | M8.8, M8.19 |
| 30 to 34, sharing, history, info, restart and Reset Services | M8.7, M8.8 |
| Additional controls from the mockup | M8.7, M8.8, M8.11, M8.13, M8.14, M8.16, M8.17, M8.18 |
