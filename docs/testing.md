# Testing

Local-first and fast, as in Mesh UI: `pnpm check` (typecheck, test, `go vet`
and `go test ./...` in `streamd/` via `pnpm streamd:test`, build) before
calling work done; it needs Go installed. GitHub Actions only runs a light cross-platform
smoke on PRs and the release builds.

## The sandbox rule

The maintainer's cameras are real and watch a real home. Agents may read,
never change, and never look.

- **Read-only checks are allowed:** `query` commands that return metadata
  (`camera.list`, `camera.get`, `stream.status`, `event.list`), a few
  sequential calls, no polling loops, honouring `rate_limited`. Pipe output
  through `jq` so only shapes, counts and booleans reach the terminal.
- **No pictures.** Agents never run `camera.snapshot`, `event.get`
  thumbnails or `event.clip.save` against real cameras, never open a real
  stream in a window, and never screenshot one. "Allow camera images" stays
  off on the maintainer's machine unless they turn it on themselves.
- **Never a `write`, `disruptive` or `destructive` command on real
  cameras**, on any surface, even with `confirm`. No siren, no power, no
  settings.
- **How a CLI reaches the real session:** as Mesh UI, point the dev
  launcher at the app's config dir for one read-only command
  (`CAM_UI_USER_DATA_DIR=~/.config/cam-ui pnpm -s cam-ui run camera.list
  --format json | jq 'length'`). Never open, copy or decrypt
  `session.json`. If not signed in, record it and stop.
- **Everything else is sandboxed:** tests, screenshots and every window an
  agent starts use a throwaway user data dir and demo or fake data, and run
  headless (never on the maintainer's display).

## Guards and helpers

- `test/setup.ts` runs before every test file and makes `fetch` throw for
  any Wyze host (`wyze.com`, `wyzecam.com` and their subdomains) before a
  request is sent. Local requests to the fake server pass through.
- `src/core/commands/testkit.ts` runs a command through `engine.execute`
  on a fresh demo engine (`demoEngine`, `run`, `runOk`, `runErr`), so
  command tests go through the same validation, `needs`, confirm and error
  mapping as the surfaces. Test-only specs go in its `commands` option.
  Its demo backend and demo stream server share one world, so a write shows
  in stream status. Pass `backend: createDemoBackend({ clock, scenario })`
  for a fixed clock or another demo scenario.
- `src/core/demo/backend.test.ts` keeps the fixtures honest: each camera's
  capabilities match the methods it uses (`not_supported` without them),
  settings are `null` exactly when the capability is missing, cameras and
  stream status agree in every scenario, and ids, addresses and the account
  are invented.

## Layers

| Layer | Tests |
| --- | --- |
| Commands | Every command through `engine.execute` on the demo backend, with its `bad_params`, `needs_confirm`, `not_supported` and `access_denied` cases |
| Wyze client | Against `test/fake-wyze/`: sign-in, second factor, refresh, rate limits, property writes, events, error mapping |
| Stream server | Go tests in `streamd/`: the stdin protocol, the HTTP API and its token, loopback-only binding, demo clip looping. Protocol code is go2rtc's and tested there |
| Stream server client | Against `test/fake-streamd/` (a Node stand-in for the same contract): start, ready line, stdin config, token on every call, restart after a crash, giving up after repeated crashes, error mapping, no token or source URL in errors or logs |
| Host wiring | `src/main/streamd.test.ts`: binary resolution (dev and packaged), start on first need, demo cameras as `demo:` sources, stop on quit, the missing-binary fallback, and that the server dies with its parent; the real binary too when `pnpm streamd` has built it |
| Main and streamd together | A smoke test that spawns the real binary in demo mode, connects a headless renderer over WebRTC and checks frames arrive |
| Renderer | Component tests for the wall layout math, state mapping and the confirm flow; `pnpm ui:shot` screenshots in demo mode |

## Screenshots

`pnpm ui:shot` renders views headless with demo data, in the maintainer's
theme (Gruvbox Hard dark) for chat and the default theme for PRs, as Mesh
UI's AGENTS.md describes. Only demo scenes ever appear.

`scripts/ui-shot.mjs` is Mesh UI's, ported: it builds `out/` when `src/`
is newer, starts it with `CAM_UI_HEADLESS=1` (offscreen, never shown; on
Linux with no `DISPLAY` and `--ozone-platform=headless`) and a temp user
data dir, drives it over the DevTools protocol, and fails when the renderer
logs an error. `--help` lists the options. The ones used most:

- `--route '#/events'`, `--theme light|dark` (default dark), and
  `--theme-file none` for the default theme instead of Gruvbox Hard
  (`test/ui-shots/themes/gruvbox-hard.json`).
- `--crop header` (a CSS selector, here the topbar) or `--crop x,y,w,h`.
- `--set <name>`: a named list from `test/ui-shots/shots.ts` (`shell` is
  the topbar on every route in light and dark), with `--out-dir`.
- `--live`: starts without demo, to see the no-brand screen. No brand is
  registered in M1, so nothing is signed in and nothing calls a brand.

## Packaging and CI

Packaging checks run locally: `pnpm streamd:all`, `pnpm dist:dir`, then
`pnpm dist:smoke` (the packaged stream server answers its ready line, the
packaged CLI and an offscreen demo window), and on Linux
`pnpm test:keychainless` (`--password-store=basic` selects `basic_text` and
no `session.json` is written). CI is only the smoke in
[build and release](platform/build-and-release.md#ci).

## Manual checks

Things only real cameras can prove (a TUTK camera on the LAN streams, the
WebRTC fallback works on a v4, latency is acceptable) are `MANUAL:` lines in
PRs, gathered at the milestone review, as Mesh UI does. Writes in manual
checks are limited to reversible ones on a camera the maintainer picks, and
say so in their risk field.
