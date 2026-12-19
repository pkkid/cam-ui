# Cam UI

> **Project board:** story issues live on
> [github.com/users/pkkid/projects/7](https://github.com/users/pkkid/projects/7).
> Every story is a GitHub issue in `pkkid/cam-ui` added to this board.

Cam UI is an Electron desktop app that shows every Wyze camera on one
screen. It is a sibling of Mesh UI (`~/Projects/mesh-ui`) and inherits its
architecture, UX rules and design system; its look follows T3 Code
(`~/Sources/t3code`): quiet surfaces, a custom titlebar, role-based theme
palettes. Unlike Mesh UI there is **no sidebar**: a topbar plus full-window
views.

**Docs:** this file holds the short rules. The detail lives in
[docs/](docs/README.md): architecture, the command catalogue
(`docs/architecture/commands.md`, the source of truth for command ids), the
stream server, security, testing, the design system, one UX doc per view,
and the Wyze API reference. The approved screens are `docs/mockups/`. Read
the relevant docs before building a feature, and update them in the same
change when behaviour or a command changes. When a doc says "as Mesh UI",
read the matching Mesh UI doc or code and port it rather than inventing.

**Status:** M1 to M6 are built: demo mode, the stream server, Wyze sign-in
and live cameras over the LAN, the Camera view and controls, Events, and
Wyze's WebRTC (cloud) path with the five-failure fallback. Next is M7,
polish and release. The plan is `docs/roadmap.md`.

## Scope

- Wyze cameras, fully supported (doorbells and floodlights included).
  Other brands only as contributed backends that go2rtc can stream, each
  with an owner who has the hardware: `docs/architecture/brands.md`.
- Cameras only. No locks, plugs,
  bulbs, sensors or other Wyze devices.
- No camera setup or onboarding; the Wyze app does that.
- No Cam Plus or Cam Unlimited features beyond showing what the API returns
  for the account. No upsells or lock badges.
- No cloud of our own, no telemetry, no remote access service of our own.
  Paths through the brand's own servers (Wyze's WebRTC signaling, its TURN
  and TUTK relays) are in scope; tunnels, port forwarding and servers we
  run are not.

## Stack

- Electron, built with electron-vite. React 19 + TypeScript (strict) in the
  renderer. Tailwind CSS v4 with semantic tokens in
  `src/renderer/src/index.css`. `@base-ui/react`, `class-variance-authority`,
  `tailwind-merge`, `lucide-react`. All as Mesh UI.
- Go for the stream server only (`streamd/`, its own module), built on
  go2rtc's packages.
- pnpm for packages. Do not add npm or yarn lockfiles.

## Licensing

- Cam UI is MIT.
- go2rtc is MIT: import it, keep its notice in `THIRD_PARTY_NOTICES.md` and
  About.
- **Never copy, translate or vendor AGPL code**, including
  `docker-wyze-bridge`. Reading it to learn how Wyze behaves is fine; write
  the implementation fresh.

## Architecture: everything is a command

Every action is a command in one registry; the window, the `cam-ui` CLI and
its MCP server are thin surfaces over the same `engine.execute`. Anything a
person can do in the window, a script or an AI agent can do headless.

```text
surfaces   renderer (React UI) · cli (cam-ui) · mcp (inside the CLI)
host       main (Electron: window, IPC, keychain, stream server process) · cli
engine     src/core: command registry, execute, session, backends, streams client
backends   brands/wyze (cloud API) · other brands · demo   +   streamd (Go, 127.0.0.1)
```

- `src/core/` is plain TypeScript for Node: no Electron, React or DOM
  imports. A layer only imports from layers below it.
- **Command spec** (`src/core/commands/<area>.ts`): `id` (dotted lowercase,
  `camera.restart`, `camera.night_vision.set`), `label`, `params` (zod;
  also the JSON Schema for CLI and MCP), `effect`, `needs` (the camera
  capability it requires), `run(ctx, params)` returning plain model data,
  never a raw brand response. Full spec:
  `docs/architecture/commands.md`.
- **Effects** (the test for cameras): `query` reads only (snapshots and
  clips included). `write` changes something reversible while every camera
  keeps watching and nobody nearby is disturbed. `disruptive` stops a camera
  watching or alerting, or disturbs people near it, but can be reversed
  (turn off, restart, firmware update, sound siren). `destructive` cannot be
  undone from the app (format SD card, delete events). In order: keeps
  watching, disturbs nobody and reversible, `write`; cannot be undone,
  `destructive`; otherwise `disruptive`.
- **Confirmation.** `disruptive` and `destructive` commands fail with
  `needs_confirm` unless params include `"confirm": true`. The UI confirms
  first, the CLI needs `--confirm`, MCP agents pass it explicitly. Writes
  that only sometimes reduce monitoring (motion detection off) stay `write`
  with `confirmWhen`.
- `engine.execute(id, params)` is the only way state changes, Wyze is called
  or a camera is touched. It never throws to a surface; it returns
  `{ ok, result }` or `{ ok: false, error: { code, message } }`.
- **The UI is thin.** The renderer never builds Wyze requests, holds tokens
  or keys, or talks to the stream server directly. Video signaling goes
  through `stream.connect` over IPC. Pure view state (layout, group, mute,
  theme) stays in the renderer and is not a command.
- **Backends.** One per brand in `src/core/brands/<brand>/` (`wyze` today)
  and `demo` (in-memory fixtures that apply writes, with looping demo clips
  for video). Every command works in demo mode.
