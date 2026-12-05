# Cam UI

Watch all your [Wyze](https://www.wyze.com) cameras on one screen, from your
desktop. Cam UI signs in to your Wyze account once, then streams every
camera live in a single window, straight from the cameras on your network
where it can. It also has a command line and an MCP server, so scripts and
AI agents can check on your cameras too.

> **Status: design.** There is no app to download yet. The architecture,
> UX and design docs are in [docs/](docs/README.md), and the screens are in
> [docs/mockups/](docs/mockups/index.html).

> Cam UI is an independent app and is not made by Wyze. It uses Wyze's
> unofficial cloud API (the one the mobile app uses) and is not affiliated
> with or endorsed by Wyze.

## Planned features

- **A camera wall:** every camera live at once, laid out to fit the window
  (Auto, 2 x 2, 3 x 3, 1 + 5, ...), with groups such as Outside and Inside,
  and a full screen mode for a spare monitor.
- **One camera, large:** audio, pan and tilt for Pan models, spotlight,
  siren, night vision, motion detection, snapshots, and today's events.
- **Events:** motion, sound and person events from every camera with their
  clips.
- **Local streaming:** most cameras stream directly over your network, with
  no cloud in the video path once signed in. Newer models that need Wyze's
  WebRTC service use it automatically.
- **Everything is a command:** anything the window can do, the `cam-ui` CLI
  and its MCP server can do too, with the same safety rules. Risky actions
  (siren, turning a camera off) always ask first, and agents can only see
  camera pictures if you allow it.
- **Themes:** light, dark and system appearance with Classic, Rose, Grove,
  Ocean, Ember and Iris built in, plus any VS Code colour theme.
- **macOS, Windows and Linux.**

## What you will need

- A Wyze account with cameras on it.
- A free Wyze API key (Key ID and API Key) from the
  [Wyze developer console](https://developer-api-console.wyze.com/#/apikey/view).
  Wyze requires one for apps other than its own.

## How it works

```text
Wyze cloud ◄── sign-in, camera list, settings, events ── Cam UI (Electron)
                                                            │
cameras ◄── direct on your network (or Wyze WebRTC) ── stream server (local) ──► the window
```

The Electron app talks to Wyze for your account. A small local stream
server, built on [go2rtc](https://github.com/AlexxIT/go2rtc), connects to
the cameras and hands their video to the window. Your tokens and camera keys
stay in your system keychain. Details: [docs/architecture/overview.md](docs/architecture/overview.md).

## Development

Nothing to build yet. When there is, it will follow Mesh UI's setup: pnpm,
Electron with electron-vite, React 19, TypeScript, Tailwind CSS v4, plus Go
for the stream server. `pnpm check` runs typecheck, tests and the build.

Contributors and AI agents: read [AGENTS.md](AGENTS.md) first.

## License

[MIT](LICENSE). The stream server includes code from go2rtc (MIT).
