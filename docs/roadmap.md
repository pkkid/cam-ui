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
| M3 | Wyze sign-in and live cameras: Wyze client, sign-in with API key and second factor, `camera.import`, keys in the `SecretStore`, `wyze://` streams over the LAN, the wall on real cameras (manual checks) | |
| M4 | Camera view and controls: Camera view, settings and actions with confirms, pan and tilt, snapshots | |
| M5 | Events: event list, clips, the today strip, Events view | |
| M6 | Polish and release: full screen wall, settings complete, installers, website, first public beta | |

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
signing and auto-update (M6).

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

Not planned yet; run `milestone-plan M3` when the maintainer asks.

Carried from M2:
- Quality resend caveat: a resent camera list carries the saved quality and can undo the wall's size-based choice until the next poll. Keep unsaved per-camera quality in the engine and send it in the list.
- The host should pass `--clips <dir>` to `streamd` (`demoClipsDir()` in `src/main/streamd.ts`) instead of relying on the binary-relative lookup.
- `src/core/streams/process.test.ts` "starts the server, reads the ready line" failed once on Windows CI; harden it.
- Demo fixtures describe HD as 1080p/20 fps in the simulated fallback while the clips are 720p/15 fps; align them.
- Only Backyard has a night clip; night vision on another demo camera has no night video.
- M2 manual checks on real cameras (Stream path, real wall, quality resend) run once M3 can sign in.
- From M1, still open: default theme Classic vs Gruvbox Hard.
