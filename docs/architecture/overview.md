# Architecture overview

Cam UI is an Electron desktop app that shows every Wyze camera on one
screen. Wyze is the one brand it fully supports; the code is shaped so
contributors can add others ([brands.md](brands.md)). It follows Mesh UI's architecture: every action is a command in one
registry, and the window, the `cam-ui` CLI and the MCP server are thin
surfaces over the same `engine.execute`. The new piece is a small Go **stream
server** that talks to the cameras and hands their video to the window as
WebRTC.

| Doc | What it covers |
| --- | --- |
| [commands.md](commands.md) | Command spec, effects, confirmation, error codes, the catalogue |
| [stream-server.md](stream-server.md) | The Go sidecar: what it is built from, its API, lifecycle, protocols per camera |
| [wyze-client.md](wyze-client.md) | The Wyze cloud HTTP client: sign-in, tokens, camera list, keys, controls, events |
| [brands.md](brands.md) | Wyze first, other brands by contribution: the rules, the baseline, refused sources |
| [backends.md](backends.md) | The `Backend` interface, the `wyze` and `demo` backends, fakes |
| [data-model.md](data-model.md) | Cam UI's own types and how they map from Wyze |
| [security.md](security.md) | Threat model, secrets, process boundaries, window lockdown, access levels, images |
| [cli-and-mcp.md](cli-and-mcp.md) | The `cam-ui` CLI and the MCP server |

## Platforms

macOS (universal), Windows (x64, arm64) and Linux (x64, arm64) are all
first-class, as in Mesh UI. Anything platform-specific (keychain, CLI
install, titlebar, the stream server binary) lives in a host, never in
`src/core`.

## Layers

```text
surfaces   renderer (React UI)  ·  cli (cam-ui)  ·  mcp (inside the CLI)
              │ window.cam.execute         │ argv / stdio
host       src/main (Electron: window, IPC, SecretStore, paths, stream server process)
              │
engine     src/core: registry, execute, session, cache, poller, rate limiter
              │ Backend interface            │ StreamServer client
backends   brands/wyze · brands/<other> · demo    streamd (Go, 127.0.0.1)
                                                  │ go2rtc sources (Wyze: TUTK LAN P2P)
                                               cameras
```

A layer only imports from the layers below it. `src/core` is plain
TypeScript for Node: no Electron, React or DOM imports, so it runs unchanged
in the Electron main process, the CLI and the test runner.

## Where video flows

```text
Wyze cloud ◄── sign-in, camera list, keys, controls, events ── Electron main (engine)
                                                                   │ config on stdin, commands over HTTP
                                                                   ▼
cameras ◄──── TUTK (LAN) or WebRTC (Wyze signaling) ────────── streamd (127.0.0.1, random port)
                                                                   │ WebRTC media (localhost)
                                                                   ▼
                                                     renderer: <video> per tile
```

- **The engine owns the cloud.** Sign-in, the camera list, connection keys,
  settings, the siren and events are calls from each brand's backend in
  `src/core/brands/<brand>/` (for Wyze, `src/core/brands/wyze/`). Nothing
  else calls a brand's API.
- **The stream server owns the cameras.** It receives each camera's
  connection details from the engine (never from disk or argv), connects,
  and serves the video. It never calls Wyze's account APIs; WebRTC-path
  cameras use Wyze's signaling service, which the stream server reaches
  with a short-lived signaling credential the engine fetched.
- **The renderer only plays.** It makes an `RTCPeerConnection` per tile and
  sends its SDP offer through `window.cam.execute("stream.connect", ...)`.
  Main relays it to the stream server and returns the answer. Media then
  flows from the stream server to the renderer on localhost. The renderer
  never learns the stream server's port or token and never sees a Wyze
  token or camera key.

## Directory layout (target)

```text
src/
  core/                 engine, plain Node TS
    commands/           auth.ts, account.ts, camera.ts, ptz.ts, stream.ts, event.ts, app.ts
    registry.ts         collects every CommandSpec, builds JSON Schema
    engine.ts           execute(), confirmation, access, error mapping
    session.ts          signed-in state, token refresh, camera key store
    cache.ts, poll.ts   query cache by topic; poll intervals per command
    model.ts            data model types (data-model.md)
    format.ts           shared formatters: kbps, fps, bytes, relative time
    backend.ts          the Backend interface
    brands/             index.ts registers each brand
      wyze/             the only Wyze HTTP client and the wyze backend
    demo/               demo backend and fixtures
    streams/            client for the stream server (spawn contract, HTTP API, health)
  main/                 Electron host: window, IPC bridge, SecretStore, streamd process, CLI entry
  preload/              exposes window.cam (execute, commands, events)
  renderer/             React UI, view state only
  cli/                  argv parsing, `run`, scripts, MCP server (stdio)
streamd/                the Go stream server (its own go.mod)
test/
  fake-wyze/            fake Wyze HTTP server for client tests (one fake per brand)
  fixtures/             invented cameras, demo clips
```