- **No brand checks outside the brand.** Core, commands, streamd and the
  renderer ask what a camera can do (its `capabilities`), never which brand
  it is. Unsupported means `not_supported` and a hidden control.

## Stream server rules (`streamd/`)

- Built from go2rtc's `pkg/wyze`, `pkg/tutk`, `pkg/webrtc` and codecs,
  pinned to a release. Patches not upstream yet are a `replace` to a fork,
  listed in `streamd/PATCHES.md`.
- Listens on `127.0.0.1` only, random port, bearer token on every request.
- Camera keys arrive on stdin only: never argv, env, files or logs.
- Exits when its parent process dies. Never transcodes.
- Contract and API: `docs/architecture/stream-server.md`.

## Wyze client rules (`src/core/brands/wyze/`)

- The single Wyze HTTP client; nothing else calls Wyze.
- Sign-in needs email, password, Key ID and API Key, sometimes a second
  factor. The password is never stored. A failed sign-in is never retried
  automatically.
- Refresh the access token once on its expiry code and replay; refreshes
  are single-flight.
- Stay under about 30 requests a minute; on rate limits honour the reset
  time. Retry only `query` requests.

## Security

Wyze tokens control the account, and camera keys open a live view into
someone's home. All of this must hold on macOS, Windows and Linux:

- Tokens, the API key and camera keys live only in the engine's process
  (and camera keys in the stream server's memory). No command returns them;
  they never cross IPC, MCP, logs or errors.
- Only the host `SecretStore` persists them, only with a real OS keychain
  (Linux `basic_text` does not count), never in plaintext.
- CLI and MCP access levels (Off, Read only, Changes, Full access) as Mesh
  UI, set only in the window. **Allow camera images** (off by default) gates
  `camera.snapshot`, `event.clip.save` and thumbnails on the CLI and MCP.
- The window lockdown from Mesh UI (`web-contents-created`) stays: no
  off-app navigation, popups or webviews; the only permission ever granted
  is the microphone, while Talk is held.
- Nothing writes pictures to disk except an explicit snapshot or saved
  clip.

## Design and theming

The full rules are in `docs/design/design-system.md` (which defers to Mesh
UI's for anything it does not restate). The short version:

- Semantic Tailwind tokens only, never literal colours. Colour is for chart
  series and status only.
- Themes exactly as Mesh UI (ported code: `themePalettes.ts`,
  `vscodeTheme.ts`, `themeLibrary.ts`, `themes.ts`, the theme editor).
- Reuse primitives in `components/ui/`, ported from Mesh UI (which ports
  them from T3 Code).
- Dense UI: 14px base, `text-xs` and `text-2xs` metadata, 8px control
  radius, 12px card and tile radius.
- Wall and Camera use the full window; Events and Settings use the 1000px
  content column. No other view opts out.
- Over video, labels and tools use the one `videoChip` surface, never a
  gradient scrim.
- The topbar is the window titlebar (`drag-region`); controls in it are
  `no-drag`. Respect `--titlebar-inset-left/right`.
- Settings section and row titles are plain text so the palette's Places
  can index them.
- No emdashes in docs or UI copy.

## Working rules

- Run `pnpm check` (typecheck, test, build) before calling work done.
  Testing is local-first; CI runs only a light smoke and releases.
- Check behaviour headless first (`cam-ui run --demo ...`); the window is
  for checking looks.
- Never start a visible window on the maintainer's machine unless asked.
  UI checks and screenshots run headless with demo data.
- **Show visual changes inline in chat**, as Mesh UI's AGENTS.md describes:
  `pnpm ui:shot` in Gruvbox Hard dark, cropped to the change, PNGs in the
  session scratchpad, one Markdown image per shot with its absolute path.
- Keep changes small and the model simple.
- Do not commit secrets, tokens, keys or real data (camera names, MACs, IPs,
  pictures).

## Testing: read, never change, never look

The maintainer's cameras are real and watch a real home.

- **Read-only metadata checks are allowed** (`camera.list`, `camera.get`,
  `stream.status`, `event.list`): a few sequential calls, no loops, output
  through `jq` so only shapes, counts and booleans show.
- **No pictures:** never run `camera.snapshot`, event thumbnails or clips
  against real cameras, never open a real stream in a window, never
  screenshot one.
- **Never a `write`, `disruptive` or `destructive` command on real
  cameras**, on any surface, even with `confirm`.
- Everything else runs in the sandbox: the demo backend, the fake Wyze
  server (`test/fake-wyze/`), demo clips, a throwaway user data dir.
- Every command has a test through `engine.execute` on the demo backend,
  including `bad_params`, `needs_confirm` and `not_supported`.
- Fixtures are invented. Use automated tests only for PRs, milestone reviews
  and releases. Skip any manual test steps or checklists in shared templates
  and skills. Document hardware limits without assigning tests to the
  maintainer. Keep unverified new capabilities disabled. See `docs/testing.md`.

## Milestone runs

As Mesh UI: milestones in `docs/roadmap.md`, each with a parent issue and
story sub-issues in `pkkid/cam-ui`, story PRs into `milestone/M<n>`, a
review in `docs/reviews/M<n>.md` with automated test results. The parent
issue and every story are added to the
[project board](https://github.com/users/pkkid/projects/7) (from M2 on; M1
ran without it), and the lead keeps each item's board Status current. Only plan a
milestone when the maintainer asks. Never merge a milestone PR into `main`;
the maintainer does.
