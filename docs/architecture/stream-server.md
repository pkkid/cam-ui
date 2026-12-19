# Stream worker (`streamd`)

Cam UI spawns its own Go worker for Wyze playback. The parent controls
it through inherited pipes. There is no HTTP control listener. Camera
traffic and local WebRTC media still use sockets. See the
[M7 plan](../wyze-streaming.md) for the decision and acceptance tests.

## What it is built from

| Component | Responsibility |
| --- | --- |
| `streamd/lan.go`, `wyze.go`, `internal/camera/` | LAN discovery, authentication, TUTK over DTLS, H.264 frames, audio and controls |
| `streamd/kvs.go`, `internal/kinesis/` | Wyze signaling and the camera WebRTC peer |
| `streamd/demand.go`, `viewer.go`, `webrtc.go` | Shared camera sessions, compressed video fan-out and local WebRTC viewers |
| `streamd/pipe.go`, `stdin.go` | Correlated, cancellable control requests and private camera configuration |

Pion handles both WebRTC peers and the LAN DTLS handshake. Selected MIT
protocol and codec routines from go2rtc are maintained locally with
[provenance](../../streamd/PATCHES.md). The Go module and fork replacement
have been removed.

## Why Go

The worker builds with cgo disabled on the supported desktop targets. It
keeps protocol crashes outside Electron. The LAN client needs DTLS with
a pre-shared key and the camera's cipher suite. The renderer only handles
local media and receives no camera credentials.

## Sources