## How a command flows

1. A surface calls `execute("camera.off", { camera: "Nursery", confirm: true })`.
2. The engine looks up the spec, checks the surface and access level,
   validates params, resolves "Nursery" to its id, checks `confirm`, and
   runs the command.
3. The engine checks the camera has the command's `needs` capability, then
   the command calls that camera's backend (for Wyze, HTTP through the rate
   limiter) or the stream server client.
4. The result comes back as `{ ok: true, result }` or
   `{ ok: false, error }`. The engine never throws to a surface.
5. Writes invalidate cache topics; the UI's query hooks refetch.

## Processes and hosts

| Host | Process | Engine lives in | Stream server |
| --- | --- | --- | --- |
| App | Electron main + one renderer | Electron main | Started by main on first need, stopped on quit and when the last account signs out (live mode) |
| CLI | Same Electron binary, headless (`--cli`) | that process | Started only for commands that need it (`camera.snapshot`, `stream.status`), stopped on exit |
| MCP | `cam-ui mcp`, long-running CLI on stdio | that process | Started on the first command that needs it |

The CLI and MCP share the app's `userData` and `SecretStore`, so signing in
once works everywhere (Mesh UI's decision, for the same reasons). If the app
is already running, the CLI still starts its own short-lived stream server;
cameras accept several viewers.

**What the stream server gets.** In live mode the host hands each engine a
live session (`src/core/session.ts`): on the first stream call it builds the
camera list from every signed-in backend's `sources()` and sends it on the
stream server's stdin (never argv, env, a file or a log). It builds the list
again after `auth.login.start`, `auth.login.verify`, `auth.logout`,
`camera.import` and a saved path or quality, and when a session ends on its
own. Cameras without a source (WebRTC-only models in M3) never reach the
server and list as unsupported. It also acts on the server's failure codes:
a `timeout` reads the cameras from the brand once for that failure (a new
address is sent and redialed; the same one reports `stream_error` with a
DHCP-reservation hint), and an `auth` failure re-imports the camera at most
once an hour. Demo mode sends the demo cameras as `demo:` sources instead.

**`pnpm dev:fake`.** Starts the fake Wyze (`test/fake-wyze/`) on a random
loopback port and runs the app against it (`CAM_UI_FAKE_ORIGIN`, ignored in
a packaged app) with a scratch config dir. Sign in from Settings, Camera
accounts with a fake account (`plain@example.com`; the others ask for a
code). The host rewrites the fake's sources to the demo clips in turn and
passes `--clips`, so every supported fake camera plays. It never calls a
real Wyze host.

## Config and files

| OS | Config dir |
| --- | --- |
| Linux | `~/.config/cam-ui/` |
| macOS | `~/Library/Application Support/cam-ui/` |
| Windows | `%APPDATA%\cam-ui\` |

| File | Owner | Contents |
| --- | --- | --- |
| `session.json` | `SecretStore` | Encrypted with `safeStorage`, one section per brand: for Wyze the access and refresh tokens, Key ID and API Key, and each camera's connection keys (`p2pId`, `enr`, MAC, model, last LAN IP); for other brands their credentials and source URLs. Written only with a real keychain, atomic, mode `0600` |
| `settings.json` | engine | Groups, wall order and hidden cameras, stream path overrides, snapshot folder, CLI and MCP access levels and switches. Never a secret |
| `audit.jsonl` | engine | One line per CLI or MCP command, never results or images |
| renderer `localStorage` | renderer | Theme, layout per group, mute choices, seen-events marker |

## Licensing

Cam UI is MIT. The stream server is built from go2rtc's Wyze, TUTK and
WebRTC packages (MIT) and ships its notice in About and
`THIRD_PARTY_NOTICES.md`. **No code from AGPL projects**, including
`docker-wyze-bridge`: it may be read to learn how Wyze behaves (which
models use which path, which endpoints exist), and the behaviour is then
written fresh here. See [stream-server.md](stream-server.md#licensing).

## Scope

- Wyze cameras, fully supported. Other brands only as contributed brand
  backends that go2rtc can stream, each with an owner who has the hardware
  ([brands.md](brands.md)).
- Cameras only: no locks, plugs, bulbs, sensors, vacuums or scales.
- No setup or onboarding of new cameras (the Wyze app does that).
- No Cam Plus or Cam Unlimited features beyond reading what the API returns
  for the account (events). No upsells.
- No cloud of our own, no telemetry, no remote access service of our own.
  Cam UI talks only to the brands' own services and the cameras. Paths
  through the brand's own servers are in scope: Wyze's WebRTC (KVS)
  signaling with the STUN and TURN servers it hands out, and its TUTK
  relay. Tunnels (`ngrok`, `pinggy`), port forwarding and any server we
  run are not.
