# Open questions

Answered by the proof of concept (M0) or by read-only captures, then folded
into the docs they affect.

## Cameras and protocols

1. **Which cameras does the maintainer own,** and which path does each
   take today (TUTK on the LAN, TUTK relay, WebRTC)? This sets demo
   fixtures and the first manual checks.
   **M6:** the paths capture (`pnpm wyze:capture --paths`, [M0 part
   C](m0-proof-of-concept.md#part-c-stream-paths-m6)) records, per model,
   the P2P fields (`p2p_type`, `dtls`, whether `public_ip` is present,
   `conn_state`, firmware) and whether Wyze offers WebRTC stream info.
2. **The WebRTC (KVS) path.** go2rtc v1.10.0 has no Wyze KVS signaling of
   its own (only LAN TUTK; Gwell models like Pan v4 and OG are unsupported),
   so this path would be ours to write. Which of the maintainer's cameras
   need it, and does it work for a v4 on current firmware without Cam Plus?
   See [M0](m0-proof-of-concept.md), part B.
   **M6:** the paths capture asks `get-streams` once per model (Android
   form, then the web form only if refused) and keeps the signaling URL's
   scheme and host suffix, the ICE server schemes and counts, expiry and
   online and power. Whether a stream then plays is M6's manual check.
3. **Snapshots:** take a JPEG from a keyframe in Go (decoding H.264 needs
   a decoder, so likely bundling ffmpeg or using Wyze's cloud thumbnail),
   or grab a frame in the renderer from the `<video>` element when the app
   is open? The CLI and MCP need a path that works without a window.
   **Answered (maintainer, 2026-12-05; built in M4.4):** no new binary.
   The window grabs the frame from its own playing `<video>` at full
   quality. A CLI or MCP run asks the open window for that frame over a
   local connection (127.0.0.1, random port, a bearer token in
   `window-frames.json`, mode 600, answered only while Allow camera images
   is on); with no window playing the camera it falls back to the brand's
   latest cloud thumbnail (Wyze: `camera_thumbnails` from the device list,
   fetched by core). The result says `source: "live"` or `"thumbnail"` and
   its age. `streamd` has no snapshot route.
4. **Pan and tilt:** which K-commands does go2rtc support today, and is the
   Pan v3 fix upstream yet? Presets and motion tracking: local or cloud?
   **Partly answered (code, M4.6):** go2rtc v1.10.0 sends no pan or tilt
   K-commands and keeps its camera session private. Its DTLS IO-control
   fix (#2758) is in v1.10.0; the PTZ work is open upstream: relative
   move K11000 (#2761, tested on a Pan v3), position read K11006/K11007
   (#2762) and an HTTP API (#2779). streamd carries a one-method patch
   (`Client.WriteIOCtrl`, [PATCHES.md](../streamd/PATCHES.md)) and builds
   K11000 (move), K11018 (go to) and K11004 (home) itself
   ([stream-server.md](architecture/stream-server.md#pan-and-tilt)).
   Open: the K11018 first field and scale, the K11004 argument and the
   K11000 units on a real Pan camera; presets and motion tracking are
   not looked at yet (later in the roadmap).
5. **Local controls:** which of spotlight, siren, night vision and status
   light work as local K-commands (faster, no cloud) versus only through
   `run_action` and `set_property`?
   **Partly answered (M6.8, 2026-12-09):** spotlight and siren go through
   the cloud (`P1063`, `run_action`). Night vision, status light, flip and
   the logo are not cloud properties on `HL_CAM4`, so they need the camera
   session, but no public, non-AGPL source shows their K-commands and
   payloads (the search and every source checked:
   [endpoints.md](wyze-api/endpoints.md#camera-session-settings)). They
   stay hidden on Wyze cameras. streamd's route and the commands are
   ready; a future entry also needs the Wyze backend to list it in
   `sessionSettings`. Open: a permissive source, or a capture the maintainer
   decides may serve as the source.
6. **Two-way audio:** go2rtc supports the Wyze backchannel; how does the
   renderer's microphone track reach it over our WebRTC session?
7. **Stale camera IPs:** add ARP-by-MAC discovery (as the bridge does) or
   rely on DHCP reservations plus a cloud refresh?

## Wyze account

8. **Second factor:** which forms does the login endpoint offer today
   (TOTP, SMS, email) and what does the response look like?
   **Partly answered (capture, 2026-12-05):** without a second factor the
   login answers `access_token`, `refresh_token`, `user_id` and four null
   fields: `mfa_options`, `mfa_details`, `sms_session_id` and
   `email_session_id`. The last one suggests an email form exists. The
   maintainer's account has no second factor, so the offer's shape, the
   kinds Wyze lists, and which route takes the code (`/api/user/login` as
   the fake and the client do, or `/user/login` as wyze-sdk does) are **not
   confirmed**. Needs a capture from an account with TOTP or SMS on.
9. **Rate limits:** the real budget for login, the device list and events.
   **Not answered by the capture:** it saves bodies only, no headers, and
   sends about 20 requests a minute, under any limit. No rate-limit code
   was seen; `1015` stays a guess. Cam UI keeps its budget (about 30 a
   minute) and honours `X-RateLimit-*` when Wyze sends them.
10. **Events:** what a free account gets from `get_event_list` (count,
    window, clip length), what Cam Plus adds, and whether deleting events
    is available to third-party clients.
    **To be answered by the M5 capture** (M5.1): `pnpm wyze:capture` now
    asks for the last 24 hours of events (10 at most) per camera model,
    signed on the app-core host and, if that is refused, unsigned on the
    v2 host. It keeps the event type and tag codes, each `file_list`
    entry's kind and media type, and the field set, so it shows which host
    and signature work, what types and tags the account's cameras report,
    and whether clips are listed. It does not show clip length beyond the
    fields' shape, Cam Plus differences, or deletion (never called).
    **Answered in part by the capture of 2026-12-06** (M5.9): the signed
    app-core call works (`code` "1"; the v2 fallback was not needed). Both
    models the account has (`HL_CAM4`, `WYZE_CAKP2JFUS`) list events in the
    last 24 hours, with `event_value` "13" and AI tags 101, 102 and 103,
    `read_state`, `thumbnail_only`, `event_resources` (`begin_time`,
    `end_time`) and `next_page`. `HL_CAM4`'s event listed a jpg and two mp4
    files (`file_list` types 1, 2, 3); `WYZE_CAKP2JFUS`'s two listed only a
    jpg, so whether an account or model gets clips varies, and Cam UI shows
    a clip only when the event lists one. Still open: how far back the list
    goes and how many events it holds (the capture asked for 24 hours, 10
    at most), the units of `begin_time` and `end_time` and so the clip
    length, what type 3 is beside type 2, what Cam Plus adds, and deletion.
    Manual checks in the M5 review cover a real list and clip.
11. **Key stability:** does `enr` change after a firmware update, or only on
    reset and re-setup?
    **Not answered by the capture** (one snapshot, values redacted). What
    it does show: `get_object_list` carries `enr` (top level) and `p2p_id`,
    `ip`, `dtls` (`device_params`) for every camera it listed, and
    `get_device_Info` carries the same keys for one camera. So a fresh key
    is one request away: after the stream server refuses a camera's keys
    (`auth`), Cam UI asks that camera again (`get_iotc_info`, then
    `get_device_Info`, which the capture shows working). Whether `enr`
    changes on a firmware update needs a manual check across one.
    The paths capture keeps firmware to three parts per model, so two runs
    either side of an update show it changed; `enr` itself is never kept.

## App

12. **Demo video:** render demo scenes ourselves (a small Three.js or
    canvas scene recorded to MP4 by a script) or use ffmpeg's synthetic
    sources styled to look like cameras?
    **Answered (M2.2):** neither as asked. We reuse the demo scenes from
    `src/core/demo/scenes.ts` (the same invented SVG pictures as the
    thumbnails), rasterize them with ffmpeg's librsvg, and let ffmpeg add the
    motion: a slow pan, a passing car on the Driveway, a swaying tree in the
    Backyard, light sensor noise. No Three.js or Electron render is needed.
    The clips are raw H.264 so `streamd` loops them without ffmpeg at
    runtime. Format and script: `test/fixtures/demo/README.md`.
13. **Many cameras:** at what count does the wall need SD-only small tiles
    by default? Measure CPU and GPU with 9 and 16 streams.
14. **Background:** should the app offer a tray mode that keeps watching
    for motion and notifies, or leave alerts to the Wyze app?