The Wyze backend builds private [source descriptors](data-model.md) for
[LAN](#wyze-source) and [cloud signaling](#kvs-source). Only `wyze`,
`kvs` and the `demo` clip scheme are allowed.
The scheme is the text before the first `:`
(`demo:front-door`, `wyze://...`), matched without case. A refused camera
stays in `/status` as `unsupported` with `lastError.code: "stream_error"`. `exec`, `ffmpeg`, `echo`, `expr`,
`ngrok`, `pinggy` and `webtorrent` are never on it.

## Wyze paths per camera

The Wyze backend picks the path from the model and lists the ones a
camera can be pinned to in `Camera.path.offered`; `stream.path.set`
overrides it.

`stream.path.set` and `stream.quality.set` keep the choice in settings
(`cameras[id].path`, `cameras[id].quality`). The host builds each
`StreamCamera` from them (`path`: the override, else the brand's choice;
`quality`: the saved choice, else SD for dense LAN walls or HD) and resends the camera list when they
change. `stream.quality.set` also calls the running server's quality
endpoint, so the change shows without a restart.

| Path | Models, and what shows it | Needs the internet while streaming |
| --- | --- | --- |
| TUTK, LAN direct | Preferred for every played model in `models.ts`: Cam v2, v3, v3 Pro, v4, Pan, Pan v2, Pan v3, Pan Pro, Outdoor v2, Floodlight v2, Video Doorbell, Doorbell v2. Cam v3 (`WYZE_CAKP2JFUS`) and v4 (`HL_CAM4`) by the capture (2026-12-05: `p2p_id`, `enr`, `ip`, `dtls`); the rest by public compatibility reports (go2rtc v1.10.0's table for most), to be confirmed | No |
| TUTK, relay | Same models when not reachable on the LAN; not built (see below) | Yes |
| WebRTC (Wyze KVS signaling) | Offered (a pin, or the fallback) for Cam v3 and v4 only: the paths capture (2026-12-10, `test/fixtures/wyze/paths/summary.json`) shows both answering `get-streams` with a Kinesis signaling URL and ICE servers. Both keep TUTK preferred. No model prefers WebRTC: that needs the capture or a named public report showing it KVS only | Yes, for signaling; media usually direct |
| Not supported (Gwell) | Pan v4, Cam OG, OG Telephoto: Gwell by go2rtc v1.10.0's compatibility table. Nothing shows them on KVS | |
| Not supported (unknown) | Video Doorbell Pro, Doorbell Duo, Battery Cam Pro, Floodlight Pro, Cam Outdoor, Cam v1: listed in `models.ts` with no path; go2rtc's table lists the newer ones as unknown, and no capture covers them | |

**Checked against go2rtc v1.10.0:** its Wyze source is LAN TUTK only, with
no relay and no Wyze KVS signaling, and Gwell models (Pan v4, Cam OG, OG
Telephoto) are unsupported. Cam UI supports WebRTC separately through the
[kvs source](#kvs-source). From the
M6.3 spike ([tutk-paths.md](tutk-paths.md)) the maintainer chose a LAN
search for TUTK (M6.9, below); no TUTK relay is planned.

**Routes.** `StreamStatus.route` says how a playing camera's media
reaches the stream server, on any path:

| `route` | Media goes |
| --- | --- |
| `lan` | Straight between the stream server and the camera on the local network (TUTK LAN direct; a WebRTC host candidate pair) |
| `direct` | Straight over the internet, with no relay (a WebRTC pair found through STUN) |
| `relay` | Through the brand's own relay (a WebRTC pair through the brand's TURN server; the TUTK relay) |
| `null` | Not playing, or the server cannot tell yet |

**Fallback.** The engine (not the stream server) moves a camera from
`tutk` to `webrtc` after two consecutive TUTK failures. When it cannot switch, the window pauses after five failed attempts on the same route. Headless status reads do not schedule automatic retries.

- **Who:** a camera whose path is `tutk` by its brand's choice (`reason:
  "model"`) and whose `path.offered` includes `webrtc`. A camera pinned
  with `stream.path.set` never falls back, whatever it is pinned to.
- **What counts:** each distinct TUTK failure the stream server reports
  (a new `lastError.at`) with code `timeout` (the camera did not answer,
  including a timeout the engine turned into `stale_ip`) or `auth` (the
  DTLS handshake or login failed, after the engine's key refresh).
  Generic stream failures and camera offline errors also count.
  Unsupported cameras, power off and a stopped server are excluded.
- **What resets the count:** the camera going `live` on TUTK, a change to
  its pin (`stream.path.set`, set or cleared), and the app restarting.
  Retry (`stream.restart`, which since #146 reads the camera afresh and
  always redials) does not reset it: a Retry that fails again counts.
- **Preparation.** On the first failure the window can request signaling
  metadata through `Backend.streamSource` while LAN retries. It requires
  viewer demand within 30 seconds, both paths, automatic selection, a
  powered, unhidden camera and spare request budget. Only one optional
  lookup runs at once. The engine holds the result in memory for reuse
  within 30 seconds. It opens no cloud media connection at this stage.
- **When it moves.** After the second failure the engine uses prepared
  signaling if still fresh or requests a source outside the list rebuild.
  It rechecks the pin, owner, failure count and worker failure timestamp
  before applying the result. LAN recovery discards the prepared source.
  `stream.status` then reports `path: "webrtc", reason: "fallback"`.
  With no `webrtc` source the camera stays on TUTK and failed.
- **Recovery:** a working fallback stays on WebRTC. If it fails, the
  window requests fresh signaling on the first retry, including for a
  timeout. If that fails or leaves the same error, the next retry checks
  the camera list and returns to LAN. The window does this once per
  outage to avoid cycling between broken routes. A live connection,
  manual Retry or a pin change allows fallback again. A late address
  check cannot replace a recovered session or override a pin.
  A manual Retry clears the automatic fallback and starts on the
  preferred path. Fallback is never saved to settings.
- **Where it lives:** `src/core/session.ts` (`FALLBACK_AFTER`). A camera
  sent on a path other than its brand's own source (a fallback, or a pin
  to `webrtc`) gets its source from `Backend.streamSource` when the brand
  has one; a pin without one keeps the brand's source, as before.

**Stale IPs.** Wyze reports each camera's LAN IP as of its last check-in.
When a TUTK connect times out, the engine refreshes the camera from Wyze
at most once per minute during automatic recovery. An unchanged address
is reported as `stream_error` with the existing `stale_ip` hint. This does
not establish that the address is wrong. A media probe failure or a
stopped video feed skips this lookup. Concurrent failures share a list
read without requesting each camera's settings. **Retry** (`stream.restart`) reads it from
Wyze again (the camera list, then that camera's `get_iotc_info` and
`get_device_Info` whatever their age) and always redials it, even at the
same address. An automatic fallback returns to LAN ([Fallback](#wyze-paths-per-camera)). Before any of that, the
stream server has already searched the LAN for the camera's UID once
([LAN search](#wyze-source)), so a camera that moved on the same subnet
plays without waiting for Wyze to see its new IP. Finding cameras on the LAN by MAC (ARP) is a
later improvement ([open questions](../open-questions.md)).

## Wyze source

`streamd/wyze.go` and `streamd/lan.go` play `wyze://` sources directly
on the LAN using TUTK with DTLS. These sources have no relay.

- **Shape:** `wyze://<ipv4>[:port]?uid=<p2pId>&enr=<enr>&mac=<mac>&model=<model>&dtls=true`,
  built by the Wyze backend. The default port is 32761.
- **Checked on arrival:** an IPv4 literal (not unspecified, multicast or
  broadcast; no host names, user info, path or fragment), exactly one
  `uid` (letters and digits), `enr` (printable, no spaces), `mac` (12 hex
  digits, as Wyze reports it; the client uppercases it into the auth key), at most one `model`. Anything else malformed leaves
  the camera `unsupported` with `stream_error`. `dtls` missing or not
  `true` leaves it `unsupported` with `unsupported` (DTLS firmware only).
- **Rebuilt before dialing:** only validated fields and the selected quality
  (`subtype=hd` or `sd`) reach the client. A live LAN session with resolution control uses
  `wyze.Client.SetResolution` on the same connection. This happens outside
  the server lock and shares a lock with opening the intercom since both
  await camera replies. If the camera ignores a change, video continues
  at the received resolution and the next dial uses the new preference.
  A producer without that control still redials. The stream server reads
  the actual dimensions and current parameter sets from incoming H.264.
- **LAN search** (M6.9, [tutk-paths.md](tutk-paths.md) option a): when
  nothing answers discovery at the reported IP, streamd searches once before
  reporting `timeout`, through `wyze.DialSearch`. It sends IOTC
  stage 1 discovery for the UID, with the auth key field empty, to the
  directed broadcast address of each up IPv4 interface on port 32761
  for 5 s (it does not stop at the first answer). Answers from
  outside those subnets, or naming another UID, are dropped. Each other
  answer is only a candidate, dialed in arrival order without the auth
  key; the first that completes the DTLS handshake with the PSK from
  `enr` is the camera, and none left is `timeout`. A found camera plays
  with `route: "lan"`, logs `lan_search` (camera id only, never the
  address or UID), and redials with the same source go to the found address until the source changes. CC51
  framing is not searched. Broadcasts do not cross routers: another
  subnet or VLAN still needs the WebRTC path.
- **Window demand.** For a LAN camera with `onDemand: true` the first
  viewer offer opens the camera. Concurrent offers share that dial. The
  renderer keeps healthy players muted for up to 45 seconds when moving
  between the wall and Camera. On both paths the worker closes the source
  15 seconds after its last viewer leaves. A pending offer prevents expiry.
  Closed cameras report `connecting` with null media fields. The worker
  leaves failures intact until the engine requests a retry. Removal and logout release
  the session immediately. Headless LAN controls retain eager connection.
- **Playing:** the dial runs off the server lock, and connections to
  one camera id never overlap (a new dial waits until the last connection
  is closed); the camera is
  `connecting` until the producer delivers its first video packet, then `live`
  with `route: "lan"`, the size from the SPS, and fps and kbps measured
  each second. Frames go into the same receiver and WebRTC path as demo,
  with RTP timestamps carried on across restarts. See [Listening](#listening) for audio.
- **Video startup.** The first H.264 frame with a valid size completes the
  probe. A local viewer may still be negotiating when that frame arrives.
  The worker can start it with a keyframe and consecutive compressed frames
  up to 350 ms old, capped at seven frames and 2 MiB per LAN source.
  A gap, expiry or overflow makes the viewer wait for the next keyframe.
  Audio can arrive later or remain absent. Only supported intercom formats
  enable Talk.
- **LAN fragments.** The receiver accepts fragments up to 64 places ahead
  of the next missing fragment in each video channel. It ignores duplicates
  and late packets from older frames. A newer frame replaces an incomplete
  one. The assembly limit is 8 MiB including out-of-order data.
- **Brief packet gaps.** The Wyze producer exits its read loop at a
  five-second packet deadline while the DTLS session remains open. After
  video progress, streamd resumes the same reader on that deadline.
  A deadline without new video, a hard error or the ten-second video
  watchdog ends playback. Initial discovery and probe timeouts are unchanged.
- **Failures** become `lastError` codes the engine acts on, with fixed
  messages (raw transport error text is never kept, since it can name the host):

  | `code` | `state` | When | Engine |
  | --- | --- | --- | --- |
  | `timeout` | `offline` | No answer to discovery (nor to the LAN search), no video in the probe, or the video stopped (no video frame for 10 s, even while audio keeps coming) | On TUTK, refresh the address only before media negotiation ([stale IPs](#wyze-paths-per-camera)) |
  | `auth` | `offline` | The camera answered but the DTLS handshake (PSK from `enr`) or the AV login or K-auth failed | On TUTK, refresh the camera's keys from Wyze |
  | `unsupported` | `unsupported` | No DTLS, or the video is not H.264 | Show the camera as not supported |
  | `expired` | `offline` | A `kvs:` source was dialed at or after its `expires` | Ask the brand for a fresh source ([kvs source](#kvs-source)) |
  | `stream_error` | `offline` | Anything else | Show the error |

  For a `kvs:` camera, `auth` means signaling refused the URL or
  credentials before their expiry, and the engine asks the brand for one
  fresh source, as for `expired`; `timeout` means signaling or ICE never
  completed, and the window schedules another attempt. The IP refresh,
  the DHCP hint and the key re-import are for TUTK only.

  A failed camera stays failed until `restart`, a quality switch or a
  changed source; streamd does not redial on its own. Retry in the window
  is `stream.restart`, which refreshes the camera from its brand first.

  The window retries transient offline failures while polling status.
  Normally it waits two seconds before the first retry and four seconds
  between subsequent retries, up to five attempts per path including the
  initial dial. If the worker has already timed out a stopped video feed,
  the first retry starts on detection. While preparing a fallback, a
  confirmed unchanged LAN address allows the second attempt on the next
  poll without the remaining backoff. A fresh live status resets the delay. Repeated TUTK
  timeouts during the same outage share one address check per minute.
  Automatic retries still count towards fallback. Off, unsupported and
  server gave-up states wait for intervention. Headless queries do not
  schedule retries.

## Talk

Only a compatible live session reports `talk: true`. The Camera viewer
opens a `talk:<viewer UUID>` WebRTC data channel. The engine posts to
`/cameras/{id}/talk/{viewer}/start` to enable the speaker for that channel.
The window sends mono PCM16 or AAC in ADTS frames at the negotiated rate.
Before encoding, the renderer requests echo cancellation, noise suppression
and automatic mic gain. It rolls off rumble below 110 Hz and limits peaks
to about -4 dBFS. The server spaces intercom writes by the frame duration
without transcoding. It allows 20 ms for arrival jitter and drops the oldest
frames if more than 120 ms (at least two frames) queue up. Each release
discards the queue immediately.
Audio outside an active hold is discarded. Only one viewer can hold a
camera at a time. The matching `stop` endpoint, loss of the channel or
camera session, a forwarding failure or a 35 second deadline releases it.
Cloud signaling has no return audio path.

## kvs source

The Wyze backend creates the source for a camera using AWS Kinesis Video
Streams (KVS) signaling. The worker owns the camera peer and its secrets.

- **Shape:** `kvs:` followed by one JSON object (no spaces needed):

  ```jsonc
  kvs:{"url":"wss://...","clientId":"...",
       "ice":[{"urls":["stun:...","turn:...","turns:..."],"username":"...","credential":"..."}],
       "expires":"2026-12-09T18:30:00Z"}
  ```

  `url` is the pre-signed signaling URL, `clientId` the viewer id the
  brand assigned, `ice` the STUN and TURN servers the brand handed out for
  this camera (possibly empty), `expires` when the URL or the ICE
  credentials stop working, whichever is first. All of it is secret and
  arrives on stdin only, like every source.
- **Checked on arrival:** `url` is `wss://` to an AWS Kinesis Video
  signaling host (a name ending in `.amazonaws.com` under `kinesisvideo`,
  as `<id>.kinesisvideo.<region>.amazonaws.com`) with no user info or
  fragment; any other host is refused (`ws://` to a loopback address only when the host
  started streamd with its dev flag, which it passes only with
  `CAM_UI_FAKE_ORIGIN` set); `clientId` printable, no spaces; each ICE URL
  `stun:`, `turn:` or `turns:`; `expires` an RFC 3339 time. Anything else
  malformed leaves the camera `unsupported` with `stream_error`.
- **Camera leg:** the stream server is the WebRTC viewer: it sends the
  offer over signaling, gathers candidates with the given ICE servers and
  no others, and takes H.264 into the same receiver the renderer leg
  plays from ([security.md](security.md#process-boundaries)). The
  renderer leg stays loopback only. `route` is `lan`, `direct` or `relay`
  from the selected candidate pair.
- **Lazy connect:** a `kvs:` camera dials on its first viewer and closes
  15 s after its last one leaves. While closed it reports `connecting`
  with no codec or size, `since: null`.
- **Expiry:** a dial at or after `expires` fails with `expired` (below);
  signaling refusing the URL or credentials before then fails with
  `auth`. streamd never redials an expired source.
- **Refresh:** the engine owns it. When a `kvs:` camera reports
  `expired` (or a signaling `auth`), or a viewer's arrival is about to start a
  new dial (no session is open) while its source is past or near
  `expires`, it asks the brand for one fresh source
  (`Backend.streamSource(camera, "webrtc")`, else `sources`) and resends
  the camera list. A changed source redials (viewers stay attached to the
  receiver); the same source does nothing. A viewer joining a session
  that is already open never refreshes it, and a healthy session is never
  redialed just because its source is aging. Refreshes are single-flight
  per camera and stay inside the brand's request budget.
- **Logs** name the camera and the code only: never the URL, client id,
  ICE servers or credentials, nor raw transport error text.

### kvs source as built (M6.6)

`streamd/kvs.go` owns the Pion peer. `internal/kinesis.Exchange` handles
the short-lived WebSocket and buffers early candidates until the answer.

- **Dev flag:** `--dev-loopback-signaling` allows `ws://` or `wss://` to
  a loopback IP literal (never a name such as `localhost`) and lets the
  camera leg gather loopback candidates. Without it a loopback URL is
  refused like any other non-AWS host.
- **A viewer's offer** to a closed camera opens the session and waits up
  to 10 s for it; if the camera is not live by then the offer gets 503
  `stream_error` and the window's player retries, joining the dial
  already running. A failed camera is not redialed by an offer.
- **Live** means the first H.264 frame with its SPS arrived (the size
  comes from it), within 20 s of the dial covering signaling, ICE and
  that frame; later, 10 s with no video, or the peer connection
  failing, ends the session with `timeout`. Signaling closes once the
  peer connection is up. If the WebSocket closes after a valid answer,
  the worker still lets ICE finish.
- **Closed** (before the first viewer, 15 s after the last, or after
  `restart`) reports `connecting` with no error: `restart` clears a
  failed camera so the next viewer dials again. A quality switch
  changes nothing on the camera leg (KVS offers one stream).
- A transient ICE disconnect leaves the camera peer intact. A failed or
  closed peer or ten seconds without video ends the session.
- Each new local connection, a decoder request for a full picture, or
  resumed dependent frames after a gap of at least one second can request
  an upstream keyframe. The camera receives at most one picture loss
  indication per 500 ms across viewers. A peer may ignore this request.

## Listening

The local WebRTC viewer opens a `listen` data channel on the same peer as
video. It sends `on` while unmuted and `off` to unsubscribe. A closed
channel also unsubscribes. LAN receives PCM16 little endian, AAC-LC,
Opus, PCMU or PCMA according to the producer. KVS forwards supported
Opus and G.711 RTP payloads. Neither path transcodes or records sound.

One binary message holds a format byte (1 to 5 in the order above), a
channel count, a two-byte big-endian sample rate and one source packet.
An independent bounded queue for each listener keeps a slow player from
blocking the video producer. The renderer decodes into Web Audio and
limits queued playback to avoid accumulating delay. Before the volume
slider, quiet audio gets up to 4x gain (+12 dB) and a stereo-linked limiter
keeps peaks below full scale. Both the mic and playback limiters use 5 ms
of lookahead and recover gradually across packet boundaries. Talk is independent
and requires its own explicit hold and microphone permission.

## Process contract

- **Binary:** `cam-ui-streamd` (`.exe` on Windows), shipped in
  `resources/bin/` via electron-builder `extraResources`, one per target.
  Signed with the app on macOS and Windows.
- **Start:** main spawns it with no arguments that carry secrets:
  `cam-ui-streamd --parent-pid <pid>` (plus
  `--dev-loopback-signaling` only with `CAM_UI_FAKE_ORIGIN` set; see
  [kvs source as built](#kvs-source-as-built-m66)). It prints `{"ready":true,"protocol":2}` on stdout. The host rejects a version mismatch.
- **Config on stdin**, never argv, env or files: the engine writes one JSON
  message per line, starting with `{"type":"hello","token":"<random 32
  bytes>"}`, then `{"type":"cameras","cameras":[...]}` with each camera's
  id, source URL (for Wyze it carries IP, `p2pId`, `enr`, MAC and model),
  path, quality and optional `onDemand`. Updates resend the list. The token guards each control request.
  Exact shapes:

  ```jsonc
  {"type":"hello","token":"<hex or base64url of 32 random bytes>"}  // at least 32 chars, accepted once
  {"type":"cameras","seq":7,"cameras":[{"id":"front","source":"demo:front-door","path":"demo","quality":"hd"}]}
  {"type":"quit"}
  ```

  `path` may be empty or null; `quality` is `hd` or `sd`. A camera with no
  id, or a repeated id, is skipped. Until a valid `hello` arrives every
  request gets 401. Bad lines are logged by code only (`bad_message`,
  `bad_token`, `unknown_type`) and ignored. Messages apply in order, and
  the stderr log line is the acknowledgment: `hello` is logged once the
  token is set, and `cameras` (with its count) then `applied` (echoing
  the message's `seq`, a number the engine raises with every list) once
  the new list, sources included, is in `/status`. A client that needs
  the new state waits for its `seq` before calling the API
  (`StreamdProcess.setCameras` resolves on it), not for the ids alone. The engine (`src/core/streams/process.ts`) sends a new token (64
  hex characters) on every start and counts the server ready once an
  authorized `GET /status` answers 200; it resends the latest camera list
  at that moment.
- **Transport.** Only stdin and stdout carry control traffic. The worker
  rejects `--listen` even for localhost. It routes authenticated calls in
  memory with Go's request handlers. The renderer cannot open this pipe.
- **Demo clips:** `--clips <folder>` names the clip folder. Without it
  the server looks beside its own binary (symlinks resolved): first
  `<bin>/../demo` (packaged: `<resources>/bin/cam-ui-streamd` next to
  `<resources>/demo/`), then `<bin>/../../test/fixtures/demo` (dev:
  `pnpm streamd` builds into `resources/bin/` in the repo). The host
  passes `--clips` to be explicit (`demoClipsDir` in
  `src/main/streamd.ts`: `<resources>/demo` packaged, `test/fixtures/demo`
  in dev). With no folder found,
  demo cameras are `offline` with a `stream_error`.
- **Restarts:** if it exits on its own, the engine starts it again with
  backoff (0.5s, 1s, 2s), a fresh pipe and token, and resends `hello` and the
  camera list. After 3 restarts inside a minute it gives up: `stream.status`
  reports every camera it served `offline` with `stream_error` (`cause:
  "gave_up"`), other calls answer `stream_error`, until a Retry
  (`stream.restart`) starts it again or the app restarts.
- **Stop:** main closes stdin and sends SIGTERM (Windows: a `{"type":"quit"}`
  line). The server also exits when its parent pid disappears, so a crashed
  app never leaves it running.
- **Last sign-out:** in live mode, when the last signed-in account signs
  out, the engine stops the server the same way (its viewers close) and
  calls while nobody is signed in never start it; the next sign-in starts
  a new one with the camera list. A sign-out while another account stays
  signed in only resends the shorter list. Demo mode is unaffected.
- **Logs** go to stderr, one JSON line each, with camera ids, never source
  URLs, keys or `enr`. Main keeps the last 500 lines for the dev tools panel.
  Each line has `time`, `level` (`info`, `warn`, `error`), `event` and only
  the fixed fields `camera`, `code`, `msg`, `count`, `port` and `seq`; `msg` is
  scrubbed of anything shaped like a source URL. Events today: `ready`,
  `hello`, `cameras`, `applied` (`seq`), `source_refused`, `live` (a camera started playing;
  `msg` is its quality), `stream_error` (a camera could not play; `code`
  is its `lastError` code),
  `restart`, `viewer_joined` and `viewer_left` (`count` is the camera's
  viewers after the change), `webrtc` (an offer was refused, `code`
  `bad_offer`), `stdin`, `stdin_closed`, `quit`, `parent_exited`, `exit`.

## Private control protocol

A request on stdin and its reply on stdout are each a single JSON line.
Method, path, content type and status retain their existing meanings.

```jsonc
{"type":"request","id":3,"token":"<per-process token>","method":"GET","path":"/status"}
{"id":3,"status":200,"contentType":"application/json","body":"{\"cameras\":[]}"}
{"type":"cancel","id":4}
```

The host correlates replies by request id within one child. Both sides
limit outstanding calls to 64. The worker bounds each call at 15 seconds.
An expired host call cancels the handler, and any late answer is ignored.
An interrupted write may have reached the camera and is never replayed.
Child replacement rejects outstanding requests and restores configuration.
Each stdin line is limited to 4 MiB. No command payload is sent to logs.

| Method and path | Does |
| --- | --- |
| `GET /status` | Every camera: state, path, route (`lan`, `direct`, `relay`), codec, resolution, fps, kbps, viewers, last error |
| `POST /cameras/{id}/webrtc` | SDP offer in, SDP answer out (WHEP-style). Used by `stream.connect` |
| `POST /cameras/{id}/restart` | Reconnects that camera |
| `POST /cameras/{id}/quality` | `{"quality":"hd"\|"sd"}` |
| `POST /cameras/{id}/ptz` | `{"direction":"left","steps":1}`, `{"pan":90,"tilt":10}` or `{"home":true}`, for a camera whose source has `ptz=true`. See [Pan and tilt](#pan-and-tilt) |

Only the engine calls this API. The renderer never gets the pipe or token.

There is no snapshot route: the stream server never decodes video, so
`camera.snapshot` takes the frame from the window's own `<video>` (the CLI
and MCP ask the open window for it) or the brand's cloud thumbnail. See
open question 3 and `src/main/snapshot.ts`.

Every response is JSON. Errors are `{"error":{"code","message"}}`: 401
`unauthorized` for a missing or wrong token (checked before routing), 404
`not_found` for an unknown route or camera id, 501 `not_supported` for a
camera whose source was refused (`unsupported`) and for a camera that
cannot pan on `ptz`.

Each local viewer has an independent queue of eight compressed frames.
Overflow discards its backlog and dependent frames until another keyframe
arrives. On KVS the worker can request one upstream. A slow viewer never
holds the camera feed lock during a network write.

After three seconds without a displayed frame, the renderer checks for
complete incoming video frames. Two consecutive samples with progress
and no new packet loss allow the player to rebuild its own peer after
five seconds of stalled display. The source stays open during the retry.
A gap without incoming frames keeps the normal worker watchdog and
12-second player deadline. Healthy wall tiles skip statistics polling.

`POST /cameras/{id}/webrtc` takes the offer as `Content-Type:
application/sdp` (at most 64 KB) and answers 201 with the answer SDP as the
body (WHEP-style, the one non-JSON response). The answer is complete: all
of its ICE candidates are inside, so there is no trickle. Candidates are
UDP host candidates on `127.0.0.1` only, with no STUN or TURN, so video
never leaves the machine. Each call is one more viewer of the camera; any
number may watch at once, and a viewer is dropped when its connection
disconnects, fails or closes. Video is the camera's own H.264, sent as is
(an offered Baseline, packetization-mode 1 codec is preferred). Errors:
415 `bad_request` for another content type, 400 `bad_request` for a
missing or oversized body, 400 `bad_offer` for an offer that is not SDP or
has no H.264 video to receive, 503 `stream_error` while the camera is not
`live`.

A restart resets the source. An on-demand camera without viewers waits
for the next offer. A quality request (`{"quality":"hd"|"sd"}`, else 400
`bad_request`) changes the preference. A 204 acknowledges the request. The actual resolution
appears in `/status` when video arrives. Attached viewers stay on the
same camera receiver. A resent list with a changed quality follows
the same rules as the endpoint. The engine (`src/core/streams/client.ts`)
never shows an error body: any failure becomes `stream_error` with
`detail.path` and `detail.status`, except 501, which becomes
`not_supported`, and 409, which becomes `camera_offline`.

`GET /status` returns the cameras in the order the engine sent them, with
the field names of `StreamStatus` in [data-model.md](data-model.md) (`id`
for `camera`). Unknown values are `null`; a camera with no
producer yet is `connecting`. A playing camera is `live` with its codec,
width and height (from the stream's SPS), fps and `kbps` (what the source played over the
last second, whether or not anyone watches; `null` for the first second),
`viewers` (WebRTC players attached now), and `since` (when it started
playing). A camera that cannot play is `offline` with `lastError`
(`stream_error`, or `timeout`, `auth`, `unsupported` or `expired`; see
[Wyze source](#wyze-source) and [kvs source](#kvs-source)). The engine
reads any other code as `stream_error`, and any other route as `null`.
Source URLs never appear.

The optional `input` reports numeric counters for one source session.
LAN counts missing fragments on advancing to the next frame on that
channel, fragments buffered ahead of a gap and incomplete frames. The
next delivered video frame carries those totals. Cloud counts late RTP
packets, gaps still missing after 64 packets and estimated damaged frames
from sequence numbers, timestamps and marker bits. The accounting window
does not delay video. Fully lost frames and trailing losses can escape
detection. Both paths count H.264 keyframes and measure the last interval
in milliseconds. The engine records the last six observed failures and
recoveries per camera in memory, with timestamps and codes only. Removing
a camera or signing out clears its history.

```json
{"cameras":[{"id":"front","state":"connecting","path":"demo","route":null,
  "codec":null,"width":null,"height":null,"fps":null,"kbps":null,
  "viewers":0,"since":null,"lastError":null}]}
```

### Pan and tilt

`POST /cameras/{id}/ptz` takes exactly one of these JSON bodies (at most
1 KB, no other keys), else 400 `bad_request`:

| Body | Does |
| --- | --- |
| `{"direction":"up\|down\|left\|right","steps":1-5}` | A relative move; `steps` defaults to 1. A step is 10° of pan or 5° of tilt |
| `{"pan":-180..180,"tilt":-90..90}` | An absolute position in whole degrees, 0, 0 being home |
| `{"home":true}` | Back to home |

A camera can pan only when the engine says so: its source carries
`ptz=true` in its query (`demo:front-door?ptz=true`, or the Wyze URL with
`&ptz=true`), added from the camera's `ptz` capability, so streamd never
decides by brand or model. Any other camera, and any refused source,
answers 501 `not_supported` (before the body is checked); an unknown id
404. Success is 204.

- **Demo:** the camera keeps a virtual position, reported as
  `"ptz":{"pan":0,"tilt":0}` in its `/status` entry (the key is absent for
  every other camera). Moves clamp to the ranges; the position survives
  restarts and quality switches, and resets only when the camera leaves
  the list. Ranges and steps match the demo backend.
- **Wyze:** one K-command frame goes over the camera's TUTK session that
  is already streaming (never a second session), written without waiting
  for a reply, as no reply is known for these; 204 means it was sent, not
  that the camera moved. While the camera is not connected the answer is
  409 `not_connected`, and a failed write is 502 `stream_error` with a
  fixed message. Neither the frame, nor the source, nor the transport error
  text is logged.

| Request | K-command | Payload (little-endian) |
| --- | --- | --- |
| move | 11000 | pan delta i16, tilt delta i16 (degrees, left and down negative), speed u8 (5) |
| goto | 11018 | u32 0, vertical u8 (tilt + 90), horizontal u16 (pan mod 360) |
| home | 11004 | u8 3 (both axes) |

The authenticated client sends the frame through `Client.WriteIOCtrl`.
K11000 matches go2rtc's open PR
#2761, tested there on a Pan v3. The 11018 field and scale and the 11004
argument are read from how other clients behave and remain
unverified on hardware (open question 4).

### Settings

`POST /cameras/{id}/settings` sets one camera setting over the camera
session. It takes exactly one JSON body (at most 1 KB, no other keys),
else 400 `bad_request`:

| Body | Value |
| --- | --- |
| `{"name":"night_vision","value":"auto"}` | `"auto"`, `"on"` or `"off"` |
| `{"name":"status_light","value":true}` | `true` or `false` (also `flip` and `logo`) |

A camera takes a setting only when its source lists it in its query
(`demo:front-door?settings=night_vision,flip`, or the Wyze URL with
`&settings=...`), added by the engine from the camera's capabilities for
the settings its backend sends over the session, so streamd never decides
by brand or model. Names streamd does not know are skipped. A setting the
source does not list answers 501 `not_supported`, as does a refused
source; an unknown id is 404. Success is 204.

- **Demo:** the camera keeps the value, as it keeps its virtual pan
  position: it survives restarts, quality switches and a resent list, and
  goes only when the camera leaves the list. `/status` does not report it;
  the engine's demo world holds the value surfaces read.
- **Wyze:** the setting's K-command goes over the TUTK session that is
  already streaming, through the same holder pan and tilt use (one frame at
  a time). The frame builder is a per-setting table, empty until a public,
  non-AGPL source documents each command (M6.8,
  [endpoints.md](../wyze-api/endpoints.md)); a listed setting with no frame
  answers 501. While no session is open the answer is 409
  `not_connected`; a failed write is 502 `stream_error` with a fixed
  message.

Nothing about a setting is logged: not the name, the value, the frame or
raw transport error text. The engine (`StreamServer.setting`,
`src/core/streams/client.ts`) maps 501 to `not_supported` and 409 to
`camera_offline`; `camera.night_vision.set`, `.status_light.set`,
`.flip.set` and `camera.logo.set` call it when the backend routes that
capability over the session (`onSession`, `src/core/backend.ts`).

## Demo mode

In demo mode the engine sends cameras whose source is a bundled clip
(`test/fixtures/demo/<name>.h264` for HD and `<name>-sd.h264` for SD,
invented scenes we render ourselves), and the stream server loops it as if
it were live. The clips are raw H.264 Annex B at 15 fps, a keyframe every
second, SPS and PPS before every keyframe, so looping is replaying the file
from the start at 15 frames a second; no transcoding and no ffmpeg at
runtime. Format details: `test/fixtures/demo/README.md`. Packaged apps
carry the clips as `<resources>/demo/<name>.h264` (`process.resourcesPath`,
through electron-builder `extraResources`); in dev they are read from
`test/fixtures/demo/` (see `--clips` under [Process contract](#process-contract)).

The source is `demo:<clip>`: `<clip>.h264` for HD, `<clip>-sd.h264` for SD.
A clip name is lowercase letters and digits in dash-separated words
(`front-door`, at most 64 characters), so it can never name a file outside
the folder; anything after `?` is ignored, and any other name leaves the
camera `unsupported`. The clip is read into memory and its frames are sent
in order at 15 a second (RTP timestamps 6000 ticks apart, continuing across
loops, restarts and quality switches). Same API, same WebRTC
path, so the window behaves exactly as it does with real cameras.

How the hosts wire it (`src/main/streamd.ts`, `src/core/demo/streams.ts`):

- Each demo camera that is online and on goes on the camera list as
  `demo:<clip>` (`demo:front-door`, `demo:living-room`, ...; the map is
  `DEMO_CLIPS`). Its path is the one saved in settings, else the demo
  world's; its quality is the saved one, else the world's. The host
  (`keepQuality` in `src/main/streamd.ts`) keeps a quality set in this
  process without saving (the wall's tile-size choice) and puts it in every
  list it sends, so a resend never undoes it; a saved quality that changes
  after the choice wins again. A pinned path reports `reason: "override"`. Turning a camera
  off or taking it offline drops it from the list; the demo world still
  reports `offline`, `off` and a camera restart, which the stream server
  cannot know. Everything else in `stream.status` (state, codec,
  resolution, fps, kbps, `lastError`) is the stream server's.
- A quality change resends the list and calls `/quality`; a server that
  answers that with 501 still gets the quality from the list.
- Main finds the binary in `resources/bin/` in a checkout and
  `<resources>/bin/` when packaged. It starts on the first stream call
  (window, CLI or MCP alike), so a command that never touches a stream
  never starts it, and stops on app quit, CLI exit or the last sign-out.
- No binary (a dev checkout without Go): demo falls back to simulated
  stream status and logs one line on the first stream call; never an error
  dialog. `pnpm dev` builds the binary first when it is missing and Go is
  there.
- The clips are in `test/fixtures/demo/` in a checkout and
  `<resources>/demo/` when packaged (`demoClipsDir`). How streamd is told
  that directory is M2.4's to define; the host does not pass it yet, since
  streamd refuses flags it does not know.

## Building

`pnpm streamd` runs `go build` for the host into `resources/bin/`
(`CGO_ENABLED=0`, `-trimpath`); `pnpm streamd:test` runs `go vet` and
`go test ./...` and is part of `pnpm check`; `pnpm streamd:all` builds
every release target into `resources/bin/<os>-<arch>/` (macOS universal),
which electron-builder ships as `<resources>/bin/`
([build and release](../platform/build-and-release.md#building-the-stream-server)). Releases build all targets
in one job and the per-OS packaging jobs download them. Go is pinned in
`streamd/go.mod` (`go 1.26`).

## Licensing

The retained MIT code carries its original notice in
`streamd/internal/camera/LICENSE` and `THIRD_PARTY_NOTICES.md`. About displays the notice. `docker-wyze-bridge` is
AGPL-3.0: we do not copy, translate or vendor its code. Reading it to learn
how Wyze behaves is fine; the implementation here is our own.
