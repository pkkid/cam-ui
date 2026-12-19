# Cam UI

Watch all your [Wyze](https://www.wyze.com) cameras on one screen, from your
desktop. Cam UI signs in to your Wyze account once, then streams every
camera live in a single window, straight from the cameras on your network
where it can. It also has a command line and an MCP server, so scripts and
AI agents can check on your cameras too.

[Download Cam UI for Linux, Windows and macOS](https://camui.pkarma.com/#download)
or browse [GitHub Releases](https://github.com/pkkid/cam-ui/releases).
Try demo mode without a Wyze account.

> Cam UI is an independent app and is not made by Wyze. It uses Wyze's
> unofficial cloud API (the one the mobile app uses) and is not affiliated
> with or endorsed by Wyze.

## Features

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
  Ocean, Ember, Iris and Gruvbox built in. Import, download or edit themes.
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
cameras ◄── direct on your network (or Wyze WebRTC) ── camera worker ──► the window
```

The Electron app talks to Wyze for your account. A separate Go worker
connects to the cameras. It takes commands over private pipes and delivers
video to the window over local WebRTC. See the
[architecture](docs/architecture/overview.md) and the
[streaming reliability plan](docs/wyze-streaming.md).

## Development

Run `pnpm streamd` to build the worker and `pnpm check` for type checking,
tests and the app build. On Linux, `pnpm test:streaming` runs the
headless playback and recovery checks without a Wyze account.

Contributors and AI agents: read [AGENTS.md](AGENTS.md) first.

## License

[MIT](LICENSE). The stream server includes code from go2rtc (MIT).
