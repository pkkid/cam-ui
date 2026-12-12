# Brands

**Historical proposal.** [M7](../wyze-streaming.md) targets Wyze cameras
only. Keep the demo backend for tests. The contribution and go2rtc
requirements below are archived and do not describe the current worker.

Cam UI fully supports one brand, **Wyze**: video, talk, settings, actions,
pan and tilt, firmware and events. It is built so that other people can add
more brands without touching the rest of the app. The maintainer can only
check Wyze on real cameras, so every other brand is owned by whoever adds
it.

## The rules

1. **One brand, one backend.** A brand is a `Backend`
   ([backends.md](backends.md)) in `src/core/brands/<brand>/`, with its
   client, its sign-in or add-camera fields, and its model mapping. Nothing
   outside that folder knows the brand exists, except the line that
   registers it in `src/core/brands/index.ts`.
2. **No brand checks outside the brand.** Core, commands, the stream server
   and the renderer never ask which brand a camera is. They ask what it can
   do: each camera lists its `capabilities` ([data-model.md](data-model.md)),
   every camera-scoped command names the capability it needs
   ([commands.md](commands.md#the-spec)), and the engine answers
   `not_supported` for anything else. The UI hides what a camera cannot do.
3. **Video comes from go2rtc.** The backend turns each camera into a go2rtc
   source URL (`wyze://...`, `rtsp://...`, `onvif://...`, `tapo://...`) and
   the stream server plays it ([stream-server.md](stream-server.md)). A
   brand that go2rtc cannot stream is out of scope until go2rtc can.
4. **Extras are the brand's own code.** Settings, actions, pan and tilt,
   firmware and events are not in go2rtc. A brand that wants them writes
   them in its backend, against its own API, from scratch.
5. **Security rules are the same for every brand.**
   [security.md](security.md) applies as written: credentials and source
   URLs live only in the engine and the `SecretStore`, reach the stream
   server only on stdin, and never cross IPC, MCP, logs or errors.

## The baseline every camera gets

Any camera whose backend can produce a go2rtc source gets, with no extra
code:

- a tile on the wall and the Camera view with live video,
- HD and SD when the source offers both (`quality`),
- Talk when go2rtc supports the backchannel for that source (`talk`),
- `stream.*` commands and stream status,
- rename, hide, groups and order (local to Cam UI).

## Sources we never accept

go2rtc can do more than play cameras. These sources are refused by the
stream server's allowlist and are not accepted as brands:

| Source | Why |
| --- | --- |
| `exec`, `ffmpeg`, `echo`, `expr` | Run commands or transcode; the stream server never runs programs or transcodes |
| `ngrok`, `pinggy`, `webtorrent` | Expose streams to the internet through a third party; Cam UI has no remote access service of its own |
| `hass` and other home hubs | Not cameras; Cam UI talks to cameras or their maker's cloud |

`kvs:` differs from the refused tunnels: it dials out to the brand's own
signaling service for one camera the account owns, with credentials the
brand issued for that camera, and serves nothing to the internet. Media
flows between the stream server and the camera only (directly, or through
the brand's own TURN server); viewers stay on loopback.

## Adding a brand

A pull request that adds a brand includes:

- **The backend** in `src/core/brands/<brand>/`, implementing the required
  part of `Backend` and only the optional methods it really supports.
- **Its capabilities** per model, set from what the brand's API reports,
  never guessed.
- **A fake** in `test/fake-<brand>/` for anything that calls a cloud API,
  and invented demo fixtures, so CI tests it without real cameras. Every
  command it supports passes the command tests through `engine.execute` on
  the demo backend.
- **Docs:** a section in this file's brand table, plus an API reference in
  `docs/<brand>-api/` if it calls a cloud API.
- **An owner** with the hardware, named in the table below, who runs the
  brand's manual checks at each milestone review. A brand whose checks go
  unrun for two milestones is marked unmaintained in About.
- **Licensing:** MIT-compatible only. Reading other projects to learn how a
  brand behaves is fine; AGPL code is never copied, as for Wyze.

## Brand table

| Brand | Backend | Setup | Video | Extras | Owner |
| --- | --- | --- | --- | --- | --- |
| Wyze | `wyze` | Account sign-in (email, password, Key ID, API Key, second factor) | `wyze://` (TUTK, LAN) | Settings, actions, pan and tilt, firmware, events (models the capture shows them for) | Maintainer |
| Demo | `demo` | None | Bundled clips | Everything, in memory | Maintainer |

Candidates once someone owns them: RTSP and ONVIF (add a camera by
address, no account), then go2rtc's cloud brands (Ring, Nest, Tapo, Kasa,
Xiaomi, Tuya, DoorBird and others).
