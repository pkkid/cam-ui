# Camera reliability investigation

December 11, 2026

These measurements predate the M7 worker migration. See the
[streaming plan and updated evidence](../wyze-streaming.md) for the current build.

## What the comparison establishes

[Wyze describes its live view](https://support.wyze.com/hc/en-us/articles/360039577352-How-does-Wyze-protect-my-Live-Stream-and-Event-videos)
as a peer-to-peer connection between the camera and the viewing device.
[Mobile users report separate connection, authentication and video stages](https://forums.wyze.com/t/wyze-cam-wont-live-stream/109860).
The current mobile client's exact timeout, retry, transport selection and caching
policies are unknown. No signed-in mobile client or real camera video was used.

Cam UI has two separate connections. On LAN, streamd uses the camera address
and TUTK over DTLS, with a local UID search after a discovery timeout.
This implementation does not provide the commercial SDK's remote TUTK
routes. See the [transport investigation](../architecture/tutk-paths.md).
On eligible cameras the alternative uses Wyze signaling and WebRTC.
Signaling in the cloud can still produce a direct LAN media route.

For either source, Electron makes another WebRTC connection to streamd on
loopback. A camera can therefore be online in the account, unreachable over
the selected transport, streaming to streamd without a working viewer, or
connected to a viewer whose decoder is stalled. The account status alone
cannot distinguish these cases. The desktop stages correspond to starting
the source, opening the local viewer, and waiting for decoded video.

## Reproduction and timing

The headless `--fake --paths` scenario starts a local simulated camera that
answers discovery, then sends no media. It first checks that a manual LAN
selection survives five failures. It then clears the pin and observes
automatic recovery without clicking Retry. The timer in
[scripts/e2e-smoke.mjs](../../scripts/e2e-smoke.mjs) starts when the pin
change returns and ends at the first observed cloud path. It excludes
the preceding pinned attempts and subsequent time to first decoded frame.

| Automatic policy | Time to cloud selection | Playback check |
| --- | ---: | --- |
| Five LAN failures | 41.902 s | Passed |
| Two LAN failures | 14.428 s | 11 decoded frames, cloud signaling, LAN route |
| Two LAN failures, silent signaling peer | 14.633 s | Playback failed as expected |

The first two runs differed by 27.474 seconds. These individual local observations measure one
repeatable failure mode. Mobile performance and individual cameras can differ.
The negative control detected the missing video even though the path changed.

## Findings and changes

- **Startup and quality.** The wall opened unsaved cameras in HD. Each small
  tile could then request SD, restarting a newly successful camera session.
  More than four sources from one backend now start unsaved LAN cameras in SD
  in the window. This is an estimate. Large tiles can still switch up once.
  Saved quality takes priority. Automatic switches skip single-stream cloud.
- **Waiting on unrelated cameras.** A fallback source request inside the
  shared configuration rebuild delayed status and new viewers elsewhere.
  The engine now obtains the source first and rechecks eligibility before
  installing it. Concurrent recovery reads share one camera list and skip
  per-camera settings. The gated signaling test in
  [session.test.ts](../../src/core/session.test.ts) opens a second viewer
  while the first camera is still waiting for credentials.
- **Recovery.** Generic stream failures previously missed the fallback
  counter. A route can now fail five times before pausing. Eligible automatic
  cameras try cloud after two failed LAN attempts. Pins remain authoritative.
  A manual Retry starts another budget. A separate exhausted player offers
  Retry after three failed attempts. Short waits during a pending cloud dial
  do not each count as a new camera attempt. These bounds apply to consecutive
  failures. A new live session or a newly mounted viewer can start again.
- **False live and misleading errors.** Probing a codec used to report live
  before the producer delivered a packet. LAN now waits for video data.
  The renderer waits for a decoded frame and detects a visible freeze after
  12 seconds. Media startup failures and stopped video skip the address hint.
  A failed viewer no longer substitutes an illustration on the wall, in
  Camera or in the command palette.
- **Sound.** The LAN producer only had a video receiver, and the cloud
  receiver discarded audio. The speaker controls therefore had nothing to
  play. [Listening](../architecture/stream-server.md#listening) now
  subscribes to the original packets on demand. A local peer test checks
  PCM delivery and mute. A separate headless test loops a generated tone
  through the AAC encoder and decoder and checks nonzero samples at the
  Web Audio output. Neither test establishes the format a particular real
  camera sends. Talk is the opposite direction and depends on LAN intercom
  support, as explained in [Camera](../ux/pages/camera.md).
- **Spotlight.** The earlier capture showed the property changing after a
  mobile action. The reported lamp behavior contradicts the assumption
  that writing the same property actuates the lamp. Echoing that value in
  a fake or reading it from the cloud cannot verify physical output. The
  v4 write and capability are disabled pending a verified device command.
  See the [property map evidence](../wyze-api/endpoints.md).

## Keeping a working session alive

Faster fallback helps a failed connection. It does little for a working
connection that the desktop client tears down unnecessarily. These tests
isolate that second problem with local fixtures.

| Experiment | Before | With the change |
| --- | --- | --- |
| LAN producer, SD to HD to SD | 3 camera connections | 1 connection, 1 attached viewer, reported widths 640, 1280, 640 |
| LAN producer read deadline during a 6.3 s media gap | Offline at the first read timeout | Same producer and viewer deliver frames again |
| WebRTC camera, 6.3 s without inbound camera packets | Peer closed before traffic returned | Original stream resumed with zero camera redials |
| WebRTC decoder asks for a fresh keyframe | No request reached the source on join | Request on join, then 8 rapid requests combined into 1 upstream request |
| Account refresh held after cache expiry | Local status and connection requests blocked | Known cameras answered those requests within the 250 ms test limit |

**Two early disconnects.** The video watchdog allows ten seconds. Under
it, two different libraries could end playback at five seconds. On LAN
the pinned Wyze producer exits its read loop on a packet deadline but the
DTLS session can still be used. Cam UI re-enters that loop only when it
delivered video since the previous attempt. A second deadline without video
ends playback. [The LAN test](../../streamd/wyze_test.go) simulates the
producer boundary, including an unrecoverable case. It does not emulate
the camera firmware or the DTLS handshake.

On WebRTC the default ICE disconnect timer triggered go2rtc teardown.
That timer now matches the video watchdog on the camera connection. The
[test peer](../../streamd/internal/testpeer/link.go) drops all outgoing
UDP packets including connectivity checks. In one [Go test](../../streamd/kvs_test.go)
the viewer received three more frames 94 ms after traffic resumed. In a
separate headless Electron run, three new frames reached the compositor
within **1.119 s** of resuming the fake peer. The test checks that the
picture stops advancing during the gap, uses `requestVideoFrameCallback`
to count presented frames and verifies the same media stream and camera
connection. Packet arrival alone cannot measure visible recovery. These
are single local observations, not performance guarantees.

**Repair without restarting.** For WebRTC sources the server now forwards
keyframe requests from viewers, asks again after a video gap if the next
frame depends on missing data, and limits requests to one per half second
per camera. Firmware determines whether it responds. For LAN cameras that
accept live resolution changes, the [quality test](../../streamd/quality_test.go)
checks the original viewer stays attached and new video dimensions arrive.
A slow resolution reply cannot hold up the server's status endpoint.
Single-quality WebRTC cameras ignore resolution switches.

**Keep local playback independent of the account service.** The window
refreshes the camera list every minute. After the 50-second cache expired,
even a local connection request could wait behind that account refresh.
The [engine tests](../../src/core/commands/stream.test.ts) hold this request
open and then fail it. Window playback and status for known IDs can still
use the last successful list for the signed-in session. Sign-out clears it.
Fresh lookups, unknown cameras and cloud writes keep their normal checks.
M7 also keeps local Pan and Talk responsive during an account refresh.
The worker still requires an active session and the appropriate capability.

## Remaining validation

The metadata-only check was a separate process. It could establish that
the reported camera was powered, online and eligible for both paths. It
could not identify the failed step inside the existing desktop session.
No real camera images, audio, commands that change state or private device
identifiers are included here.

MANUAL: Real playback | Use a normal desktop session with automatic route selection | Confirm first decoded frame and continued playback on each route | Live household video is visible to the operator

MANUAL: Sound and Talk | Unmute on a supported stream, then separately hold Talk on LAN | Hear camera audio and verify microphone release | Live audio and a nearby person may hear speech

MANUAL: Spotlight | On approved test hardware only, verify a documented control against the physical lamp before restoring the capability | Lamp follows both directions independently of any property echo | Light may disturb people nearby
