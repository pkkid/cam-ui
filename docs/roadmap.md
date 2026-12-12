# Roadmap

Milestones (`M<n>`) are slices a user can try, run with the
`milestone-plan` and `milestone-review` skills as in Mesh UI. Each is made
of stories (`M<n>.<k>`), one PR each, and ends with the maintainer's
review `M<n>.R`. Only the next milestone has stories; later ones have a
goal line. Stories become GitHub issues in `pkkid/cam-ui` one milestone at
a time, after the maintainer approves them here.

Rules for running milestones are in [AGENTS.md](../AGENTS.md#milestone-runs).
The design lives in [docs/](README.md): every story names the docs it
implements. Mesh UI (`~/Projects/mesh-ui`) is the source for everything a
doc says is "as Mesh UI": stories port its code rather than rewrite it.

Lessons carried over from Mesh UI's roadmap:
- Capture before mapping: a story that maps a real API response captures
  its shape read-only first (M3 onwards).
- Shared files that several stories add to (`src/core/model.ts`,
  `src/shared/types.ts`, `src/core/poll.ts`, the registration indexes) are
  listed as hotspots and only grow by small additive edits.
- A story that adds a sensitive command lists `src/cli/format.ts` and tests
  the CLI table output.

## Overview

| Milestone | Goal | Status |
| --- | --- | --- |
| M0 | Proof of concept: the stock go2rtc binary plays the maintainer's real cameras ([runbook](m0-proof-of-concept.md)) | ✅ A Wyze camera played over the LAN through go2rtc v1.10.0's Wyze source. Per-model results move to M3's manual checks |
| M1 | Skeleton: run the app, CLI and MCP in demo mode and see the wall of demo cameras, with themes, the palette and Settings basics | ✅ ([milestone](https://github.com/pkkid/cam-ui/milestone/1)) |
| M2 | Stream server: `streamd` built from go2rtc's packages, demo clips over WebRTC into real wall tiles, `stream.*` commands, packaging for every target | ✅ ([review](reviews/M2.md), [milestone](https://github.com/pkkid/cam-ui/milestone/2)) |
| M3 | Wyze sign-in and live cameras: Wyze client, sign-in with API key and second factor, `camera.import`, keys in the `SecretStore`, `wyze://` streams over the LAN, the wall on real cameras (manual checks) | ✅ ([review](reviews/M3.md)) |
| M4 | Camera view and controls: Camera view, settings and actions with confirms, pan and tilt, snapshots | ✅ ([review](reviews/M4.md)) |
| M5 | Events: event list, clips, the today strip, Events view | ✅ ([review](reviews/M5.md)) |
| M6 | Relay and WebRTC paths: cameras the LAN cannot reach play through Wyze's own WebRTC (KVS) signaling, with the five-failure fallback; a TUTK remote path if the spike proves one; night vision, status light, flip and the logo over the camera's session where a public source shows how | ✅ ([review](reviews/M6.md)) |
| M7 | [Wyze streaming reliability](wyze-streaming.md), then polish and release: full screen wall, settings complete, installers, website, first public beta | M7.R and release gates remain open |
| M8 | [Per-camera settings](camera-settings.md), including detection zones, recording and notification rules, and model-specific controls | ✅ [Review prepared](reviews/M8.md). Maintainer approval and merge pending ([#182](https://github.com/pkkid/cam-ui/issues/182)) |

Why this order: M1 proves the parts ported from Mesh UI (engine, three
surfaces, keychain, themes, palette) still fit a brand-neutral camera model
with no real cameras involved. M2 is the riskiest new piece, a Go sidecar
streaming WebRTC into Electron, proven with demo clips. M3 is the first
milestone that touches the maintainer's cameras, read-only. Writes wait
for M4, events for M5.

## M1: Skeleton

Issue: [#1](https://github.com/pkkid/cam-ui/issues/1) (parent of every M1 story)

Goal: run `pnpm dev:demo` and see the wall of demo cameras in the Cam UI
shell, switch themes, open the command palette and Settings, and get the
same data from `cam-ui --demo run camera.list` and the MCP server.
In: project scaffold, core engine and registry with capabilities
(`needs`, `not_supported`), the brand registry (empty but for `demo`),
demo backend and fixtures, the Electron host (keychain, IPC, preload,
window lockdown, custom titlebar), CLI and MCP surfaces, themes, theme
editor and UI primitives ported from Mesh UI, the topbar shell and
routes, the command palette, the camera, stream status, account and app
read and local-settings commands, the Wall with placeholder pictures,
Settings (Appearance, Wall, Cameras, Command line and agents, Keyboard
shortcuts, About), `pnpm ui:shot`, an unsigned local package and the CI
smoke.
Out: the stream server and real video (M2), the Wyze client, sign-in and
any real camera (M3), the Camera and Events views beyond a "Coming in a
later milestone" placeholder, every camera write (M4), installers,
signing and auto-update (M7).

Done when:
- `pnpm check` (typecheck, test, build) passes locally in under a minute,
  and the CI smoke passes on macOS, Windows and Linux.
- `pnpm dev:demo` shows the wall of the seven demo cameras (the mockup's
  six plus the video-only Shed) matching [01-wall](mockups/01-wall.html) in Gruvbox Hard light and dark, with
  placeholder pictures, every camera state, groups and layouts.
- The palette lists commands, cameras and Places as in
  [06-command-palette](mockups/06-command-palette.html), and runs a query.
- Settings shows Appearance (themes, VS Code themes, theme editor), Wall,
  Cameras, Command line and agents, Keyboard shortcuts and About.
- `cam-ui --demo commands`, `cam-ui --demo run camera.list` and the MCP
  tool list work; every M1 command has tests through `engine.execute`
  including `bad_params`, and `not_supported` on the video-only demo
  camera.
- Started without `--demo`, the app shows a "Wyze sign-in comes in a later
  milestone" screen with a button to restart in demo mode; nothing calls
  Wyze.
- `pnpm dist:dir` produces a runnable unpacked app on each OS.

Parallelism: 5 waves (1, 5, 3, 3, R); critical path M1.1 > M1.3 > M1.8 >
M1.11 > M1.R. Hotspots: `src/core/model.ts`, `src/core/backend.ts` and
`src/core/spec.ts` (owned by M1.1; later stories add only to their area
files), `src/core/commands/index.ts`, `src/core/brands/index.ts`,
`src/cli/index.ts` and `src/renderer/src/app/routes.ts` (registration
files: one-line edits by anyone), `src/shared/types.ts`, `src/core/poll.ts`,
`docs/architecture/data-model.md` (small additive edits by anyone),
`package.json` and `pnpm-lock.yaml` (small edits by anyone),
`test/setup.ts` and `src/core/commands/testkit.ts` (owned by M1.1, fixed
there for every later command test).

### M1.1 Scaffold and core contracts ✅ (#16)
- issue: [#2](https://github.com/pkkid/cam-ui/issues/2)
- after: (none)
- docs: architecture/overview.md, architecture/commands.md, architecture/backends.md, architecture/brands.md, architecture/data-model.md, testing.md
- files: package.json, pnpm-lock.yaml, tsconfig.json, electron.vite.config.ts, vitest.config.ts, .gitignore, src/core/model.ts, src/core/backend.ts, src/core/spec.ts, src/core/registry.ts, src/core/engine.ts, src/core/engine.test.ts, src/core/spec.test.ts, src/core/errors.ts, src/core/poll.ts, src/core/format.ts, src/core/format.test.ts, src/core/streams.ts, src/core/brands/index.ts, src/core/brands/brands.test.ts, src/core/commands/index.ts, src/core/commands/testkit.ts, src/core/demo/index.ts, src/cli/index.ts, src/main/index.ts, src/preload/index.ts, src/renderer/index.html, src/renderer/src/main.tsx, src/renderer/src/App.tsx, test/setup.ts
- scope: The project and the contracts every other story builds on. Scaffold as Mesh UI's `package.json`, `tsconfig.json`, `electron.vite.config.ts` and `vitest.config.ts` (same versions, renamed to Cam UI, app id `io.github.pkkid.camui`), with scripts `dev`, `dev:demo`, `build`, `typecheck`, `test`, `test:watch`, `check`, and minimal `src/main`, `src/preload` and renderer entry files that open an empty window. `model.ts` with every type in data-model.md (`BrandId`, `CameraId`, `Capability`, `Camera`, `StreamStatus`, `CameraEvent`, `StreamSource`). `backend.ts`: the brand-neutral `Backend` and `SetupSpec` from backends.md. `streams.ts`: the `StreamServer` client interface (`status`, `connect`, `restart`, `setQuality`) with no implementation. `spec.ts` with `needs` and the `CommandContext` (backends, streams, a `settings` store interface that M1.7 implements and M1.5 reads access levels from), `registry.ts` (register, list, JSON Schema from zod), `engine.ts` (`execute`: lookup, surface, validation, ref resolution, `needs` check returning `not_supported` before confirm, confirm enforcement, error mapping, never throws), `errors.ts` (codes from commands.md, `brand_error` included). `brands/index.ts` registers backends by `BrandId`; `brands.test.ts` fails when a registered backend declares a capability without the method behind it. Empty registration indexes for commands and the demo backend, a `src/cli/index.ts` stub exporting `runCli(argv)`, `commands/testkit.ts` (run a command on a fresh demo engine), and `test/setup.ts` with a fetch guard that throws on any Wyze host.
- done when: `pnpm check` passes and `pnpm dev` opens an empty window; engine tests cover unknown_command, bad_params, an ambiguous name, not_supported (checked before needs_confirm), needs_confirm (disruptive and destructive), success, and a thrown backend error mapped to brand_error; `spec.test.ts` fails a camera-scoped command without `needs`; a test proves the fetch guard blocks Wyze.

### M1.2 Demo backend and fixtures ✅ (#21)
- issue: [#3](https://github.com/pkkid/cam-ui/issues/3)
- after: M1.1
- docs: architecture/backends.md (demo), architecture/data-model.md, testing.md
- files: src/core/demo/backend.ts, src/core/demo/fixtures.ts, src/core/demo/scenario.ts, src/core/demo/streams.ts, src/core/demo/scenes.ts, src/core/demo/backend.test.ts, src/core/demo/index.ts
- scope: The in-memory demo backend implementing `Backend` for the seven demo cameras in backends.md (six imitating Wyze models with their capabilities, settings and states, plus the video-only "Shed" RTSP camera), a few days of invented events, the account, and a demo `StreamServer` (from `streams.ts`) that reports a believable `StreamStatus` per camera (HD or SD, LAN, fps, kbps, the offline, off and connecting states). `scenes.ts` exports one illustrated placeholder scene per camera as SVG, ported from the mockups' scenes (`docs/mockups/assets/mockup.js`), with a day and night variant. `scenario.ts` holds switchable states for tests and screenshots (all live, one reconnecting, empty account, slow responses).
- done when: fixtures are typed against `model.ts`; tests check every camera's capabilities match the methods it uses and that counts and states agree between cameras and stream status; no real names, MACs or IPs.

### M1.3 Electron host: keychain, IPC, preload and window ✅ (#19)
- issue: [#4](https://github.com/pkkid/cam-ui/issues/4)
- after: M1.1
- docs: architecture/security.md, architecture/overview.md (processes and hosts, config files), ux/overview.md (window layout)
- files: src/main/index.ts, src/main/secret-store.ts, src/main/secret-store.test.ts, src/main/ipc.ts, src/main/ipc.test.ts, src/main/paths.ts, src/main/window-state.ts, src/main/window-state.test.ts, src/main/demo-switch.ts, src/main/demo-switch.test.ts, src/main/cli-host.ts, src/preload/index.ts, src/shared/types.ts, src/renderer/src/global.d.ts
- scope: Port Mesh UI's host. `SecretStore` over `safeStorage` (real keychain only, never plaintext, atomic 0600 writes, one section per brand). One IPC channel for `execute`, plus `commands` and host events (`session.changed`, `demo.changed`). Preload exposes `window.cam.execute/commands/on`. Backend selection: `CAM_UI_DEMO=1` or `--demo` uses demo, otherwise the brand registry (empty in M1). Config paths per OS and `CAM_UI_USER_DATA_DIR`. Window state, minimum size 800 x 520, the custom titlebar insets, and Mesh UI's `web-contents-created` lockdown with only the microphone permission path stubbed (denied in M1). `--cli` argv hands off to `runCli`.
- done when: host tests cover keychain, `basic_text` and unavailable stores, plaintext and undecryptable files, and per-brand sections; a test proves no IPC payload can carry a `StreamSource` or token field; `pnpm dev:demo` opens the window.

### M1.4 CLI surface ✅ (#17)
- issue: [#5](https://github.com/pkkid/cam-ui/issues/5)
- after: M1.1
- docs: architecture/cli-and-mcp.md
- files: src/cli/index.ts, src/cli/args.ts, src/cli/run.ts, src/cli/format.ts, src/cli/script.ts, src/cli/format.test.ts, test/cli/cli.test.ts, scripts/cam-ui-dev.mjs
- scope: Port Mesh UI's CLI: `cam-ui commands`, `run <id> --params '{...}' | @file | -`, `run script.jsonl` (stop on failure, `--keep-going`, per-line confirm), `status`, `help`, `--version`, `--demo`; JSON and table output, `--quiet`, `--no-color`, `--confirm`; exit codes as Mesh UI plus `7` (`not_supported`) and `8` (`stream_error`, `camera_offline`). `login` and `logout` print that Wyze sign-in comes in a later milestone. `--out` for image results is parsed but no image command exists yet. A dev launcher runs the CLI through the local Electron binary headless.
- done when: CLI tests spawn the built CLI with `--demo` and a temp user data dir and cover each format, exit code and the script rules; `pnpm -s cam-ui --demo run camera.list` prints a table once M1.7 lands (until then, `app.settings.get`).

### M1.5 MCP surface ✅ (#18)
- issue: [#6](https://github.com/pkkid/cam-ui/issues/6)
- after: M1.1
- docs: architecture/cli-and-mcp.md (MCP server), architecture/security.md (access levels)
- files: src/cli/mcp.ts, src/core/access.ts, src/core/access.test.ts, src/core/audit.ts, src/core/audit.test.ts, test/mcp/mcp.test.ts
- scope: Port Mesh UI's `mcp.ts`, `access.ts` and `audit.ts`: `cam-ui mcp` over stdio, one tool per command (dots to underscores, schema from params, `confirm` required for disruptive and destructive), annotations from effect, sign-in commands and `app.cli.install` not exposed, access levels (Off, Read only, Changes, Full access) and the **Allow camera images** switch gating `sensitive: "image"` commands, and the audit log (`audit.jsonl`, never results or images). Registers itself in `src/cli/index.ts`.
- done when: in-process tests list tools, check names, schemas and annotations, call a query and a needs_confirm command with and without `confirm`, prove Read only hides writes and an image command is `access_denied` while images are off.

### M1.6 Themes, theme editor and UI primitives ✅ (#20)
- issue: [#7](https://github.com/pkkid/cam-ui/issues/7)
- after: M1.1
- docs: design/design-system.md, ux/overview.md
- files: src/renderer/src/index.css, src/renderer/src/lib/themePalettes.ts, src/renderer/src/lib/themes.ts, src/renderer/src/lib/themeLibrary.ts, src/renderer/src/lib/themeColor.ts, src/renderer/src/lib/vscodeTheme.ts, src/renderer/src/lib/vscodeTheme.test.ts, src/renderer/src/lib/utils.ts, src/shared/vscode-theme.ts, src/renderer/src/features/themeEditor/ThemeColorField.tsx, src/renderer/src/features/themeEditor/ThemeEditorHost.tsx, src/renderer/src/features/themeEditor/ThemeEditorPanel.tsx, src/renderer/src/features/themeEditor/themeEditor.test.ts, src/renderer/src/features/themeEditor/themeEditorRoles.ts, src/renderer/src/features/themeEditor/themeEditorStore.ts, src/renderer/src/features/themeEditor/themeInspector.ts, src/renderer/src/components/ui/button.tsx, src/renderer/src/components/ui/badge.tsx, src/renderer/src/components/ui/card.tsx, src/renderer/src/components/ui/checkbox.tsx, src/renderer/src/components/ui/confirm.tsx, src/renderer/src/components/ui/dialog.tsx, src/renderer/src/components/ui/input.tsx, src/renderer/src/components/ui/kbd.tsx, src/renderer/src/components/ui/menu.tsx, src/renderer/src/components/ui/popover.tsx, src/renderer/src/components/ui/segmented.tsx, src/renderer/src/components/ui/select.tsx, src/renderer/src/components/ui/spinner.tsx, src/renderer/src/components/ui/status.tsx, src/renderer/src/components/ui/switch.tsx, src/renderer/src/components/ui/time-ago.tsx, src/renderer/src/components/ui/title-tooltips.tsx, src/renderer/src/components/ui/toast.tsx, src/renderer/src/components/ui/video-chip.tsx
- scope: Port Mesh UI's theming exactly (tokens in `index.css`, the palettes with Gruvbox Hard as default, light, dark and system, VS Code themes, the theme library and the theme editor) and the primitives Cam UI uses, unchanged except for imports. Add the camera state tokens and the one new primitive, `video-chip` (the translucent chip used over video), from design-system.md. A dev-only gallery route shows every primitive.
- done when: themes switch live and persist; the theme editor opens and edits a theme; `vscodeTheme` and theme editor tests pass as in Mesh UI; gallery screenshots in Gruvbox Hard light and dark are in the PR.

### M1.7 Camera, stream, account and app commands ✅ (#23)
- issue: [#8](https://github.com/pkkid/cam-ui/issues/8)
- after: M1.2
- docs: architecture/commands.md (account, camera, stream, app), architecture/data-model.md
- files: src/core/commands/camera.ts, src/core/commands/camera.test.ts, src/core/commands/stream.ts, src/core/commands/stream.test.ts, src/core/commands/account.ts, src/core/commands/account.test.ts, src/core/commands/app.ts, src/core/commands/app.test.ts, src/core/commands/demo.ts, src/core/commands/auth.ts, src/core/commands/auth.test.ts, src/core/settings.ts, src/core/settings.test.ts
- scope: The M1 commands, all working on the demo backend: `camera.list` (with `group`), `camera.get`, `stream.status`, `account.get`, `auth.status` (demo shows a demo account; with no brand signed in it says so), `app.settings.get`, `app.cameras.set` (hidden, group, order, local name), `app.groups.set`, `app.access.set` (window only), `app.audit.list`, and `demo.scenario.set` (demo only). `settings.ts` is the engine's `settings.json` (groups, wall order, hidden cameras, local names, access levels), atomic writes, never a secret. Each camera-scoped command declares `needs`.
- done when: every command has tests through `engine.execute` covering success and `bad_params`; `app.cameras.set` on an unknown camera is `bad_params`; a camera-scoped command with a capability the Shed camera lacks answers `not_supported` (use `stream.quality.set`'s `needs: quality` via a test-only spec if no M1 command needs one); `cam-ui --demo run camera.list` prints the seven cameras.

### M1.8 Shell: topbar, routes and navigation ✅ (#24)
- issue: [#9](https://github.com/pkkid/cam-ui/issues/9)
- after: M1.3, M1.6
- docs: ux/overview.md, design/design-system.md (shell), ux/pages/sign-in.md
- files: src/renderer/src/App.tsx, src/renderer/src/app/router.tsx, src/renderer/src/app/routes.ts, src/renderer/src/app/useCommand.ts, src/renderer/src/app/useCommand.test.ts, src/renderer/src/app/poll.test.ts, src/renderer/src/lib/shortcuts.ts, src/renderer/src/lib/shortcuts.test.ts, src/renderer/src/lib/titlebarInset.ts, src/renderer/src/lib/titlebarInset.test.ts, src/shared/shortcuts.ts, src/renderer/src/features/shell/TopBar.tsx, src/renderer/src/features/shell/Crumbs.tsx, src/renderer/src/features/shell/WindowControls.tsx, src/renderer/src/features/shell/ComingSoon.tsx, src/renderer/src/features/shell/PageLoading.tsx, src/renderer/src/features/shell/NoBrandYet.tsx, scripts/ui-shot.mjs, test/ui-shots/shots.ts
- scope: The window everyone builds in. Hash routes for Wall, Camera, Events and Settings (Camera and Events render `ComingSoon`), Back and Forward, the topbar from ux/overview.md (icon and wordmark, crumbs, subtitle slot, view tools slot, search, Events bell, Refresh, theme flip, Settings, window controls on Windows and Linux, macOS inset), the shortcuts table (`F1`, `F5`, `Ctrl+,`, `Ctrl+E`, `Ctrl+0..9`, `Esc`, `Alt+arrows`), `useCommand` with loading, error and polling from `poll.ts`, and the toast host. `NoBrandYet` is the screen shown when not in demo and no brand is signed in, with a "Restart in demo mode" button. Port `pnpm ui:shot` (headless, demo data, throwaway user data dir, Gruvbox Hard dark by default, crop option).
- done when: every route renders without console errors; shortcuts have tests; `pnpm ui:shot` produces topbar shots in light and dark, shown in the PR; the window never opens on the maintainer's display during tests.

### M1.9 Command palette ✅ (#26)
- issue: [#10](https://github.com/pkkid/cam-ui/issues/10)
- after: M1.7, M1.8
- docs: ux/pages/command-palette.md, ux/overview.md (command palette, confirmations)
- files: src/renderer/src/features/palette/CommandPalette.tsx, src/renderer/src/features/palette/PalettePreview.tsx, src/renderer/src/features/palette/PaletteResults.tsx, src/renderer/src/features/palette/ParamsForm.tsx, src/renderer/src/features/palette/placeRules.ts, src/renderer/src/features/palette/places.test.ts, src/renderer/src/features/palette/search.ts, src/renderer/src/features/palette/search.test.ts, src/renderer/src/lib/places.ts, src/renderer/src/virtual-places.d.ts, src/shared/places.ts, scripts/places.ts
- scope: Port Mesh UI's palette: `F1`, the topbar search and `>`; Search in (All, Commands, Cameras, Places); commands with icon, label, id and effect tag; cameras with status dot and model, Enter opens Camera (the placeholder in M1) and the preview shows the camera's placeholder scene; Places from Settings via `virtual:places`; the params step (camera picker first); the preview panel with the CLI line and Copy and the MCP tool name; nested confirm for disruptive and destructive commands.
- done when: search and Places tests pass as in Mesh UI; running `camera.list` from the palette works; `ui:shot` of the palette matches [06-command-palette](mockups/06-command-palette.html) in light and dark, in the PR.

### M1.10 Settings ✅ (#27)
- issue: [#11](https://github.com/pkkid/cam-ui/issues/11)
- after: M1.7, M1.8
- docs: ux/pages/settings.md, architecture/cli-and-mcp.md (setup snippets)
- files: src/renderer/src/features/settings/SettingsView.tsx, src/renderer/src/features/settings/AppearanceSection.tsx, src/renderer/src/features/settings/WallSection.tsx, src/renderer/src/features/settings/CamerasSection.tsx, src/renderer/src/features/settings/GroupsDialog.tsx, src/renderer/src/features/settings/AgentsSection.tsx, src/renderer/src/features/settings/ShortcutsSection.tsx, src/renderer/src/features/settings/AboutSection.tsx, src/renderer/src/features/settings/settings.test.ts, THIRD_PARTY_NOTICES.md
- scope: Settings from [04-settings](mockups/04-settings.html) in the 1000px column, sections as in settings.md: Appearance (the ported theme cards, Add theme, theme editor), Wall (view settings kept in the renderer, Snapshot folder shown disabled until M4), Cameras (rows in wall order with drag to reorder, group, Show on wall, local Rename; Stream path and Re-import shown disabled until M2 and M3), Command line and agents (access levels, Allow camera images, MCP snippets, audit list; Install CLI disabled until M6), Keyboard shortcuts, About (version, the go2rtc notice). The account section shows the demo account, or "No camera account yet" with the brand table's brands. Plain-text section and row titles so Places index them.
- done when: every write goes through `app.*` commands; reorder and groups persist across restart; `ui:shot` of each section in light and dark, in the PR.

### M1.11 Wall with demo cameras ✅ (#25)
- issue: [#12](https://github.com/pkkid/cam-ui/issues/12)
- after: M1.7, M1.8
- docs: ux/pages/wall.md, ux/overview.md (camera states), design/design-system.md (camera state, video tiles)
- files: src/renderer/src/features/wall/WallView.tsx, src/renderer/src/features/wall/WallGrid.tsx, src/renderer/src/features/wall/layout.ts, src/renderer/src/features/wall/layout.test.ts, src/renderer/src/features/wall/CameraTile.tsx, src/renderer/src/features/wall/TileState.tsx, src/renderer/src/features/wall/TileMenu.tsx, src/renderer/src/features/wall/WallTools.tsx, src/renderer/src/features/wall/cameraState.ts, src/renderer/src/features/wall/cameraState.test.ts, src/renderer/src/features/wall/PlaceholderVideo.tsx
- scope: The wall from [01-wall](mockups/01-wall.html) and wall.md with placeholder pictures in place of video: Auto and fixed layouts (layout math in `layout.ts`), Group and Layout dropdowns in the topbar (view state, per group), the topbar subtitle from live data, tiles with name chip, motion label, hover tools (Mute, Snapshot and Spotlight shown only when the camera has the capability, disabled until M2 and M4; Open goes to the Camera placeholder), stream badge from `stream.status`, the tile menu, drag to swap (`app.cameras.set`), and every camera state from `cameraState.ts`. `PlaceholderVideo` draws the camera's scene from `scenes.ts` with a slow pan so tiles read as live; M2 replaces it with a `<video>`.
- done when: layout and state mapping tests pass; the Shed camera shows no Snapshot or Spotlight tools; `ui:shot` of the wall (all live, one of each state, a group, 1 + 5 layout) in light and dark, in the PR.

### M1.12 Package build and CI smoke ✅ (#22)
- issue: [#13](https://github.com/pkkid/cam-ui/issues/13)
- after: M1.3, M1.4
- docs: platform/build-and-release.md, testing.md
- files: electron-builder.yml, .github/workflows/ci.yml, scripts/dist-smoke.mjs, package.json
- scope: Port Mesh UI's electron-builder config (app id `io.github.pkkid.camui`, an empty `resources/bin/` ready for `streamd` in M2), `pnpm dist:dir` for the current OS (unsigned), `pnpm test:keychainless` (Linux), and `ci.yml`: one smoke job per OS on pull requests to `main` and manual runs (install, typecheck, test, build), concurrency cancelling. No other CI jobs.
- done when: `pnpm dist:dir` builds and launches with `--demo` headless locally and `dist-smoke` passes; the smoke workflow is green on all three OS on the story's PR.

### M1.R Review ☐
- issue: [#14](https://github.com/pkkid/cam-ui/issues/14)
- owner: maintainer
- after: M1.1, M1.2, M1.3, M1.4, M1.5, M1.6, M1.7, M1.8, M1.9, M1.10, M1.11, M1.12

## M2: Stream server

Issue: [#29](https://github.com/pkkid/cam-ui/issues/29) (parent of every M2 story)

Goal: `pnpm dev:demo` shows real moving video in every wall tile, streamed
by `cam-ui-streamd` over WebRTC from looping demo clips, through the same
path real cameras will use in M3; `stream.*` commands work from the app,
the CLI and MCP; packaged builds carry the stream server for every target.
In: the `streamd` Go module on go2rtc v1.10.0 (process contract, stdin
protocol, HTTP API, source allowlist, demo clip source, WebRTC serving),
the demo clips (open question 12), the TypeScript stream server client
and its host wiring, `stream.connect`, `stream.restart`,
`stream.quality.set`, `stream.path.set`, the wall's WebRTC player, the
main-plus-streamd smoke test, cross-compiled binaries in packages and CI.
Out: the `wyze://` source and anything touching real cameras (M3),
snapshots (M4), Talk (later), the Camera view (M4).

Preflight: the maintainer installs Go 1.26 or later on the worker machine
(`sudo dnf install golang`, then `go version`); `streamd` cannot build
without it.

Done when:
- `pnpm check` passes, and now also runs `go test ./...` in `streamd/`.
- `pnpm dev:demo` shows moving demo video in every live tile, SD on small
  tiles and HD on large ones, with the stream badge, mute and Reconnect
  working; tiles out of view stop streaming and keep their last frame.
- `cam-ui --demo run stream.status` reports what the stream server is
  really doing (codec, resolution, fps, kbps, viewers).
- `streamd` binds `127.0.0.1` only, refuses requests without its token,
  takes sources only on stdin, refuses sources off its allowlist, never
  logs a source URL, and exits when its parent dies (Go tests prove each).
- The smoke test starts the app with the real `streamd` headless and sees
  video frames arrive in a tile.
- `pnpm dist:dir` includes `cam-ui-streamd` for the host, and the CI smoke
  builds `streamd` on all three OS.

Parallelism: 3 waves (3, 4, 2, R); critical path M2.1 > M2.4 > M2.8 >
M2.R. Wave 2 is 4 wide because the stream server has few seams before it
plays video. Hotspots: `streamd/main.go` and `streamd/api.go` (owned by
M2.1; M2.4 adds to them), `src/core/streams.ts` (the interface, owned by
M2.3), `src/main/index.ts` (M2.5), `src/core/commands/stream.ts` (M2.6),
`package.json`, `pnpm-lock.yaml`, `docs/architecture/stream-server.md`,
`docs/testing.md` and `.gitignore` (small edits by anyone),
`THIRD_PARTY_NOTICES.md` (M2.1).

### M2.1 streamd skeleton and process contract ✅ (#41)
- issue: [#30](https://github.com/pkkid/cam-ui/issues/30)
- after: M1.R
- docs: architecture/stream-server.md (process contract, HTTP API, sources), architecture/security.md (process boundaries), platform/build-and-release.md (building the stream server)
- files: streamd/go.mod, streamd/go.sum, streamd/main.go, streamd/stdin.go, streamd/api.go, streamd/auth.go, streamd/parent.go, streamd/sources.go, streamd/logging.go, streamd/main_test.go, streamd/api_test.go, streamd/sources_test.go, streamd/PATCHES.md, scripts/streamd.mjs, package.json, THIRD_PARTY_NOTICES.md, .gitignore
- scope: The Go module `streamd/` importing go2rtc v1.10.0 as a library, Go pinned in `go.mod`. `cam-ui-streamd --listen 127.0.0.1:0 --parent-pid <pid>`: binds loopback only (refuses any other host), prints `{"ready":true,"port":N}`, reads the stdin protocol (`hello` with the token, `cameras` with id, source URL, path and quality, `quit`), checks the bearer token on every request in constant time, exits when stdin closes or the parent pid disappears, logs one JSON line per event to stderr with camera ids but never source URLs. The source allowlist (scheme check, refuses `exec`, `ffmpeg`, `echo`, `expr`, `ngrok`, `pinggy`, `webtorrent` and anything not listed; `demo` only for now). `GET /status` from the camera list (no video yet). `pnpm streamd` builds for the host into `resources/bin/`; `pnpm check` runs `go test ./...`.
- done when: Go tests prove loopback-only binding, 401 without the token, a refused source scheme, no source URL in logs, and exit on parent death; `pnpm streamd` produces a binary that answers `/status`.

### M2.2 Demo clips ✅ (#44)
- issue: [#31](https://github.com/pkkid/cam-ui/issues/31)
- after: M1.R
- docs: open-questions.md (12), architecture/backends.md (demo), architecture/stream-server.md (demo mode), testing.md
- files: scripts/demo-clips.mjs, test/fixtures/demo/README.md, test/fixtures/demo/front-door.h264, test/fixtures/demo/driveway.h264, test/fixtures/demo/backyard.h264, test/fixtures/demo/backyard-night.h264, test/fixtures/demo/nursery.h264, test/fixtures/demo/garage.h264, test/fixtures/demo/living-room.h264, test/fixtures/demo/shed.h264, docs/open-questions.md
- scope: Answer open question 12 and make the clips: render each demo camera's scene from `src/core/demo/scenes.ts` into a short seamless loop (about 10 s) with gentle motion (a slow pan, a car or a moving branch where the scene has one), then encode to H.264 Annex B (baseline or main profile, 1280x720 HD at about 1 Mbps and a 640x360 SD variant, keyframe every second) so `streamd` can loop them without transcoding or ffmpeg at runtime. The script is dev-only (it may use ffmpeg or a headless Electron render); the clips are committed, invented, with no real footage, and the total stays under about 15 MB. Name the format and frame rate in the README so M2.4 can pace frames.
- done when: every demo camera has an HD and SD clip that loops without a visible jump; the script regenerates them byte-for-byte or documents why not; open question 12 is answered in the doc.

### M2.3 Stream server client ✅ (#42)
- issue: [#32](https://github.com/pkkid/cam-ui/issues/32)
- after: M1.R
- docs: architecture/stream-server.md (process contract, HTTP API), architecture/overview.md (processes and hosts), architecture/security.md
- files: src/core/streams.ts, src/core/streams/client.ts, src/core/streams/process.ts, src/core/streams/protocol.ts, src/core/streams/client.test.ts, src/core/streams/process.test.ts, test/fake-streamd/server.ts
- scope: The TypeScript side of the contract, written against the doc so it can run beside M2.1. `process.ts` spawns the binary with no secret in argv or env, reads the ready line, writes `hello` and `cameras` on stdin, restarts with backoff when it dies (at most 3 times a minute, then `stream_error`), stops it on close. `client.ts` implements `StreamServer` over the HTTP API with the token, maps failures to `stream_error` with `detail.path`, and resends the camera list when cameras change. `test/fake-streamd/server.ts` is a small Node stand-in that speaks the same contract for tests. Extend the `StreamServer` interface only additively.
- done when: tests against the fake cover start, ready, token on every call, restart after a crash, give up after repeated crashes, and that no token or source URL appears in errors or logs.

### M2.4 Demo source and WebRTC in streamd ✅ (#48)
- issue: [#33](https://github.com/pkkid/cam-ui/issues/33)
- after: M2.1, M2.2
- docs: architecture/stream-server.md (HTTP API, demo mode), architecture/security.md (media on loopback)
- files: streamd/demo.go, streamd/demo_test.go, streamd/webrtc.go, streamd/webrtc_test.go, streamd/status.go, streamd/status_test.go, streamd/api.go, streamd/main.go
- scope: A `demo:<clip>` source that reads an M2.2 clip and paces its frames at the clip's frame rate in a loop, as a go2rtc producer, HD or SD by the camera's quality. `POST /cameras/{id}/webrtc` (SDP offer in, answer out) with go2rtc's `pkg/webrtc`, host candidates restricted to loopback, several viewers per camera. `POST /cameras/{id}/restart` and `/quality`. `GET /status` now reports real state, codec, resolution, fps, kbps and viewers per camera, and `lastError`. No transcoding.
- done when: a Go test negotiates WebRTC with a Pion client against a demo camera and receives H.264 frames; quality switches change the reported resolution; only loopback candidates appear in the answer.

### M2.5 Host wiring for streamd ✅ (#46)
- issue: [#34](https://github.com/pkkid/cam-ui/issues/34)
- after: M2.1, M2.3
- docs: architecture/overview.md (processes and hosts), platform/build-and-release.md, testing.md
- files: src/main/index.ts, src/main/streamd.ts, src/main/streamd.test.ts, src/main/cli-host.ts, src/core/demo/index.ts, src/core/demo/streams.ts, scripts/cam-ui-dev.mjs
- scope: Main resolves the binary (`resources/bin` in dev, `<resources>/bin` when packaged), starts it on first need through M2.3's client and stops it on quit; the CLI and MCP start it only for commands that need it and stop it on exit. In demo mode the engine sends each demo camera as a `demo:` source, so demo video flows through the real stream server; when the binary is missing (a dev checkout without Go), demo falls back to M1's simulated status with a log line, never an error dialog. `pnpm dev` builds `streamd` if it is missing.
- done when: host tests cover binary resolution, start on first need, stop on quit, the missing-binary fallback, and that streamd is a child that dies with the app; `cam-ui --demo run stream.status` shows real fps from the stream server.

### M2.6 Stream commands ✅ (#45)
- issue: [#35](https://github.com/pkkid/cam-ui/issues/35)
- after: M2.3
- docs: architecture/commands.md (stream), ux/pages/settings.md (Cameras), ux/pages/wall.md
- files: src/core/commands/stream.ts, src/core/commands/stream.test.ts, src/core/demo/backend.ts, src/renderer/src/features/settings/CamerasSection.tsx, docs/architecture/commands.md
- scope: `stream.connect` (ui only, SDP through the engine to the stream server), `stream.restart`, `stream.quality.set` (needs `quality`, kept in settings per camera), `stream.path.set` (needs `stream_path`, `auto` or a path the brand offers, kept in settings), and `stream.status` reading the client. Each declares `needs`, has `bad_params` and `not_supported` tests (Shed has no `quality`), and works on the demo backend. Enable Stream path and Reconnect in Settings, Cameras.
- done when: every stream command has tests through `engine.execute` on demo; `cam-ui --demo run stream.quality.set --params '{"camera":"Driveway","quality":"sd"}'` changes what `stream.status` reports; Settings' Stream path menu works (screenshot in the PR).

### M2.7 Packaging and CI for streamd ✅ (#43)
- issue: [#36](https://github.com/pkkid/cam-ui/issues/36)
- after: M2.1
- docs: platform/build-and-release.md, testing.md (packaging and CI)
- files: scripts/streamd.mjs, electron-builder.yml, scripts/dist-smoke.mjs, .github/workflows/ci.yml, package.json
- scope: `pnpm streamd:all` cross-compiles every target with `CGO_ENABLED=0` (macOS universal via lipo of arm64 and amd64, Windows x64 and arm64, Linux x64 and arm64) into `resources/bin/<os>-<arch>/`; electron-builder picks the right one per target into `extraResources`. `dist-smoke` checks the binary is in the package and answers its ready line. CI installs the pinned Go, builds `streamd` and runs `go test` on all three OS.
- done when: `pnpm streamd:all` builds every target locally; `pnpm dist:dir` then `pnpm dist:smoke` pass with the binary inside; the CI smoke is green on all three OS on the story PR.

### M2.8 Wall video ✅ (#50)
- issue: [#37](https://github.com/pkkid/cam-ui/issues/37)
- after: M2.4, M2.5, M2.6
- docs: ux/pages/wall.md (tile, performance), design/design-system.md (video tiles), ux/overview.md (camera states)
- files: src/renderer/src/features/wall/CameraVideo.tsx, src/renderer/src/features/wall/useWebRtc.ts, src/renderer/src/features/wall/useWebRtc.test.ts, src/renderer/src/features/wall/CameraTile.tsx, src/renderer/src/features/wall/WallView.tsx, src/renderer/src/features/wall/WallGrid.tsx, src/renderer/src/features/wall/TileMenu.tsx, src/renderer/src/features/wall/useWallPrefs.ts, src/renderer/src/features/wall/PlaceholderVideo.tsx, test/ui-shots/shots.ts
- scope: A `<video>` per live tile over an `RTCPeerConnection` whose SDP goes through `stream.connect` (the renderer never sees the port or token). SD for tiles under about 480px wide and HD above, unless the camera's quality is set. Tiles scrolled out of view, or in a window hidden for 30s, close their connection and keep the last frame. Mute and unmute (one tile unmuted at a time), Reconnect (`stream.restart`), the stream badge from `stream.status`, and the connecting and reconnecting states driven by the real connection. The placeholder stays only for cameras with no stream. Also wire the Wall options saved in Settings (default layout, show names, stream badge) into the wall, left over from M1.
- done when: in `pnpm dev:demo` every live tile plays moving video; unit tests cover the size-to-quality rule and the visibility stop; `ui:shot` of the wall with video in light and dark, in the PR.

### M2.9 App and streamd smoke test ✅ (#49)
- issue: [#38](https://github.com/pkkid/cam-ui/issues/38)
- after: M2.4, M2.5
- docs: testing.md (layers: main and streamd together)
- files: test/e2e/streamd-smoke.test.ts, scripts/e2e-smoke.mjs, package.json, docs/testing.md
- scope: The testing layer "main and streamd together": build the app and `streamd`, start the app headless in demo mode with a throwaway user data dir, open the wall offscreen, and check through the DevTools endpoint that at least one tile's `<video>` reports decoded frames, then quit and check `streamd` exited. Runs locally as `pnpm test:e2e` (not in `pnpm check`, to keep it under a minute).
- done when: `pnpm test:e2e` passes locally on Linux headless and fails when `streamd` is missing or sends no frames.

### M2.R Review ✅ ([report](reviews/M2.md))
- issue: [#39](https://github.com/pkkid/cam-ui/issues/39)
- owner: maintainer
- after: M2.1, M2.2, M2.3, M2.4, M2.5, M2.6, M2.7, M2.8, M2.9

## M3: Wyze sign-in and live cameras

Issue: [#54](https://github.com/pkkid/cam-ui/issues/54) (parent of every M3 story)

Goal: sign in to Wyze in the window (email, password, Key ID and API Key,
a second factor when Wyze asks), see every camera listed with what Cam UI
can do with it, and watch the LAN cameras live on the wall through
`cam-ui-streamd`, the same path demo video took in M2. Read only: nothing
in M3 changes a camera.
In: the Wyze client (requests, rate limiter, token refresh, error
mapping) and its fake, `auth.login.start`, `auth.login.verify`,
`auth.logout` and the CLI `login` and `logout`, the Wyze backend's
sign-in, camera list, models table and `wyze://` sources, `camera.import`,
the `wyze` source in `streamd` (go2rtc's LAN TUTK), the live engine and
stream server in live mode, sign-in in Settings' Camera accounts section
(no front-page sign-in, so more providers can sit beside Wyze), the
no-account wall, `pnpm dev:fake`, a read-only capture of real response shapes, and
the M2 carry-overs.
Out: camera writes and controls (M4), events (M5), the WebRTC (KVS) and
TUTK relay paths (cameras that need them show as not supported yet), ARP
discovery, snapshots (M4).

Preflight: none to start. Mid-run, once M3.5 merges, the maintainer runs
`pnpm wyze:capture` once on their own machine (it asks for the sign-in on
the terminal, reads only, and writes redacted shapes) and pushes the result
as the script says; M3.11 waits on it.

Done when:
- `pnpm check` passes; every new command has tests through
  `engine.execute`, and the Wyze client and backend are tested against
  `test/fake-wyze/` (sign-in, second factor, refresh once and replay,
  single-flight refresh, rate limits, no automatic sign-in retry, error
  mapping).
- No test or run calls a Wyze host except the capture script and manual
  checks; the password is never stored, and no token, API key or camera key
  appears in a result, log, error, audit line or IPC message (tests).
- `pnpm dev:fake` signs in to the fake from Settings, Camera accounts
  (including a code), lists the cameras found, and the wall plays every
  supported camera (fake sources map to the demo clips).
- The e2e test signs in to the fake headless and sees decoded frames in a
  wall tile.
- The maintainer signs in to their real account and the wall plays their
  LAN TUTK cameras (manual check), with unsupported ones listed, not
  hidden.
- `docs/wyze-api/endpoints.md` rows used in M3 carry a "checked" date from
  the capture, and open questions 8, 9 and 11 are answered as far as the
  capture shows.

Parallelism: 4 waves (5, 4, 2, 1, R); critical path M3.1 > M3.7 > M3.10 >
M3.12 > M3.R. Hotspots: `src/core/brands/wyze/backend.ts` (skeleton by
M3.1; M3.6 and M3.7 fill their methods with small edits),
`test/fake-wyze/server.ts` (complete by M3.1; later stories only add small
cases), `src/core/brands/index.ts` (M3.6 registers `wyze`),
`src/main/streamd.ts` (M3.4, then M3.10), `src/core/demo/backend.ts` (M3.2),
`src/core/model.ts`, `package.json`, `pnpm-lock.yaml`,
`docs/architecture/commands.md`, `docs/testing.md` and `.gitignore` (small
edits by anyone).

### M3.1 Wyze client core and fake Wyze ✅ (#70)
- issue: [#55](https://github.com/pkkid/cam-ui/issues/55)
- after: M2.R
- docs: architecture/wyze-client.md, wyze-api/endpoints.md, architecture/backends.md (fakes), testing.md (guards), architecture/security.md
- files: src/core/brands/wyze/client.ts, src/core/brands/wyze/client.test.ts, src/core/brands/wyze/limiter.ts, src/core/brands/wyze/limiter.test.ts, src/core/brands/wyze/errors.ts, src/core/brands/wyze/backend.ts, test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, test/fake-wyze/README.md
- scope: The one Wyze HTTP client: hosts from endpoints.md, app-like headers (configurable), JSON requests with the access token, Wyze's response envelope unwrapped, refresh once on code 2001 and replay (single-flight), the limiter (about 30 a minute in total; on 429 or Wyze's rate-limit code honour the reset and answer `rate_limited` with `retryAfterSec`), retries for `query` calls only, every failure mapped to `brand_error`, `rate_limited`, `not_signed_in` or `network_error` with a plain message and no secret. `fetch` is injected (`BrandDeps`). `test/fake-wyze/` is a stateful Node fake for every endpoint M3 uses (login with and without a second factor, refresh, expired tokens, rate limits, `get_object_list`, `get_device_Info`, `get_iotc_info`) with invented cameras covering each supported model and one unsupported. `backend.ts` is the `wyze` backend skeleton: `setup` (account, four fields, second factor), capabilities, and stubs that M3.6 and M3.7 fill; not registered yet.
- done when: client tests against the fake cover refresh and replay, single-flight refresh, rate-limit reset, query-only retry, each error mapping, and a scan of every error and log line for tokens, keys and passwords; `test/setup.ts`'s Wyze-host guard still passes.

### M3.2 Sign-in commands and CLI login ✅ (#68)
- issue: [#56](https://github.com/pkkid/cam-ui/issues/56)
- after: M2.R
- docs: architecture/commands.md (auth), architecture/cli-and-mcp.md, architecture/security.md (audit), ux/pages/sign-in.md
- files: src/core/commands/auth.ts, src/core/commands/auth.test.ts, src/core/demo/backend.ts, src/core/demo/scenario.ts, src/cli/run.ts, src/cli/args.ts, src/cli/index.ts, src/cli/format.ts, docs/architecture/cli-and-mcp.md
- scope: `auth.login.start` (brand plus the brand's `SetupSpec` fields, validated from it; may answer `needs_verification` with what was offered), `auth.login.verify` (`brand`, `code`) and `auth.logout` (`brand`; forgets tokens and camera keys), surfaces ui and cli, never MCP. Fields marked `secret` never reach the audit log or an error. The demo backend signs in from the `signed_out` scenario (any password, code `123456` when the email asks for one), so the Settings sign-in dialog and the CLI can be built and tested without Wyze. The CLI's `login` prompts on the TTY (password and API Key hidden, never accepted as flags or params files) and `logout` asks first; both stop answering "comes in a later milestone".
- done when: tests through `engine.execute` on demo cover each command, `needs_verification`, `bad_params`, wrong code, `not_supported` for a brand without a second factor, and that no secret field reaches the audit log; `cam-ui --demo login` and `logout` work in a scripted TTY test.

### M3.3 Wyze source in streamd ✅ (#72)
- issue: [#57](https://github.com/pkkid/cam-ui/issues/57)
- after: M2.R
- docs: architecture/stream-server.md (sources, Wyze paths, stale IPs), architecture/security.md, m0-proof-of-concept.md
- files: streamd/wyze.go, streamd/wyze_test.go, streamd/sources.go, streamd/sources_test.go, streamd/status.go, streamd/PATCHES.md, streamd/go.mod, streamd/go.sum, docs/architecture/stream-server.md
- scope: Add `wyze` to the allowlist and play `wyze://` sources (the URL shape go2rtc v1.10.0's `pkg/wyze` takes, built by the backend) through go2rtc's LAN TUTK producer, HD and SD by the camera's quality, into the same receiver and WebRTC path the demo source uses. Map failures to `lastError` codes the engine can act on (`timeout`, `auth`, `unsupported`), never logging the URL, IP, `p2pId` or `enr`. No relay and no KVS.
- done when: Go tests prove a `wyze://` camera is accepted, a malformed one is refused, no part of the URL reaches stderr on success or any failure, and connect failures map to the right `lastError` codes (against a local stub that refuses or times out); a MANUAL line covers a real LAN camera.

### M3.4 M2 carry-overs ✅ (#69)
- issue: [#58](https://github.com/pkkid/cam-ui/issues/58)
- after: M2.R
- docs: architecture/stream-server.md (Wyze paths per camera, demo mode), reviews/M2.md
- files: src/main/streamd.ts, src/main/streamd.test.ts, src/core/streams/process.test.ts, src/core/demo/fixtures.ts, src/core/demo/streams.ts, src/core/demo/backend.test.ts
- scope: The host keeps each camera's unsaved quality (`stream.quality.set { save: false }`) and sends it in every camera list, so a resend no longer undoes the wall's size choice. The host passes `--clips <dir>` from `demoClipsDir()`. Harden `process.test.ts` "starts the server, reads the ready line" (it failed once on Windows CI). Align the demo fixtures' HD and SD sizes and fps with the clips (720p and 360p, 15 fps).
- done when: a host test resends the list after a path change and the unsaved quality survives; streamd gets `--clips`; the process test passes 20 runs in a row locally; the simulated fallback reports 1280x720 at 15 fps.

### M3.5 Read-only Wyze capture ✅ (#71)
- issue: [#59](https://github.com/pkkid/cam-ui/issues/59)
- after: M2.R
- docs: roadmap (capture before mapping), testing.md (sandbox rule), wyze-api/endpoints.md, architecture/security.md
- files: scripts/wyze-capture.mjs, scripts/wyze-capture.test.ts, test/fixtures/wyze/README.md, docs/wyze-api/captures.md, package.json, .gitignore
- scope: `pnpm wyze:capture`, run by the maintainer only: asks for email, password, Key ID, API Key and a code on the TTY, signs in once, calls only `get_object_list`, `get_device_Info` and `get_iotc_info` (one camera each of a few models), and writes the response shapes with every value replaced by its type, except enums Cam UI maps (product model, product type, property ids and their values, error codes, the second-factor kinds). Never writes tokens, names, MACs, IPs, ids or URLs; output goes to `test/fixtures/wyze/` for the maintainer to review and commit. Standalone (no app code), never run by tests or agents against Wyze.
- done when: tests run the redaction over the fake's responses and a planted-secret fixture and find no planted value in the output; the script refuses to run without a TTY; `captures.md` says how to run and review it.

### M3.6 Wyze sign-in ✅ (#75)
- issue: [#60](https://github.com/pkkid/cam-ui/issues/60)
- after: M3.1
- docs: architecture/wyze-client.md (sign-in, tokens), ux/pages/sign-in.md (errors, storage), architecture/security.md, architecture/brands.md
- files: src/core/brands/wyze/auth.ts, src/core/brands/wyze/auth.test.ts, src/core/brands/wyze/account.ts, src/core/brands/wyze/backend.ts, src/core/brands/index.ts, src/core/brands/brands.test.ts
- scope: `login` (password hashed as the endpoints doc says, `keyid` and `apikey` headers), the second factor (`needs_verification` with TOTP or SMS, `verify` with the code, the password held in memory only between the two calls), `logout`, `status` (account label, Key ID last 4, session age) and `accountInfo` (email, name, camera count, Cam Plus state read only). Tokens, Key ID and API Key go to the brand's `SecretStore` section; the password never does. A failed sign-in is never retried. Wrong password, rejected key and rate limits come back with the plain messages from sign-in.md. Register `wyze` in `src/core/brands/index.ts`.
- done when: tests against the fake cover sign-in with and without a code, wrong password, rejected key, rate limit with `retryAfterSec`, no retry after a failure, refresh across a restart from stored tokens, logout clearing the section, and that the stored section never holds the password; `brands.test.ts` passes with `wyze` registered.

### M3.7 Wyze cameras and sources ✅ (#76)
- issue: [#61](https://github.com/pkkid/cam-ui/issues/61)
- after: M3.1
- docs: architecture/wyze-client.md (camera list and keys), architecture/data-model.md, architecture/stream-server.md (Wyze paths per camera), architecture/brands.md, architecture/commands.md (camera.import)
- files: src/core/brands/wyze/cameras.ts, src/core/brands/wyze/cameras.test.ts, src/core/brands/wyze/models.ts, src/core/brands/wyze/models.test.ts, src/core/brands/wyze/sources.ts, src/core/brands/wyze/sources.test.ts, src/core/brands/wyze/backend.ts, src/core/commands/camera.ts, src/core/commands/camera.test.ts
- scope: `cameras()` maps `get_object_list` to `Camera` (cameras only, by product type and model; name, model, online and power state, capabilities from a models table, `path` and `path.offered`: TUTK for LAN-capable models, unsupported for KVS-only models until that path exists). Connection details (IP, `p2pId`, `enr`, MAC, model, DTLS) from the list plus `get_iotc_info` where missing, stored in the brand's secrets, never in settings. `sources()` builds `wyze://` URLs for `streamd`. `camera.import` re-reads and stores them and reports per camera "Ready, local" or "Not supported".
- done when: tests against the fake map every invented model, keep non-camera devices out, store keys only in secrets, build sources only for supported cameras, and prove no `camera.*` result holds a key (the result-schema check); `camera.import` has tests through `engine.execute`.

### M3.8 Camera accounts and sign-in in Settings ✅ (#74)
- issue: [#62](https://github.com/pkkid/cam-ui/issues/62)
- after: M3.2
- docs: ux/pages/settings.md (Camera account), ux/pages/sign-in.md, mockups/04-settings.html, mockups/05-sign-in.html, architecture/backends.md (SetupSpec), architecture/brands.md, design/design-system.md
- files: src/renderer/src/features/settings/AccountSection.tsx, src/renderer/src/features/settings/signin/SignInDialog.tsx, src/renderer/src/features/settings/signin/steps.tsx, src/renderer/src/features/settings/signin/SetupForm.tsx, src/renderer/src/features/settings/signin/signin.test.ts, src/renderer/src/features/settings/SettingsView.tsx, src/renderer/src/features/settings/logic.ts, src/renderer/src/features/settings/settings.test.ts, test/ui-shots/shots.ts, docs/ux/pages/sign-in.md, docs/ux/pages/settings.md
- scope: Sign-in lives in Settings, not on a front page, so more camera providers can sit side by side. The section becomes **Camera accounts**: one row per registered brand. A signed-in brand shows its account from `account.get` and `auth.status` (email, Key ID last 4 in mono, signed in since, plan read only) and **Sign out…** (confirm: camera keys are forgotten on this computer). A brand not signed in shows **Sign in…**, which opens a dialog. Wyze's dialog carries the steps from sign-in.md and the 05 mockup (account, API key with the developer console link opened in the browser, the six-digit code when Wyze asks, Cameras found from `camera.import`, then Open the wall); any other brand gets a generic form built from its `SetupSpec`. Errors as sign-in.md says, a countdown while rate limited, and the memory-only notice without a keychain. Rewrite sign-in.md and settings.md for this, and note that mockup 05 is now the dialog's content. Built and screenshotted against the demo `signed_out` scenario.
- done when: component tests cover the section signed in and out, each dialog step, each error, the countdown and the sign-out confirm; `ui:shot` of the section and every dialog step in light and dark is in the PR.

### M3.9 No-account wall and Re-import ✅ (#73)
- issue: [#63](https://github.com/pkkid/cam-ui/issues/63)
- after: M3.2
- docs: ux/overview.md (routes and the shell), ux/pages/wall.md (empty states), ux/pages/settings.md (Cameras)
- files: src/renderer/src/features/shell/NoBrandYet.tsx, src/renderer/src/App.tsx, src/renderer/src/features/settings/CamerasSection.tsx, src/renderer/src/features/wall/WallView.tsx, docs/ux/overview.md, docs/ux/pages/wall.md
- scope: With no signed-in camera account the app opens to the shell, not a sign-in page: the wall shows an empty state ("No camera account yet", **Open Settings** to the Camera accounts section, "Just looking? Try demo mode"). After signing out of the last account the app returns there. **Re-import from Wyze** in Settings, Cameras runs `camera.import` (brand neutral label from the account). Update ux/overview.md so Sign in is no longer outside the shell.
- done when: tests cover the empty state and its two actions on the demo `signed_out` scenario and the return after the last sign-out; `ui:shot` of the empty wall in the PR.

### M3.10 Live streams and dev:fake ✅ (#77)
- issue: [#64](https://github.com/pkkid/cam-ui/issues/64)
- after: M3.3, M3.4, M3.6, M3.7
- docs: architecture/overview.md (processes and hosts), architecture/stream-server.md (Wyze paths, stale IPs), architecture/backends.md (fakes), testing.md
- files: src/main/streamd.ts, src/main/streamd.test.ts, src/main/index.ts, src/main/cli-host.ts, src/core/session.ts, src/core/session.test.ts, scripts/cam-ui-dev.mjs, package.json, docs/architecture/overview.md
- scope: In live mode the host starts `streamd` on first need with every signed-in backend's `sources()` (only `session.ts` and the stream client touch them) and resends on import, sign-in and sign-out. A TUTK timeout refreshes the camera from Wyze once and reports a DHCP-reservation hint if the IP is unchanged; an auth failure re-imports once per camera per hour. No WebRTC fallback yet: those cameras show unsupported. `pnpm dev:fake` starts the fake Wyze and runs the app against it, with fake sources rewritten to `demo:` clips (dev and tests only).
- done when: host tests cover live sources reaching `streamd` on stdin only, resend after import and sign-out, the stale-IP refresh, the hourly re-import; `pnpm dev:fake` plays the fake's cameras headless (`ui:shot` in the PR).

### M3.11 Captures reconciled ✅ (#82)
- issue: [#65](https://github.com/pkkid/cam-ui/issues/65)
- after: M3.5, M3.6, M3.7
- blocked: waits for the maintainer to run `pnpm wyze:capture` and commit its output
- docs: wyze-api/endpoints.md, wyze-api/captures.md, open-questions.md (8, 9, 11), testing.md
- files: test/fixtures/wyze/*.json, test/fake-wyze/fixtures.ts, test/fake-wyze/server.ts, src/core/brands/wyze/models.ts, src/core/brands/wyze/cameras.ts, docs/wyze-api/endpoints.md, docs/open-questions.md
- scope: Compare the captured shapes with the fake and the mappers; fix what differs; add "checked" dates to the endpoints doc; answer open questions 8, 9 and 11 as far as the capture shows.
- done when: every endpoint M3 uses is checked, the fake matches the captured shapes (a test loads both), and the doc answers are in.

### M3.12 Sign-in end to end on the fake ✅ (#79)
- issue: [#66](https://github.com/pkkid/cam-ui/issues/66)
- after: M3.8, M3.10
- docs: testing.md (main and streamd together)
- files: test/e2e/signin-fake.test.ts, scripts/e2e-smoke.mjs, docs/testing.md
- scope: Extend the e2e harness: start the fake Wyze and the built app headless in live mode against it, sign in from Settings, Camera accounts (with a code), see Cameras found, open the wall and wait for a tile to decode frames, then sign out and check the stream server stops and the brand's secrets section is empty. Runs in `pnpm test:e2e`.
- done when: `pnpm test:e2e` passes locally on Linux headless with the new test, and fails when sign-in or streaming breaks.

### M3.R Review ✅ ([report](reviews/M3.md))
- issue: [#67](https://github.com/pkkid/cam-ui/issues/67)
- owner: maintainer
- after: M3.1, M3.2, M3.3, M3.4, M3.5, M3.6, M3.7, M3.8, M3.9, M3.10, M3.11, M3.12

Carried from M2:
- Quality resend caveat, `--clips`, the flaky process test and the demo fixture numbers: M3.4.
- Only Backyard has a night clip; night vision on another demo camera has no night video. Not planned; M4 if night vision controls need it.
- M2 manual checks on real cameras (Stream path, real wall, quality resend) are gathered at M3.R.
- From M1, still open: default theme Classic vs Gruvbox Hard.

Carried from M3 (to M4 unless the review says otherwise):
- Unconfirmed live: the second-factor route, Wyze's error codes and a working `get_iotc_info` request (the `get_device_Info` fallback covers keys). Confirm on an account with a second factor; recapture with headers to answer open questions 9 and 11.
- Opaque camera ids: the brand derives a stable id instead of `wyze:<MAC>`, the MAC stays in secrets (review question 2, decided: an M4 story).
- A supported camera with missing connection details shows `connecting`, not its own state.
- `streamd` confirms a new camera list by ids only; changed sources for the same id are not confirmed (needs a protocol change).
- A camera that keeps sending audio after its video stops stays `live`.
- `fileSettings.get` (`src/core/settings.ts`) caches after the first read, so the window misses CLI-saved settings until restart.
- Audit redaction matches secret field names only; a brand with an unusual secret field name fails `auth.test.ts` instead of being redacted.
- `src/core/streams/client.test.ts` failed once on Windows CI (one extra `GET /status`); fix if it recurs.
- Demo `camera.import` reports Shed (RTSP) as ready.
- Stale wording: "later milestone" in `src/core/streams.ts` `noStreams`, "no-brand screen" in `scripts/ui-shot.mjs` and `AppIcon.tsx`.
- Still open from M2 and M1: only Backyard has a night clip; default theme Classic vs Gruvbox Hard.

## M4: Camera view and controls

Issue: [#84](https://github.com/pkkid/cam-ui/issues/84) (parent of every M4 story)

Goal: open any camera on the Camera view and use every control it has:
motion detection, notifications, night vision, status light, flip,
spotlight or floodlight, siren, power and restart (with the confirms from
mockup 07), pan and tilt on Pan models, and snapshots, from the window, the
CLI and MCP alike. Camera ids stop carrying the MAC.
In: the camera control and PTZ commands (`camera.rename`, `camera.on`,
`camera.off`, `camera.restart`, `camera.motion_detection.set`,
`camera.notifications.set`, `camera.night_vision.set`,
`camera.status_light.set`, `camera.flip.set`, `camera.spotlight.set`,
`camera.floodlight.set`, `camera.siren.start` and `.stop`,
`camera.ptz.move`, `.goto`, `.home`, `camera.snapshot`), the demo backend
applying them, Wyze `set_property` and `run_action` with a property map
built from the M3 capture, camera settings read from `property_list`,
`streamd` pan and tilt (K-commands over the camera session) and snapshots,
the Camera view (mockup 02), the wall's tools and tile menu enabled,
opaque camera ids, an e2e run on the fake, and the M3 carry-overs.
Out: events and the today strip (M5), Talk, PTZ presets and tracking,
firmware update, SD card (later), the WebRTC (KVS) path.

Preflight: none. Agents never run a write against a real camera (AGENTS.md):
every control is built and tested on the demo backend and the fake Wyze, and
the maintainer checks the real cameras at M4.R. The M3 capture saw only
`HL_CAM4` and `WYZE_CAKP2JFUS`; controls for other models follow public
clients and stay hidden where the property map has no evidence. The
maintainer has no Pan camera, so pan and tilt are checked on demo and the
fake only; a real check waits for a contributor who owns one.

Done when:
- `pnpm check` passes; every new command has tests through
  `engine.execute` on demo, including `bad_params`, `needs_confirm`,
  `confirmWhen` and `not_supported`, and the Wyze writes are tested against
  `test/fake-wyze/`.
- `pnpm dev:demo` and `pnpm dev:fake` open the Camera view from the wall
  (double-click, `Enter`, the palette, `1`-`9`) with video, the control
  bar, Controls, Pan and tilt on Pan models, Details and Actions, each
  disruptive action confirming first (`ui:shot` light and dark).
- `camera.snapshot` works from the window (saved to the snapshots folder),
  the CLI (writes a file) and MCP (an image, only with Allow camera images
  on); nothing else writes a picture to disk.
- Camera ids no longer contain the MAC; settings saved under the old ids
  carry over (test).
- The e2e test opens the Camera view on the fake, changes night vision,
  pans, restarts with a confirm and takes a snapshot.
- Manual checks list every control on the maintainer's real cameras.

Parallelism: 3 waves (6, 3, 2, R); critical path M4.6 > M4.8 > M4.11 >
M4.R (M4.1 and M4.5 also gate M4.7 and M4.8). Hotspots: `src/core/model.ts`, `src/core/demo/backend.ts` (M4.1, then
M4.8), `src/core/brands/wyze/backend.ts` (M4.2; M4.3 small edits),
`test/fake-wyze/server.ts` and `fixtures.ts` (M4.2 owns; M4.3 small edits),
`streamd/api.go` and `src/core/streams/client.ts` (M4.6), `src/core/commands/index.ts`,
`src/core/settings.ts` (M4.3, then M4.10),
`src/renderer/src/features/camera/CameraView.tsx` (M4.5 owns; M4.7 and M4.8
each add one section), `src/cli/format.ts`,
`test/ui-shots/shots.ts`, `docs/architecture/commands.md`, `package.json`
(small edits by anyone).

### M4.1 Camera control commands and the demo ✅ (#98)
- issue: [#85](https://github.com/pkkid/cam-ui/issues/85)
- after: M3.R
- docs: architecture/commands.md (camera, effects, confirmation), architecture/backends.md, architecture/data-model.md, architecture/cli-and-mcp.md
- files: src/core/commands/camera.ts, src/core/commands/camera.test.ts, src/core/demo/backend.ts, src/core/demo/backend.test.ts, src/core/demo/fixtures.ts, src/core/demo/scenario.ts, src/core/model.ts, src/cli/format.ts, docs/architecture/commands.md
- scope: Add `camera.rename`, `camera.on`, `camera.off`, `camera.restart`, `camera.motion_detection.set`, `camera.notifications.set`, `camera.night_vision.set`, `camera.status_light.set`, `camera.flip.set`, `camera.spotlight.set`, `camera.floodlight.set`, `camera.siren.start` and `camera.siren.stop` as the catalogue says (effects, `needs`, `confirmMessage`, `confirmWhen` for motion detection and notifications off, `invalidates`), each calling the backend's `setProperty` or `runAction`. The demo applies every write to its fixtures (restart passes through `reconnecting`, off shows Camera off, the siren stops itself after 30 s on the demo clock) and keeps one camera per scenario that lacks each capability. `Camera.settings` gains `spotlight` and `floodlight`.
- done when: tests through `engine.execute` on demo cover each command's success, `bad_params`, `needs_confirm` (and `confirmWhen` only when turning off), `not_supported` and the demo state after the write; `cam-ui --demo run camera.night_vision.set` and `camera.off --confirm` work from the CLI with the format tested.

### M4.2 Wyze writes and camera settings ✅ (#99)
- issue: [#86](https://github.com/pkkid/cam-ui/issues/86)
- after: M3.R
- docs: wyze-api/endpoints.md (property ids, actions, the capture notes), architecture/wyze-client.md, architecture/brands.md, wyze-api/captures.md
- files: src/core/brands/wyze/controls.ts, src/core/brands/wyze/controls.test.ts, src/core/brands/wyze/properties.ts, src/core/brands/wyze/properties.test.ts, src/core/brands/wyze/models.ts, src/core/brands/wyze/models.test.ts, src/core/brands/wyze/backend.ts, test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, test/fake-wyze/README.md, docs/wyze-api/endpoints.md
- scope: The Wyze backend's `setProperty` (`set_property`, `pid` and `pvalue`) and `runAction` (`run_action`: power, restart, siren, spotlight, floodlight), writes never retried. A property map per model from public clients checked against the M3 capture (`test/fixtures/wyze/`): a capability is granted only where the capture or a named public client shows the property for that model, so nothing is guessed silently. `cameras()` fills `Camera.settings` from `get_device_Info`'s `property_list` (one request per camera, inside the limiter, cached as `sources()` caches keys). The fake applies `set_property` and `run_action` to its state and answers the envelope and error codes M3 uses.
- done when: tests against the fake cover each property and action per model, a refused write mapping to `brand_error`, no retry on any write, settings read back after a write, and no capability granted without a map entry; endpoints.md rows for `set_property` and `run_action` say "not captured (writes are never run by agents)" with the public sources named.

### M4.3 Opaque camera ids ✅ (#100)
- issue: [#87](https://github.com/pkkid/cam-ui/issues/87)
- after: M3.R
- docs: architecture/data-model.md (ids), architecture/security.md, reviews/M3.md (question 2)
- files: src/core/brands/wyze/cameras.ts, src/core/brands/wyze/cameras.test.ts, src/core/brands/wyze/sources.ts, src/core/brands/wyze/sources.test.ts, src/core/settings.ts, src/core/settings.test.ts, docs/architecture/data-model.md, docs/architecture/security.md
- scope: Wyze camera ids become `wyze:<10 hex chars>`, a stable keyed hash of the MAC (the key is per install, kept in the brand's secrets), so ids in settings, results, the audit log and `streamd` logs no longer reveal the MAC; the MAC stays in the secrets section. Settings and wall order saved under `wyze:<MAC>` move to the new id once, on the first camera list after the upgrade. Demo ids are unchanged.
- done when: tests show the id is stable across restarts, differs from the MAC and from another install's, never contains it, and that saved quality, path, name, group and order follow a camera from the old id to the new one; a scan of `camera.*` and `stream.status` results finds no MAC.

### M4.4 Snapshots ✅ (#102)
- issue: [#88](https://github.com/pkkid/cam-ui/issues/88)
- after: M3.R
- docs: architecture/stream-server.md (snapshot), architecture/security.md (images), open-questions.md (3), architecture/cli-and-mcp.md
- files: src/main/snapshot.ts, src/main/snapshot.test.ts, src/renderer/src/features/wall/useSnapshot.ts, src/core/backend.ts (an optional `thumbnail()`), src/core/brands/wyze/thumbnails.ts, src/core/brands/wyze/thumbnails.test.ts, src/core/demo/backend.ts (a small `thumbnail()` from the demo scenes; M4.1 owns the file), src/core/commands/snapshot.ts, src/core/commands/snapshot.test.ts, src/cli/format.ts, docs/architecture/stream-server.md, docs/open-questions.md
- scope: `camera.snapshot` (`query`, `sensitive: "image"`, needs `snapshot`), with no new binary (maintainer's answer to open question 3, 2026-12-05). The window grabs the frame from its `<video>` at full quality. The CLI and MCP get that live frame through the host when the window is open and playing the camera; otherwise they fall back to the brand's latest cloud thumbnail (Wyze: `camera_thumbnails` from the list, fetched by core), and the result says `source: "live"` or `source: "thumbnail"` with its age. A camera with neither answers `not_supported`. The window saves to the snapshots folder; the CLI writes a file; MCP returns an image only with Allow camera images on. No picture is cached on disk. `streamd` gets no snapshot route; update stream-server.md to drop it.
- done when: tests take a snapshot of a demo camera on each surface (live with the window playing it, thumbnail without, with `source` and age), MCP refuses it with images off, the audit records the call and never the image, and no file appears outside the chosen folder.

### M4.5 Camera view ✅ (#103)
- issue: [#89](https://github.com/pkkid/cam-ui/issues/89)
- after: M3.R
- docs: ux/pages/camera.md, mockups/02-camera.html, ux/overview.md (routes), design/design-system.md
- files: src/renderer/src/features/camera/CameraView.tsx, src/renderer/src/features/camera/VideoPane.tsx, src/renderer/src/features/camera/ControlBar.tsx, src/renderer/src/features/camera/DetailsSection.tsx, src/renderer/src/features/camera/CameraSwitcher.tsx, src/renderer/src/features/camera/camera.test.ts, src/renderer/src/app/router.tsx, src/renderer/src/app/routes.ts, test/ui-shots/shots.ts
- scope: Route `#/camera/:id` in place of the Coming soon page: crumbs with the camera switcher, subtitle, Prev and Next (`[` and `]`), the video at the largest 16:9 size reusing the wall's `useWebRtc` player at HD, the control bar (state and latency, Mute and volume, Quality, Snapshot disabled until M4.4 lands, Full screen), the 340px panel shell with the Details section from `camera.get` and `stream.status`, and the Camera off and Not supported states. Controls, Pan and tilt and Actions are empty sections that M4.7 and M4.8 fill.
- done when: component tests cover the route, the switcher, Prev and Next, each state and Details; `ui:shot` of the view in light and dark on demo, and at 1000px width with the panel under the video.

### M4.6 Pan and tilt in streamd ✅ (#101)
- issue: [#90](https://github.com/pkkid/cam-ui/issues/90)
- after: M3.R
- docs: architecture/stream-server.md (ptz, Wyze paths), open-questions.md (4), m0-proof-of-concept.md
- files: streamd/ptz.go, streamd/ptz_test.go, streamd/api.go, streamd/wyze.go, streamd/demo.go, streamd/PATCHES.md, src/core/streams/client.ts, src/core/streams/client.test.ts, docs/architecture/stream-server.md, docs/open-questions.md
- scope: `POST /cameras/{id}/ptz` (`direction` with `steps`, `pan` and `tilt`, or `home`) sent as K-commands over the camera's TUTK session from go2rtc's `pkg/wyze` (read go2rtc's MIT code and the Pan v3 fix; a needed patch is a `replace` to a fork listed in PATCHES.md). Demo cameras with `ptz` move a virtual position reported in `/status`. Other sources answer 501. The stream client gets `ptz()`. Answer open question 4 as far as the code shows.
- done when: Go tests send each request shape to a stub camera session and see the right K-command bytes, demo moves and reports position, a non-Pan or unknown camera answers 501, and nothing about the camera reaches the logs; a MANUAL line covers a real Pan camera.

### M4.7 Controls and Actions on the Camera view ✅ (#107)
- issue: [#91](https://github.com/pkkid/cam-ui/issues/91)
- after: M4.1, M4.5
- docs: ux/pages/camera.md (Panel), mockups/02-camera.html, mockups/07-confirms.html, design/design-system.md
- files: src/renderer/src/features/camera/ControlsSection.tsx, src/renderer/src/features/camera/ActionsSection.tsx, src/renderer/src/features/camera/controls.test.ts, src/renderer/src/features/camera/CameraView.tsx, test/ui-shots/shots.ts
- scope: The Controls section (switch rows for Motion detection, Notifications, Status light, Flip; Night vision dropdown; Spotlight or Floodlight switch) and the Actions section (Sound siren…, Restart camera…, Turn off camera…, apart from the rest with the Disruptive label), only for capabilities the camera has, through the existing confirm dialog for `needs_confirm`, with optimistic state and rollback on error. Camera off dims Controls with the reason and shows **Turn on camera** in the video box.
- done when: component tests on demo cover each control, the confirm for each disruptive action and for motion detection and notifications off, a failed write rolling back, hidden controls for a camera without them, and Turn on; `ui:shot` of the panel and of each confirm, light and dark.

### M4.8 Pan and tilt commands and controls ✅ (#106)
- issue: [#92](https://github.com/pkkid/cam-ui/issues/92)
- after: M4.1, M4.5, M4.6
- docs: architecture/commands.md (ptz), ux/pages/camera.md (Pan and tilt), mockups/02-camera.html
- files: src/core/commands/ptz.ts, src/core/commands/ptz.test.ts, src/core/demo/backend.ts, src/renderer/src/features/camera/PtzSection.tsx, src/renderer/src/features/camera/usePtz.ts, src/renderer/src/features/camera/ptz.test.ts, src/renderer/src/features/camera/CameraView.tsx
- scope: `camera.ptz.move`, `camera.ptz.goto` and `camera.ptz.home` (write, needs `ptz`) through `ctx.streams.ptz`. The Pan and tilt section: a round D-pad with Home that repeats while held, arrow keys and a drag on the video with a faint crosshair, rate limited to the camera's step pace.
- done when: tests through `engine.execute` on demo for each command (`bad_params`, `not_supported`, `camera_offline`); component tests for the D-pad repeat, keys and drag; `ui:shot` of the section.

### M4.9 Wall tools and tile menu ✅ (#104)
- issue: [#93](https://github.com/pkkid/cam-ui/issues/93)
- after: M4.1, M4.4
- docs: ux/pages/wall.md (tools, tile menu), mockups/01-wall.html
- files: src/renderer/src/features/wall/TileMenu.tsx, src/renderer/src/features/wall/WallTools.tsx, src/renderer/src/features/wall/CameraTile.tsx, src/renderer/src/features/wall/tileMenu.test.ts, docs/ux/pages/wall.md
- scope: Enable what M2 and M3 left disabled: Snapshot on the tile menu and tools, Turn on camera on a Camera off tile, Spotlight on tiles whose camera has one, and Restart camera… in the tile menu with its confirm. Remove the "comes in a later milestone" tooltips they replace.
- done when: tests on demo cover each item, its confirm and its hidden or disabled state without the capability; no "later milestone" tooltip is left on the wall for a built command; `ui:shot` of the tile menu.

### M4.10 M3 carry-overs ✅ (#109)
- issue: [#94](https://github.com/pkkid/cam-ui/issues/94)
- after: M4.3, M4.8
- docs: reviews/M3.md (open items), architecture/stream-server.md
- files: src/core/settings.ts, src/core/settings.test.ts, src/core/session.ts, src/core/session.test.ts, src/core/streams.ts, src/core/demo/backend.ts, streamd/status.go, streamd/status_test.go, src/core/streams/client.test.ts, scripts/ui-shot.mjs, src/renderer/src/components/cam/AppIcon.tsx
- scope: Settings re-read when the file changes, so the window sees what the CLI saved. A supported camera with missing connection details reports its own state ("Missing connection details") instead of `connecting`. `streamd` stops calling a camera `live` when its video stops but audio keeps coming. Harden `client.test.ts`'s `GET /status` count (failed once on Windows). Demo `camera.import` reports Shed by its real path. Fix the stale "later milestone" and "no-brand screen" wording. (It runs after M4.8 for `demo/backend.ts`.)
- done when: a test saves a setting from the CLI engine and the window engine sees it; tests for the missing-details state and the video-stopped case; `client.test.ts` passes 20 runs in a row; the wording grep is clean.

### M4.11 Camera view end to end on the fake ✅ (#110)
- issue: [#95](https://github.com/pkkid/cam-ui/issues/95)
- after: M4.2, M4.7, M4.8, M4.9
- docs: testing.md (main and streamd together)
- files: test/e2e/camera-fake.test.ts, scripts/e2e-smoke.mjs, docs/testing.md
- scope: Extend the e2e harness's `--fake` run: sign in, open a camera from the wall, change night vision and see the fake's property change, pan a Pan camera, restart with the confirm and see the tile come back, take a snapshot into a temp folder. Runs in `pnpm test:e2e`.
- done when: `pnpm test:e2e` passes locally on Linux headless with the new test, and fails when a control, the confirm or the snapshot breaks.

### M4.R Review ✅
- issue: [#96](https://github.com/pkkid/cam-ui/issues/96)
- owner: maintainer
- after: M4.1, M4.2, M4.3, M4.4, M4.5, M4.6, M4.7, M4.8, M4.9, M4.10, M4.11

Carried from M4 (to M5 unless the review says otherwise):
- Wyze night vision, status light, flip and spotlight have no mapped property (review question 1, decided: an M5 story). The maintainer toggles each in the Wyze app between two `pnpm wyze:capture` runs; a worker maps the property ids from the diff.
- Pan and tilt on real hardware is unverified (K11000 units and signs, K11018 scale, K11004 argument); Pan v1, v2 and Pro have no `ptz` until a public client or contributor shows them panning. Drop the go2rtc fork (`streamd/PATCHES.md`) when upstream ships PTZ.
- `fakeSource` in `src/main/streamd.ts` drops `ptz=true`, so the fake cannot pan and the e2e only proves the step reaches `streamd`.
- Floodlight cameras have no light tool on wall tiles (M4.9 built Spotlight only).
- On a camera missing connection details the status chip says "Not supported" while the tile says "Missing connection details" (`components/ui/status.tsx`).
- `CameraView.tsx` keeps dead "comes in a later milestone" fallbacks for Turn on and Snapshot, now that both commands exist.
- The first write or Camera view open in the minute after sign-in can wait on Wyze's ~30 requests a minute budget, with no sign of why.
- The topbar clips the crumbs below about 1100px (the wall too).
- `CAPABILITY_METHODS.ptz` in `src/core/backend.ts` says `runAction` though pan goes through the stream server.
- e2e: sign-out once did not finish in time after the camera checks (1 in about 20 runs); the restart check cannot catch a UI that confirms and also restarts without waiting.
- Still open from M3: second-factor route, Wyze error codes and `get_iotc_info` unconfirmed live; `streamd` confirms lists by ids only; audit redaction by field name only. From M2 and M1: only Backyard has a night clip; default theme Classic vs Gruvbox Hard.

## M5: Events

Goal: see what every camera recorded: the Events view lists the account's
motion, sound and person events with thumbnails and plays each clip, the
Camera view shows today's events on a strip, wall tiles flag motion from
real events, and `event.list`, `event.get` and `event.clip.save` work from
the window, the CLI and MCP alike. Real Wyze cameras also gain the
controls M4 hid (night vision, status light, flip, spotlight) where the
maintainer's capture shows their property.
In: `event.list`, `event.get`, `event.clip.save`; the demo's events with
playable clips; a `cam-media://` host protocol that serves thumbnails and
clips from core (memory only, never to disk); the read-only capture of
`get_event_list` and every camera's `property_list`; Wyze signed requests
to the app-core host, `get_event_list` and media fetch; the Wyze control
map from the capture diff; the Events view (mockup 03) with its header
chart and filter bar ported from Mesh UI; the today strip; the wall's
Motion chip and an unseen count from events; an e2e run on the fake; the
M4 carry-overs.
Out: `event.delete` and any write to the cloud's recordings, SD card
playback, notifications or push, a timeline scrubber, Talk, the WebRTC
(KVS) path.

Preflight: the maintainer confirms M3's and M4's manual checks ran (the M4
review chose to run them before merging; neither list is ticked on
`main`). Mid-run: as soon as M5.1 merges, the lead asks the maintainer to
run `pnpm wyze:capture` twice, toggling night vision, status light, flip
and spotlight in the Wyze app between the runs, and to commit the
reviewed shapes on `capture/wyze-events` into `milestone/M5`. M5.9 and
M5.10 wait on that commit; the rest of the milestone does not. Agents
never fetch a real thumbnail or clip (AGENTS.md): Wyze media is built and
tested against the fake only.

Done when:
- `pnpm check` passes; every new command has tests through
  `engine.execute` on demo, including `bad_params`, `not_supported` and
  the images gate on the CLI and MCP; the Wyze client's events and signed
  requests are tested against `test/fake-wyze/`.
- `pnpm dev:demo` and `pnpm dev:fake` open Events (topbar, palette, the
  today strip) with the header chart, filters, day groups, keyboard
  selection and a clip that plays; Save clip writes an MP4 to the
  snapshots folder (`ui:shot` light and dark).
- No thumbnail or clip touches disk except an explicit Save clip, and no
  Wyze media URL reaches the renderer, IPC, MCP, logs or errors (test).
- The capture shapes for `get_event_list` and `property_list` are
  committed, the fake matches them (shapes test), and every Wyze control
  mapped in M5 cites the capture.
- The e2e test opens Events on the fake, filters to one camera, plays a
  clip and saves it to a temp folder.
- Manual checks list the real Events view, a real clip, the today strip
  and each newly mapped control.

Parallelism: 3 waves (6, 5, 1, R); critical path M5.2 > M5.6 > M5.11 >
M5.R, with the maintainer's capture gating M5.9 and M5.10. Hotspots:
`src/core/model.ts`, `src/core/demo/backend.ts`,
`src/core/commands/index.ts` and `src/cli/format.ts` (M5.2 owns; others
small edits), `test/fake-wyze/server.ts` and `fixtures.ts` (M5.5, then
M5.9; M5.10 small edits), `src/core/brands/wyze/backend.ts` (M5.5, then
M5.9; M5.10 small edits), `src/main/index.ts` (M5.3; others small
edits), `src/renderer/src/lib/events.ts` (M5.2 owns; M5.6, M5.7 and M5.8
read it), `src/renderer/src/features/camera/CameraView.tsx` (M5.12, then
M5.7), `src/renderer/src/features/wall/CameraTile.tsx` (M5.12, then M5.8),
`test/ui-shots/shots.ts`, `docs/architecture/commands.md`, `package.json`
(small edits by anyone). A story that adds a method to an interface lists
every wrapper and test double of it (M4 review lesson).

### M5.1 Event and property capture ✅ (#128)
- after: M4.R
- docs: wyze-api/captures.md, wyze-api/endpoints.md (Events), open-questions.md (10), architecture/security.md
- files: scripts/wyze-capture.mjs, scripts/wyze-capture.test.ts, docs/wyze-api/captures.md, docs/open-questions.md
- scope: Extend the read-only capture: `get_event_list` on the app-core host (a signed request, written fresh from public clients' behaviour; no AGPL code) for each camera model over the last 24 hours with a small count, keeping the event type and tag enums, the `file_list` entry types and media kind (image or video, file extension or MIME), and the field set; and `get_device_Info`'s `property_list` for every camera, ids and small enum values only, so two runs can be diffed. A `--diff <a> <b>` mode prints which property ids changed value per model. URLs, ids, names and times never reach the output; the existing `checkShape` refuses anything else.
- done when: tests run the capture against a stub server inside the test (the fake gains events only in M5.5 and M5.9) with planted URLs, MACs, names and timestamps: none in the output; `--diff` names the changed ids for a planted change; the script still refuses without a TTY or under CI. The lead then asks the maintainer for the two runs.

### M5.2 Event commands and the demo ✅ (#130)
- after: M4.R
- docs: architecture/commands.md (event), architecture/data-model.md, architecture/backends.md (demo), architecture/cli-and-mcp.md, architecture/security.md (images), ux/pages/events.md
- files: src/core/commands/event.ts, src/core/commands/event.test.ts, src/core/commands/index.ts, src/core/model.ts, src/core/demo/backend.ts, src/core/demo/backend.test.ts, src/core/demo/fixtures.ts, scripts/demo-clips.mjs, test/fixtures/demo/events/ (short MP4 clips, committed), src/cli/format.ts, src/cli/format.test.ts, src/renderer/src/lib/events.ts, src/renderer/src/lib/events.test.ts, docs/architecture/commands.md, docs/architecture/data-model.md
- scope: `event.list` (query, needs `events`; `cameras?`, `types?`, `since?`, `limit?`, newest first, local display names), `event.get` (query; the event plus `thumbnail` and `clip` as `cam-media://` refs the host serves, and on the CLI and MCP the thumbnail image only with Allow camera images on) and `event.clip.save` (write, `sensitive: "image"`, needs `event_clips`; saves an MP4 to the snapshots folder or `path`, never overwrites, mode 600). The demo plays real clips: `demo-clips.mjs` also renders a short MP4 per scene, committed, and the demo's `eventMedia("clip")` returns it. `lib/events.ts` is the renderer's one events hook (poll 30 s on Events, 60 s elsewhere) plus the per-computer "last seen" view state.
- done when: tests through `engine.execute` on demo cover each command's success, `bad_params`, `not_supported` (Shed), `camera_offline` where it applies, and the images gate on CLI and MCP (`access_denied`, audit without bytes); `cam-ui --demo run event.list` and `event.clip.save --out` work with the format tested; the hook's poll and seen state are tested.

### M5.3 Media from core to the window ✅ (#132)
- after: M4.R
- docs: architecture/security.md (window lockdown, images), architecture/wyze-client.md (Events), architecture/overview.md
- files: src/main/media.ts, src/main/media.test.ts, src/main/index.ts, src/core/media.ts, src/core/media.test.ts, docs/architecture/security.md
- scope: A privileged `cam-media://` scheme handled in main: `cam-media://event/<id>/thumbnail|clip` resolves through the engine (`engine.execute` stays the only way a camera's media is fetched: an internal, window-only media read beside `event.get`), never by calling the backend from main, and answers with the right type and byte ranges so `<video>` can seek. Core keeps a small in-memory LRU of media by event id with a byte cap; nothing goes to disk. Only the app's own window may load the scheme; the lockdown still blocks every other origin. Refs are opaque (no brand URL, no camera key), and an unknown or expired ref answers 404.
- done when: tests serve a demo thumbnail and a clip with ranges, enforce the cap, answer 404 for an unknown ref, refuse another origin, and scan main's log, errors and IPC for any media URL; nothing is written under the user data dir or temp.

### M5.4 Header chart and filter bar from Mesh UI ✅ (#129)
- after: M4.R
- docs: design/design-system.md, ux/pages/events.md (Header, Filter bar), Mesh UI `components/charts/BarChart.tsx`, `components/ui/filter-bar.tsx`, `features/activity/ActivityHero.tsx`
- files: src/renderer/src/components/charts/BarChart.tsx, src/renderer/src/components/charts/scale.ts, src/renderer/src/components/charts/charts.test.ts, src/renderer/src/components/ui/filter-bar.tsx, src/renderer/src/components/ui/filter-bar.test.ts, src/renderer/src/components/cam/PageHero.tsx, src/renderer/src/features/gallery/ (one entry each)
- scope: Port Mesh UI's bar chart (stacked series per hour, no gridlines, tooltip), its filter bar (search, multi-select dropdowns, removable chips) and the flat hero (title, status line, chart slot) as they are, with Cam UI's semantic tokens and series colours. No Events logic here.
- done when: ported tests pass; the gallery shows each piece; `ui:shot` of the gallery entries light and dark.

### M5.5 Wyze signed requests ✅ (#127)
- after: M4.R
- docs: architecture/wyze-client.md, wyze-api/endpoints.md (hosts), open-questions.md (9)
- files: src/core/brands/wyze/client.ts, src/core/brands/wyze/client.test.ts, src/core/brands/wyze/signing.ts, src/core/brands/wyze/signing.test.ts, src/core/brands/wyze/backend.ts, test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, test/fake-wyze/README.md
- scope: The client gains the app-core host: requests signed as public clients describe (a signature header over the sorted body with the app's public constants), sharing the limiter, refresh-once replay and error mapping. The fake checks the signature and refuses a bad one. Written fresh; read wyze-sdk and go2rtc for behaviour only.
- done when: tests against the fake cover a signed query, a bad signature refused, refresh and replay on the new host, rate limits shared with the old host, and no token or signature in logs or errors.

### M5.6 Events view ✅ (#136)
- after: M5.2, M5.3, M5.4
- docs: ux/pages/events.md, mockups/03-events.html, ux/overview.md (routes), design/design-system.md
- files: src/renderer/src/features/events/EventsView.tsx, src/renderer/src/features/events/EventsHero.tsx, src/renderer/src/features/events/EventFilters.tsx, src/renderer/src/features/events/EventList.tsx, src/renderer/src/features/events/EventPlayer.tsx, src/renderer/src/features/events/events.test.ts, src/renderer/src/app/router.tsx, src/renderer/src/app/routes.ts, test/ui-shots/shots.ts
- scope: Route `#/events` in place of Coming soon, in the 1000px column: the hero ("38 events today, most on Driveway" and events per hour for 24 hours by type), the filter bar (search, Camera, Type with unreported types hidden, Range), the list grouped by day with thumbnails from `cam-media://`, the unseen dot, the player pane (plays on select, muted; camera, type, time, length; Save clip; Open camera), `Up` and `Down`, `?camera=` and `?event=` in the route (the today strip links here), and the plan footnote. Opening Events marks events seen.
- done when: component tests on demo cover filters, grouping, keyboard selection, the unseen dot and marking seen, the route params, Save clip and an empty state; `ui:shot` light and dark, and of a filtered list.

### M5.7 Today strip ✅ (#137)
- after: M5.2, M5.3, M5.12
- docs: ux/pages/camera.md (Today strip), mockups/02-camera.html
- files: src/renderer/src/features/camera/TodayStrip.tsx, src/renderer/src/features/camera/todayStrip.test.ts, src/renderer/src/features/camera/CameraView.tsx, test/ui-shots/shots.ts
- scope: Under the control bar, today's events for the camera as small thumbnails on a 24 hour track (local midnight to now), coloured by type; hover shows type and time; a click opens `#/events?camera=<id>&event=<id>`. Hidden for a camera without `events`.
- done when: component tests on demo cover placement on the track, overlap at a busy hour, the click target, and the hidden case; `ui:shot` light and dark.

### M5.8 Motion on the wall and the unseen count ✅ (#134)
- after: M5.2, M5.12
- docs: ux/pages/wall.md (Tile), ux/pages/events.md (unseen), ux/overview.md (topbar)
- files: src/renderer/src/features/wall/CameraTile.tsx, src/renderer/src/features/wall/cameraState.ts, src/renderer/src/features/wall/cameraState.test.ts, src/renderer/src/features/shell/TopBar.tsx, src/renderer/src/features/shell/topbar.test.ts, docs/ux/pages/wall.md
- scope: The tile's "Motion" label and warning dot follow the camera's latest motion or person event from `lib/events.ts` (30 s) instead of `thumbnailAt`; the topbar's Events button shows the count of unseen events and clears when Events opens.
- done when: tests on demo show Motion for 30 s after a new event and not for an old one, the count rising with demo events and clearing on opening Events; `ui:shot` of a tile with Motion and the topbar count.

### M5.9 Wyze events ✅ (#139)
- after: M5.1 (and the maintainer's capture commit), M5.5
- docs: wyze-api/endpoints.md (Events), wyze-api/captures.md, architecture/wyze-client.md (Events), architecture/brands.md, open-questions.md (10)
- files: src/core/brands/wyze/events.ts, src/core/brands/wyze/events.test.ts, src/core/brands/wyze/models.ts, src/core/brands/wyze/models.test.ts, src/core/brands/wyze/backend.ts, test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, test/fake-wyze/shapes.test.ts, docs/wyze-api/endpoints.md, docs/open-questions.md
- scope: The Wyze backend's `events()` from `get_event_list` (cameras in batches inside the limiter, `since` as `begin_time`, types mapped from the captured tags, `hasClip` from `file_list`) and `eventMedia()` (the signed URL looked up per call, https only, size cap, never stored or logged). `events` and `event_clips` are granted only to models the capture shows them for. The fake answers the captured shape and serves invented media.
- done when: tests against the fake cover the mapping for each captured tag, paging and `since`, a clip and a thumbnail through `eventMedia`, a refused or expired URL, the shapes test passing, and no URL in any result, log or error; endpoints.md marks `get_event_list` checked with the capture date; open question 10 answered as far as the capture shows.

### M5.10 Wyze controls from the capture ✅ (#140)
- after: M5.1 (and the maintainer's capture commit)
- docs: wyze-api/captures.md, wyze-api/endpoints.md (property ids), reviews/M4.md (question 1)
- files: src/core/brands/wyze/properties.ts, src/core/brands/wyze/properties.test.ts, src/core/brands/wyze/controls.ts, src/core/brands/wyze/controls.test.ts, docs/wyze-api/endpoints.md
- scope: From the capture diff, map night vision, status light, flip and spotlight for each model where the diff shows the property id and its values, citing the capture in a comment; anything the diff does not show stays unmapped. The fake gains the new properties (small edits to `test/fake-wyze/fixtures.ts`).
- done when: tests against the fake write and read back each newly mapped property per model; no control is granted without a capture entry; endpoints.md lists each id with the capture date.

### M5.11 Events end to end on the fake ✅ (#141)
- after: M5.6, M5.9
- docs: testing.md (main and streamd together)
- files: test/e2e/events-fake.test.ts, scripts/e2e-smoke.mjs, docs/testing.md
- scope: Extend the `--fake` e2e: sign in, open Events from the topbar, see the fake's events grouped by day, filter to one camera, select an event and see its clip play (decoded frames in the `<video>`), Save clip into a temp folder, then follow a today strip thumbnail from the Camera view to its event. Runs in `pnpm test:e2e`.
- done when: `pnpm test:e2e` passes locally on Linux headless with the new test, and fails when the list, the player or Save clip breaks (shown by breaking each on purpose).

### M5.12 M4 carry-overs ✅ (#131, #135)
- after: M4.R
- docs: reviews/M4.md (open items), ux/pages/wall.md, ux/pages/camera.md
- files: src/main/streamd.ts, src/main/streamd.test.ts, src/core/backend.ts, src/renderer/src/features/camera/CameraView.tsx, src/renderer/src/features/wall/TileMenu.tsx, src/renderer/src/features/wall/CameraTile.tsx, src/renderer/src/features/wall/tileMenu.test.ts, src/renderer/src/components/ui/status.tsx, src/renderer/src/features/shell/Crumbs.tsx, src/renderer/src/features/shell/TopBar.tsx
- scope: `fakeSource` keeps `ptz=true` so the fake pans; floodlight cameras get the light tool on wall tiles; the status chip says "Missing connection details" where the tile does; drop the dead "later milestone" fallbacks in `CameraView.tsx`; `CAPABILITY_METHODS.ptz` tells the truth about the stream server; crumbs keep their room below 1100px; a control change waiting on the Wyze request budget shows "Waiting for Wyze…" rather than nothing.
- done when: tests for the fake pan reaching the demo position, the floodlight tool and its hidden case, the chip wording, the capability table, and the waiting hint; `ui:shot` of the topbar at 1000px and the floodlight tile.

### M5.R Review ✅
- owner: maintainer
- after: M5.1, M5.2, M5.3, M5.4, M5.5, M5.6, M5.7, M5.8, M5.9, M5.10, M5.11, M5.12

Carried from M5: the items M6 takes are named in its tasks (M6.1, M6.4, M6.7, M6.8, M6.11). The rest go to M7:
- Unverified on real cameras: Wyze event codes beyond 101, 102, 103 and 13; requests naming several cameras; `begin_time` units; what `file_list` type 3 is; the response to a bad signature (code 1005 is a placeholder). They need an events capture.
- Demo events claim lengths up to 46 s while the demo clips are 4 s, so Length and the clip disagree in demo mode.
- No mounted renderer test for marking events seen (the e2e covers it); the e2e cannot read the pan position, so the press-to-`camera.ptz.move` line is uncovered (#135).
- `pnpm ui:shot` cannot shoot the dev-only gallery (`#/dev/ui`) without a manual DEV build; add a `--dev` flag to `scripts/ui-shot.mjs`.
- Finding cameras on the LAN by MAC when Wyze keeps reporting a stale IP (Retry, #146, cannot fix that case).
- Still open from M4: Pan and tilt on real hardware unverified (K-command units and signs); drop the go2rtc fork when upstream ships PTZ (recheck in M6.6 and M6.9); e2e sign-out once slow after the camera checks. From M3: second-factor route and Wyze error codes unconfirmed live. From M2 and M1: only Backyard has a night clip; default theme Classic vs Gruvbox Hard.

## M6: Relay and WebRTC paths

Goal: a Wyze camera that plays in the Wyze app also plays in Cam UI when
the LAN cannot reach it (another subnet or VLAN, client isolation, a stale
IP, v4 firmware that blocks TUTK): it plays over Wyze's own WebRTC (KVS)
signaling, chosen by model or after five failed LAN tries, and the window,
the CLI and MCP all show which path and route a camera is on and why.
Night vision, status light, flip and the Wyze logo work on real cameras
where a public, non-AGPL source shows the camera-session command.
In: a read-only capture of the KVS signaling answer and the P2P fields per
model; the scope reworded to "no remote access service of our own"; a
brand-neutral `kvs:` source in `streamd` built from go2rtc's MIT Kinesis
client; Wyze `get-streams` in the Wyze client with the fake answering it;
the fallback rule and signaling refresh in the engine; settings over the
camera session (`streamd` route, commands, demo, then the Wyze K-command
map); a TUTK remote path spike and, if the maintainer chooses, the path
itself; path, route and reason on the Camera view, tiles and Settings; an
e2e run on the fake with a fake KVS peer; the M5 carry-overs that touch
this work.
Out: a remote access service, port forwarding or any server of our own;
Gwell models (Pan v4, OG) unless the capture shows them on KVS; Talk over
the WebRTC path; PTZ over KVS; LAN discovery by MAC; everything in M7.

Decided at M5.R (#145): remote paths through Wyze's own servers are in
scope. `get-streams` is signed first with M5's Android scheme; only if
Wyze refuses it, with the web app's public constants, learned from
wyzeapy's behaviour (GPL-3.0, read only), written fresh and cited as
public values. The maintainer runs the path capture once per model. M6.8
may close with the settings hidden and the search recorded. Lead
decisions (reversible at M6.R): KVS cameras connect only while viewed;
the Kinesis client is exported through the `pkkid/go2rtc` fork, not
ported; streamd stays on go2rtc v1.10.0 (master has no Wyze or TUTK
change) and takes master's unknown-track fix into the fork only if needed;
the internet-peer route is named `direct`; streamd accepts a loopback
`ws://` signaling URL only when the host passes a dev flag, which it does
only with `CAM_UI_FAKE_ORIGIN` set.

Preflight: M5 is merged into `main` (with #146, Retry with a fresh
lookup), and M3, M4 and M5's manual checks have run. Mid-run: as soon as
M6.1 merges, the lead gives the maintainer a worktree on `milestone/M6`
and asks them to run `pnpm wyze:capture --paths` once and the read-only
status check in `docs/m0-proof-of-concept.md` part C (`cam-ui run
stream.status` through `jq`: per model, state and `lastError.code` only),
noting which offline cameras play in the Wyze app and on which network.
The reviewed shapes are committed on `capture/wyze-paths` and land inside
M6.5 (M5 lesson: a capture commit lands with the story that updates the
fake). M6.5 waits on it; nothing else does. After M6.3 merges, the
maintainer chooses M6.9's scope. Agents never open a real stream, never
send an SDP offer to a real signaling channel, and never write to a real
camera.

Done when:
- `pnpm check` passes; every new or changed command (`camera.logo.set`,
  the settings commands on the session route, `stream.*`) has tests
  through `engine.execute` on demo, including `bad_params`,
  `not_supported` and `camera_offline`; the Wyze `get-streams` call is
  tested against `test/fake-wyze/`; streamd's `kvs:` source is tested
  against an in-test signaling server and camera peer.
- `pnpm dev:fake` plays a camera on the WebRTC path through the fake KVS
  peer, and a fake camera that fails TUTK five times moves to WebRTC with
  `reason: "fallback"`; a pinned camera never moves (`ui:shot` of the
  Camera view Details and a tile badge, light and dark).
- No signaling URL, KVS credential, client id or ICE credential reaches
  the renderer, IPC, MCP, the audit log, streamd's log or an error (scan
  test); the renderer's WebRTC leg stays loopback only.
- AGENTS.md, overview.md, security.md and stream-server.md say "no remote
  access service of our own" and describe the camera-side ICE leg.
- The capture shapes for `get-streams` are committed, the fake matches
  them (shapes test), and endpoints.md cites the capture for the host and
  signature that worked.
- Each Wyze setting on the session route cites a public non-AGPL source,
  or stays hidden with the search recorded in endpoints.md.
- The relay spike's recommendation and the maintainer's choice are in
  `docs/architecture/tutk-paths.md`; M6.9 is built or moved to M7.
- Manual checks list the WebRTC path, the fallback, each mapped setting,
  and the remote path if built, on the maintainer's real cameras.

Parallelism: 3 waves (4, 5, 3, R); critical path M6.1 > the maintainer's
capture > M6.5 > M6.12 > M6.R (M6.2 gates all of wave 2). Hotspots:
`src/core/model.ts`, `src/core/backend.ts`, `src/core/streams/protocol.ts`
and `docs/architecture/commands.md` (M6.2 owns; M6.4 and M6.7 small
edits), `docs/architecture/stream-server.md` (M6.2 owns; M6.4, M6.6 and
M6.7 each add their own section), `src/core/brands/wyze/sources.ts` (M6.5,
then M6.9), `streamd/wyze.go` and `streamd/ptz.go` (M6.4, then M6.9),
`streamd/go.mod`, `go.sum` and `PATCHES.md` (M6.6, then M6.9),
`test/fake-wyze/server.ts` and `fixtures.ts` (M6.5, then M6.12),
`src/main/streamd.ts` (M6.4, then M6.12), `scripts/e2e-smoke.mjs` and
`scripts/cam-ui-dev.mjs` (M6.11, then M6.12), `test/ui-shots/shots.ts`,
`package.json` (small edits by anyone). A story that adds a method to
`StreamServer` or `Backend` lists every wrapper and test double of it
(`logOnFirstUse`, `keepQuality`, demo streams, `noStreams`, the fake
stream server).

### M6.1 Path capture ✅ (#164)
- after: M5.R
- docs: wyze-api/captures.md, wyze-api/endpoints.md (Hosts, Streaming), open-questions.md (1, 2, 11), architecture/security.md, m0-proof-of-concept.md
- files: scripts/wyze-capture.mjs, scripts/wyze-capture.test.ts, docs/wyze-api/captures.md, docs/open-questions.md, docs/m0-proof-of-concept.md
- scope: A read-only `--paths` mode in the capture. (a) KVS signaling: once per camera model, ask Wyze for the WebRTC stream info as public clients describe it (`get-streams`, written fresh; wyzeapy is GPL-3.0, read for behaviour only): first M5's signed app-core form; only if Wyze refuses it, the web app's public constants (decided at M5.R); the mars host only if neither answers. Keep only key names, value types, small enums, the URL scheme and host suffix (`wss`, `*.kinesisvideo.<region>.amazonaws.com`), the count and schemes of ICE servers (`stun`, `turn`, `turns`), expiry fields and the online and power properties; never a URL, credential, client id, channel ARN or IP. No websocket is opened and no SDP is sent. (b) P2P fields per model from the list and `get_device_Info`: `p2p_type`, `dtls`, `main_device_dtls`, whether `public_ip` is present, `conn_state`, firmware. (c) Carried from M5: product model names out of file names and progress lines (index the models). Part C of `m0-proof-of-concept.md` gives the maintainer's steps.
- done when: tests run `--paths` against a stub server inside the test with planted signaling URLs, AWS query credentials, TURN usernames and passwords, client ids, MACs, IPs and names: none reaches the output; file names hold no model name; the script still refuses without a TTY or under CI. The lead then asks the maintainer for the run.

### M6.2 Path contract, scope wording and core types ✅ (#161)
- after: M5.R
- docs: AGENTS.md (Scope), architecture/overview.md, architecture/security.md, architecture/stream-server.md (Wyze paths, Fallback), architecture/data-model.md, architecture/backends.md, architecture/brands.md, architecture/commands.md (stream)
- files: AGENTS.md, docs/architecture/overview.md, docs/architecture/security.md, docs/architecture/stream-server.md, docs/architecture/data-model.md, docs/architecture/backends.md, docs/architecture/brands.md, docs/architecture/commands.md, docs/ux/pages/settings.md, src/core/model.ts, src/core/backend.ts, src/core/streams/protocol.ts, src/core/streams/client.test.ts, src/core/demo/fixtures.ts, src/renderer/src/features/settings/AboutSection.tsx, src/renderer/src/features/settings/AgentsSection.tsx
- scope: Small and first, so wave 2 fans out. "No cloud of our own, no telemetry, no remote access" becomes "no remote access service of our own" in AGENTS.md and overview.md, naming the paths through Wyze's own servers as in scope. security.md: the camera-side peer may use the ICE servers (STUN, TURN) the brand hands out for that camera, on the camera leg only; the renderer leg stays loopback only; signaling URLs, client ids and ICE credentials are secrets handled exactly as camera keys. stream-server.md: the `kvs:` source (brand-neutral; signaling URL wss only, client id, ICE servers, expiry; stdin only), lazy connect (dials on the first viewer, closes some seconds after the last), a new `lastError` code `expired`, the refresh loop (the engine sends a fresh source; a changed source redials), the fallback rule restated precisely (which codes count, what resets the count, Retry after #146, lasts until restart), and the route values. Types: `StreamStatus.route` gains `direct`; `Backend.streamSource?(camera, path)` (an optional on-demand fresh source for one camera and path, documented in backends.md); the protocol parser takes the new route and code. brands.md keeps `ngrok`, `pinggy` and `webtorrent` refused and says why `kvs:` differs (the brand's own service). Demo fixtures match the restated rule. The "M6" mentions meaning installers and updates (About, Agents, settings.md) become M7.
- done when: protocol tests accept the new route and code and reject unknown ones; `pnpm check` passes with the optional method unimplemented; a grep finds no unreworded "no remote access"; security.md names the camera leg and the new secrets; no "M6" left meaning installers or updates.

### M6.3 TUTK remote path spike ✅ (#163)
- after: M5.R
- docs: architecture/stream-server.md (Wyze paths), m0-proof-of-concept.md; go2rtc v1.10.0 `pkg/tutk/session0.go` (`connectRemote`), `pkg/tutk/dtls/conn_dtls.go` (`discovery`)
- files: docs/architecture/tutk-paths.md, docs/README.md
- scope: A written spike; no product code and no real camera. Compare (a) LAN search by broadcasting the UID on the local subnet (fixes stale IPs on the same subnet, not VLANs), (b) server-assisted P2P through the TUTK master servers as go2rtc's classic `pkg/tutk` does for Xiaomi on port 10001, ported to the DTLS stack Wyze uses, and (c) true relay through TUTK relay servers (no MIT or Unlicense description found while planning). For each: what go2rtc has, what public non-AGPL sources describe, the protocol work and fork patch it needs, what only a real camera can prove, and one maintainer runbook step that would prove it without an agent touching a camera. End with a recommendation and its size.
- done when: the doc is merged with a recommendation; the maintainer's choice is written into M6.9 (its scope, or "moved to M7").

### M6.4 Settings over the camera session: plumbing ✅ (#166)
- after: M6.2
- docs: architecture/stream-server.md (Pan and tilt), architecture/commands.md (camera), architecture/backends.md, reviews/M5.md (question 2)
- files: streamd/settings.go, streamd/settings_test.go, streamd/api.go, streamd/ptz.go, streamd/wyze.go, streamd/demo.go, streamd/demo_test.go, src/core/streams/client.ts, src/core/streams/client.test.ts, src/core/streams.ts, src/core/demo/streams.ts, src/main/streamd.ts, src/main/streamd.test.ts, src/core/commands/camera.ts, src/core/commands/camera.test.ts, src/core/model.ts (small: `logo`), src/core/backend.ts (small: the session route in `CAPABILITY_METHODS`), test/fake-streamd/server.ts, src/cli/format.ts, docs/architecture/stream-server.md (a Settings section), docs/architecture/commands.md (small)
- scope: streamd gains `POST /cameras/{id}/settings` (`{"name":"night_vision|status_light|flip|logo","value":...}`), answered only for a source whose query lists the setting (`settings=night_vision,flip`), so streamd never decides by brand: 204 sent, 409 `not_connected`, 501 not offered, 502 a failed write; nothing logged. The open-session holder M4.6 built for PTZ becomes shared by pan and settings. The frame builder is a per-setting table, empty for Wyze here (M6.8 fills it). A demo source keeps the values as it keeps its virtual pan position. `StreamServer.setting?()` through every wrapper. `camera.night_vision.set`, `.status_light.set` and `.flip.set` go to `ctx.streams.setting` when the backend marks that capability's route as the session; `camera.logo.set` (write, needs `logo`) joins the catalogue.
- done when: Go tests cover each body shape, 400 for a bad one, 501 for a setting the source does not list, 409 while not connected, the demo value surviving a restart, and nothing in the logs; tests through `engine.execute` on demo cover each setting on the session route plus `camera.logo.set` (`bad_params`, `not_supported`, `camera_offline`); the wrappers and the fake stream server pass it on (test); the CLI format is tested.

### M6.5 Wyze WebRTC sources ✅ (#175)
- after: M6.1 (and the maintainer's capture commit), M6.2
- docs: wyze-api/endpoints.md (Hosts, Streaming), wyze-api/captures.md, architecture/wyze-client.md, architecture/security.md, architecture/brands.md
- files: src/core/brands/wyze/kvs.ts, src/core/brands/wyze/kvs.test.ts, src/core/brands/wyze/sources.ts, src/core/brands/wyze/sources.test.ts, src/core/brands/wyze/models.ts, src/core/brands/wyze/models.test.ts, src/core/brands/wyze/backend.ts, src/core/brands/wyze/signing.ts, src/core/brands/wyze/signing.test.ts, test/fixtures/wyze/ (the capture commit), test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, test/fake-wyze/shapes.test.ts, test/fake-wyze/README.md, docs/wyze-api/endpoints.md, docs/architecture/wyze-client.md
- scope: The Wyze backend's `streamSource(camera, "webrtc")` asks Wyze for the camera's stream info with the host and signature the capture proved, and maps the answer to a `kvs:` source: a query, inside the limiter, single-flight per camera, never kept past its expiry, never logged. Offline or off in the answer is `camera_offline`; a refusal is `brand_error`. `models.ts` offers `["tutk", "webrtc"]` for TUTK models the capture shows answering, and prefers `webrtc` only for models the capture or a named public report shows on KVS; Gwell models stay `null` without evidence. `sourceUrl` adds `settings=` from the controls whose route is the session (from `properties.ts`), as it adds `ptz=true` today. The fake answers the captured shape, pointing at a loopback signaling URL.
- done when: tests against the fake cover success, offline, off, a refusal, an expired answer asked again, the shared budget, and the shapes test; a scan finds no URL, client id or ICE credential in any result, log or error; endpoints.md marks the endpoint checked with the capture date and settles the mars host row.

### M6.6 KVS WebRTC source in streamd ✅ (#169)
- after: M6.2
- docs: architecture/stream-server.md (Sources, the `kvs:` source), architecture/security.md, streamd/PATCHES.md; go2rtc v1.10.0 `internal/webrtc/kinesis.go` (MIT)
- files: streamd/kvs.go, streamd/kvs_test.go, streamd/webrtc.go, streamd/sources.go, streamd/sources_test.go, streamd/status.go, streamd/status_test.go, streamd/go.mod, streamd/go.sum, streamd/PATCHES.md, THIRD_PARTY_NOTICES.md
- scope: `kvs:` on the allowlist, checked on arrival (wss only, an AWS Kinesis host suffix, a client id, ICE servers parsed, an expiry; anything else leaves the camera `unsupported`); a loopback `ws://` URL only under the host's dev flag. Lazy connect on the first viewer, close after the last; a recvonly offer (H.264, audio), trickle ICE, only the source's ICE servers; `route` from the selected candidate pair; frames into the same receiver and WebRTC path as `wyze:`. Codes: `timeout`, `auth` (signaling refused), `expired`, `unsupported` (no H.264), `stream_error`. No URL, candidate or ICE credential is ever logged (candidates carry public IPs). Built on go2rtc's Kinesis client exported in the `pkkid/go2rtc` fork (`pkg/webrtc/kinesis`), offered upstream, listed in PATCHES.md; take master's unknown-track fix in `pkg/webrtc/conn.go` into the fork only if renegotiation needs it.
- done when: Go tests with an in-test signaling websocket and a pion peer as the camera sending a demo clip see `live`, the route, viewers, lazy start and stop, `expired`, a refused signaling mapped to `auth`, a non-wss or foreign-host URL refused (and loopback refused without the dev flag), and no secret in the logs; `go test ./...` passes; PATCHES.md and THIRD_PARTY_NOTICES.md are current.

### M6.7 Fallback and signaling refresh in the engine ✅ (#167)
- after: M6.2
- docs: architecture/stream-server.md (Fallback, Stale IPs, process contract), reviews/M5.md (carried: streamd confirms lists by ids only)
- files: src/core/session.ts, src/core/session.test.ts, src/core/streams/process.ts, src/core/streams/process.test.ts, src/core/streams/protocol.ts (small), src/core/commands/stream.ts, src/core/commands/stream.test.ts, src/core/demo/backend.ts (small), streamd/stdin.go, streamd/logging.go, streamd/main_test.go, docs/architecture/stream-server.md (small)
- scope: Per camera, count consecutive TUTK failures in the run (`timeout`, `auth`, DTLS); `live` resets it. At five, a camera that offers `webrtc` and is not pinned gets `backend.streamSource(camera, "webrtc")`, and the list is resent with that source and `reason: "fallback"` until the app restarts; the DHCP hint and auth re-import still run first. A `kvs:` camera reporting `expired`, or asked to connect with an old source, gets one fresh source (single-flight, inside the Wyze budget). `stream.restart` (Retry, #146) on a fallen-back camera refreshes the signaling and stays on WebRTC. Carried from M5: the `cameras` stdin message gets a sequence number that streamd echoes in its log line, so the engine knows the new sources are applied, not only the ids.
- done when: tests with a stub stream server and backend show four failures do not move the camera, the fifth does, a `live` between failures resets the count, a pinned camera never moves, a camera without `webrtc` keeps the DHCP hint, `expired` gets exactly one fresh source, the budget holds, and `stream.status` reports `reason: "fallback"`; the echoed sequence is tested in Go and in the client.

### M6.8 Wyze settings over the session ✅ (#177)
- after: M6.4, M6.5
- docs: wyze-api/endpoints.md (property ids), open-questions.md (5), reviews/M5.md (question 2)
- files: streamd/wyzesettings.go, streamd/wyzesettings_test.go, src/core/brands/wyze/properties.ts, src/core/brands/wyze/properties.test.ts, src/core/brands/wyze/controls.ts, src/core/brands/wyze/controls.test.ts, docs/wyze-api/endpoints.md, docs/open-questions.md
- scope: Fill M6.4's frame table for night vision, status light, flip and the logo, per model, only where a public non-AGPL source shows the K-command and its payload, cited beside it. While planning none was found: go2rtc has no settings K-commands; kroo/wyzecam (MIT) has only reads (K10620 night mode, K10640 spotlight); wyze-sdk has none; wyzeapy (GPL-3.0) and docker-wyze-bridge (AGPL) are read-only references. Read back state through K10020 or K10620 where an MIT description makes the reply parseable; otherwise the setting reads `null`. `properties.ts` marks those controls' route as the session, so the capability is granted only from a map entry. If no source is found by the time wave 3 starts, the story closes with the search recorded in endpoints.md and the controls hidden (decided at M5.R).
- done when: Go tests show the exact frame bytes per mapped setting against a stub session; core tests grant only mapped controls; endpoints.md lists each id with its source, or the search; MANUAL lines cover each mapped write.

### M6.9 TUTK remote path: LAN search ✅ (#174)
- after: M6.3, M6.4, M6.5, M6.6
- decided: option a of tutk-paths.md, LAN search by UID broadcast (maintainer, after M6.3 #163). Option b moves to M7, only if the capture shows a TUTK model that plays remotely in the Wyze app but has no `get-streams` answer; c is not planned.
- docs: architecture/tutk-paths.md, architecture/stream-server.md
- files: streamd/wyze.go, streamd/wyze_test.go, streamd/go.mod, streamd/go.sum, streamd/PATCHES.md, docs/architecture/stream-server.md (small)
- scope: A fork patch in `pkkid/go2rtc` (listed in PATCHES.md, not yet offered upstream) adds a search mode to go2rtc's DTLS dial: IOTC framing only, the stage 1 discovery with the auth key field empty sent to the directed broadcast address of each up IPv4 interface on port 32761; answers from inside those subnets are candidates that only the DTLS handshake authenticates. `streamd/wyze.go` searches once after unicast discovery times out; a found camera plays with `route: "lan"` and keeps its found address until the source changes. No address or UID is logged.
- done when: Go tests with a stub camera on loopback and an injectable broadcast target (never a real interface) cover a found camera, a failed handshake skipped for the next candidate, answers from outside the subnet or naming another UID ignored, and the empty auth key field; streamd tests cover a search after a timeout, redials to the found address, a failed search reporting `timeout`, no search after `auth`, and no address, UID or key in the logs; MANUAL lines cover a camera whose Wyze-reported IP is stale on the same subnet playing after a search, the camera answering with the auth key field empty, and the handshake after a search.

### M6.10 Paths in the window ✅ (#165)
- after: M6.2, M6.4
- docs: ux/pages/camera.md (Details, control bar), ux/pages/wall.md (badge), mockups/02-camera.html, design/design-system.md
- files: src/renderer/src/features/camera/DetailsSection.tsx, src/renderer/src/features/camera/ControlBar.tsx, src/renderer/src/features/camera/ControlsSection.tsx, src/renderer/src/features/camera/controls.test.ts, src/renderer/src/features/camera/camera.test.ts, src/renderer/src/features/wall/cameraState.ts, src/renderer/src/features/wall/cameraState.test.ts, src/renderer/src/features/settings/CamerasSection.tsx, src/renderer/src/features/settings/logic.ts, src/renderer/src/components/ui/status.tsx, test/ui-shots/shots.ts, docs/ux/pages/camera.md, docs/ux/pages/wall.md
- scope: People's names for each path and route ("LAN", "Wyze cloud", "Relay", "Direct"), the badge ("HD · Cloud"), and Details showing path, route and reason ("Switched to Wyze cloud after 5 failed LAN tries; LAN again after a restart"). The offline state from #146 gains **Try Wyze cloud** (a `stream.path.set` pin, a write) where the camera offers it. The Settings path choice lists the offered paths, with a note that the cloud path goes through the internet. A Logo switch joins Controls when the camera has `logo`.
- done when: component tests on demo cover each label, the fallback reason, Try Wyze cloud and its hidden case, the path choice, and the Logo switch and its hidden case; `ui:shot` of Details, a tile badge and the offline state, light and dark.

### M6.11 M5 carry-overs ✅ (#162)
- after: M5.R
- docs: reviews/M5.md (Carried from M5), testing.md, architecture/security.md (audit)
- files: scripts/cam-ui-dev.mjs, scripts/e2e-smoke.mjs, scripts/cam-ui-dev.test.ts, src/core/audit.ts, src/core/audit.test.ts
- scope: Dev scripts refuse any `--fake` flow without `CAM_UI_FAKE_ORIGIN` (M5's near miss). The audit's redaction also matches by value shape (source URLs, `kvs:` and `wyze://` sources, AWS signed queries, TURN credentials), not only by field name, since M6 adds new secret shapes.
- done when: tests show a `--fake` run without the origin exits before any request, and planted secret-shaped values in any field are redacted in the audit.

### M6.12 Paths end to end on the fake ✅ (#178)
- after: M6.5, M6.6, M6.7, M6.10, M6.11
- docs: testing.md (main and streamd together)
- files: streamd/cmd/fake-kvs/main.go, streamd/cmd/fake-kvs/main_test.go, test/e2e/paths-fake.test.ts, test/fake-wyze/server.ts, test/fake-wyze/fixtures.ts, src/main/streamd.ts, scripts/e2e-smoke.mjs, scripts/cam-ui-dev.mjs, docs/testing.md
- scope: A fake KVS peer, a Go helper never shipped (`pnpm streamd` builds only the main package): a KVS-shaped signaling websocket on 127.0.0.1 and a pion peer playing a demo clip. The fake Wyze points `get-streams` at it and marks one TUTK camera unreachable; `fakeSource` leaves `kvs:` sources alone; the host passes streamd's dev flag only with `CAM_UI_FAKE_ORIGIN` set. The e2e signs in, sees a WebRTC-path camera play (decoded frames), watches the unreachable camera fall back after five tries with the reason shown, and checks a pinned camera stays put.
- done when: `pnpm test:e2e` passes locally on Linux headless with the new test, and fails when signaling, the fallback count or the reason breaks (shown by breaking each on purpose).

### M6.R Review ✅
- owner: maintainer
- after: M6.1, M6.2, M6.3, M6.4, M6.5, M6.6, M6.7, M6.8, M6.9, M6.10, M6.11, M6.12

Carried from M6 (to M7 unless a later plan says otherwise):
- Unverified on real cameras: the `get-streams` answer for an offline camera; how long the TURN credentials last; whether firmware answers a LAN search with the auth key field empty (see the Manual checks in reviews/M6.md).
- Preflight for M7 (decided at M6.R): the manual checks in reviews/M3.md to M6.md have run before M7 starts.
- Floodlight lamp: a public note says `P1056` does not switch the HL_CFL2 lamp from the cloud; the mapping stays, marked unverified in endpoints.md, until an HL_CFL2 owner captures it (decided at M6.R).
- Night vision, status light, flip and the logo stay hidden on Wyze: no public non-AGPL source for their camera commands (#177). Recheck if one appears; a mapped entry also needs the Wyze backend's `sessionSettings`.
- TUTK master servers (option b in tutk-paths.md): only if a capture shows a TUTK model that plays remotely in the Wyze app but has no `get-streams` answer. CC51 framing is not searched.
- The go2rtc fork branches `cam-ui/ptz`, `cam-ui/kvs` and `cam-ui/lan-search` stay a fork, not offered upstream (decided at M6.R); recheck when moving off go2rtc v1.10.0.
- WebRTC path: audio is received and dropped; a viewer's keyframe request is not passed to the camera.
- The main process's IPC guard checks field names only; a check by value shape, as the audit does since #162, would be extra safety (#179).
- The Try Wyze cloud click handler is copied in `TileState.tsx` and `ControlBar.tsx`; share one.
- The demo's `all_live` scenario resets path and reason after a fallback but not the route.
- `test/fake-wyze/README.md` does not document the fake's `unreachable` and `signalingOrigin` options (#178). The paths e2e can miscount by one if an unrequested redial fails at the same moment as the deciding failure (#178).
- `cam-ui login` does not trim values from the environment (a secrets file with Windows line endings would fail sign-in).
- Windows CI timing flakes seen once each: `src/core/streams/client.test.ts` "resends the camera list when cameras change" and a 5 s demo test in `src/main/streamd.test.ts`; fix if they recur.
- Wyze reads shared in flight (#180) are not cleared on sign-out, like the settings cache; `get_object_list` is not shared yet, which would give the Camera view e2e more budget headroom.
- If a TUTK remote route is ever built, "LAN, relay" in Details may need new words.

## M7: Wyze streaming reliability, polish and release

Begin with the [Wyze streaming workstream](wyze-streaming.md). Its release gates precede packaging and beta rollout. The earlier manual review remains a gate for the beta.

Goal: full screen wall, settings complete, installers, website, first
public beta.

**Carried from M8 for M7.R and release polish**

- Keep the [release measurements](wyze-streaming.md#release-measurements)
  open, including first presented frame, load and resource figures, 100
  switches, the eight-hour soak, packaged playback and privacy on all
  three platforms. Reconcile [M6's unchecked list](reviews/M6.md#manual-checks)
  and the M3 to M5 checks it references with current fallback and recovery.
- Repeat the [playback and audio checks](wyze-streaming.md#hardware-boundary)
  on approved equipment. Check real focus loss, microphone release, native
  controls, keyboard and screen reader feedback, theme contrast and whether
  the desktop decoder can be identified during fallback. Keep decoding automatic.
- Qualify delivery, recording and owner versus shared scope for the two
  existing switches, starting with v3/v4. Narrow the Notifications warning
  about who stops receiving alerts until that scope is known. Keep Outdoor
  v2 motion hidden pending separate evidence.
- Align the CLI, MCP and wall messages for power, siren and restart with
  the Camera panel. Say that the action was requested until its physical
  result is observable.

## M8: Per-camera settings

M8 started on December 11, 2026 under [#182](https://github.com/pkkid/cam-ui/issues/182).
The maintainer approved M7 commit [`ecc1ca6`](https://github.com/pkkid/cam-ui/commit/ecc1ca6dae9765bb6db342493ae1fa7ff1eba0b7)
as the baseline for `milestone/M8`. M7.R remains open.

Keep live video, listening and Talk running while people change settings
and check what the camera accepted. The [story checklist](camera-settings.md#stories-and-dependencies)
tracks dependencies, file ownership and acceptance for each issue.

| Stage | Issues |
| --- | --- |
| [Foundations and first usable release](camera-settings.md#foundations-and-first-usable-release) | [M8.1](https://github.com/pkkid/cam-ui/issues/183), [M8.2](https://github.com/pkkid/cam-ui/issues/184), [M8.3](https://github.com/pkkid/cam-ui/issues/185), [M8.4](https://github.com/pkkid/cam-ui/issues/186), [M8.5](https://github.com/pkkid/cam-ui/issues/187), [M8.6](https://github.com/pkkid/cam-ui/issues/188), [M8.7](https://github.com/pkkid/cam-ui/issues/189), [M8.8](https://github.com/pkkid/cam-ui/issues/190) |
| [Feature stories](camera-settings.md#feature-stories) | [M8.9](https://github.com/pkkid/cam-ui/issues/191), [M8.10](https://github.com/pkkid/cam-ui/issues/192), [M8.11](https://github.com/pkkid/cam-ui/issues/193), [M8.12](https://github.com/pkkid/cam-ui/issues/194), [M8.13](https://github.com/pkkid/cam-ui/issues/195), [M8.14](https://github.com/pkkid/cam-ui/issues/196), [M8.15](https://github.com/pkkid/cam-ui/issues/197), [M8.16](https://github.com/pkkid/cam-ui/issues/198), [M8.17](https://github.com/pkkid/cam-ui/issues/199), [M8.18](https://github.com/pkkid/cam-ui/issues/200), [M8.19](https://github.com/pkkid/cam-ui/issues/201) |
| [Integration and review](camera-settings.md#integration-and-review) | [M8.20](https://github.com/pkkid/cam-ui/issues/202), [M8.R](https://github.com/pkkid/cam-ui/issues/203) |

### M8.R Review ✅

The [review](reviews/M8.md) is prepared. [#203](https://github.com/pkkid/cam-ui/issues/203)
and the parent remain In Progress until the maintainer merges the milestone
PR into `main`. No release is authorized.

### Unassigned follow-up

Carried from M8 outside the milestone. The [device evidence issues](https://github.com/pkkid/cam-ui/issues?q=is%3Aissue%20in%3Abody%20%22Blocked%20on%20device%20evidence%22)
remain Todo while blocked on evidence. The [manual checks](reviews/M8.md#manual-checks)
give owners, model limits, expected results and risks. Require a permitted
route, firmware and role evidence, separate read and write proof, fresh
readback and negative tests for each combination before enabling it.

- **Lighting** (#225, #226). Keep Cam v4 spotlight and Floodlight v2
  output withheld. This supersedes M6's provisional floodlight decision.
  Verify visible output, levels, modes, overrides, each trigger and ambient
  light separately.
- **Detection** (#227 to #234). Verify grid encoding, rotation, pose,
  portrait and PIR behavior by family. Verify the two scales, tagging,
  silent sound selection and confirmed warning independently.
- **Events and alerts** (#235, #236). Establish separate recording and
  delivery rules, eligibility, trigger and schedule interactions, active
  summaries and independent smoke and CO recognition.
- **microSD** (#237, #238). Prove status, units, card identity, power limits
  and footage in each mode. Keep format separate and disabled without a safe
  same-card, permission, interruption and completion check.
- **Image and audio** (#239 to #242). Confirm each night mode, threshold,
  IR choice, indicator, rotation, overlay and recorded sound independently.
  Fix the [image evidence link](wyze-api/settings-session.md#image-and-recorded-sound-m815)
  in the support matrix when updating it.
- **Pan, doorbells and clock** (#243 to #245). Check travel, tracking,
  speed, Home versus reset, waypoints, scan and zone retention. Prove
  installed chimes separately from press alerts and phone calls. Establish
  time source, offsets, drift and a verified sync result.
- **Integration process.** Add shared registration and catalogue files
  to the Milestone runs checklist. Test both sides of each conflict
  resolution and verify CI on the resulting head.
