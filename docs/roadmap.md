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
| M1 | Skeleton: run the app, CLI and MCP in demo mode and see the wall of demo cameras, with themes, the palette and Settings basics | in review ([milestone](https://github.com/pkkid/cam-ui/milestone/1)) |
| M2 | Stream server: `streamd` built from go2rtc's packages, demo clips over WebRTC into real wall tiles, `stream.*` commands, packaging for every target | |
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
