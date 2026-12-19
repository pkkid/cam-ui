# M7 | Wyze streaming reliability

December 11, 2026. First workstream before release polish. This is the
implementation plan and local acceptance record. Story numbers below are
local to this plan. No external project changes are required to run it.

## Decision

Cam UI owns one isolated Go worker. Its only hardware target is Wyze.
The worker shares a camera session among visible tiles, keeps it warm
during navigation and passes compressed video to Electron. The demo
backend remains the hardware-free reference.

The original executable already belonged to Cam UI. It used go2rtc as
a library and exposed its own HTTP control listener. M7 removed the
listener and the Go dependency separately. The worker remains a crash
boundary outside Electron and keeps keys, signed URLs and TURN credentials
out of the renderer. Pion handles both WebRTC peers. The remaining
[MIT camera code](../streamd/PATCHES.md) is maintained here. Firmware
changes now require local review and regression tests.

[Measured failures](reviews/reliability.md) include unnecessary camera
logins during quality switches, two five-second deadlines that defeated the
ten-second watchdog, missing decoder feedback and account refresh blocking
local playback. The evidence does not implicate the HTTP listener in a
particular camera outage. Removing it eliminates port binding, local
discovery and a second transport for configuration and commands.

## Current data flow

```text
Wyze LAN camera       Wyze signaling + camera WebRTC
      | TUTK/DTLS                   | Pion
      +---------------+-------------+
                      |
             Go camera sessions
                 one per ID
                 |        |
  private control pipes   bounded video queues and audio channels
                 |        |
         engine in host   local WebRTC over loopback UDP
                 |        |
         engine.execute   Chromium decoder and audio output
```

The local WebRTC viewer stays in production. M7.4 is an optional experiment
if measurements implicate the local peer in a remaining failure. A private
media pipe would remove local ICE but require new queueing, timestamps,
decoder recovery, microphone routing and platform validation. A direct
renderer-to-camera connection would expose expiring credentials and expand
the window's network permissions. Keep the camera peer in the worker.
Cloud signaling can still negotiate local media.

## Implementation record

M7.1 and M7.2 are implemented. M7.3 has repeatable fault and startup
checks. M7.5 moved ahead of the viewer experiment after two concrete
failures were identified. The go2rtc module and fork replacement are gone
from production and tests. M7.R remains open.

| Observation | Change and regression check |
| --- | --- |
| Loading 12 configured LAN cameras used to start 12 dials before any viewer existed. | The desktop now starts zero. Two viewers and a warm return share one dial. After idle expiry a new viewer causes one new dial. CLI LAN controls keep eager connections. |
| A camera restart invalidated the local lookup for the entire wall. A failed account refresh could then block unrelated viewers. | Keep the last completed lookup for local playback after restarts and settings writes. Clear it for account, membership and power changes. |
| The fake-account run timed out on Pan after 30 seconds. Sign-out also reused an outstanding account read for at least 15 seconds. | Known-ID Pan and Talk calls use the active session, with capability checks. A session change discards old account data and supersedes pending reads. The camera flow and its negative control passed on rerun. |
| The old LAN probe could reject video when a camera advertised audio and sent none. | Accept a usable H.264 frame immediately. Discover audio independently. Cover video only, delayed PCM and AAC, absent video and unsupported codecs. |
| Closing the signaling socket after a complete answer used to fail the offer with status 503 before ICE finished. | Allow the Pion peer to finish connecting. The synthetic early-close case now starts on one signaling request. |
| A temporary disconnect could tear down a recoverable camera peer. | Keep the peer during transient disconnects, with a ten-second video watchdog. Verify actual Electron presentation after a 6.3-second packet outage. |
| A viewer can consume video more slowly than the camera produces it. | Limit each viewer to eight compressed frames. On overflow discard its backlog and wait for a keyframe. A second viewer receives every test frame. |

### Local acceptance record

All data below comes from synthetic cameras. The LAN playback fixture
replaces the authenticated camera with a clip producer. Separate tests
exercise discovery, DTLS, fragment loss and the packet reader. The cloud
fixture negotiates real WebRTC with a loopback peer. Neither uses an
account, home network cameras or the Wyze mobile app.

- `pnpm test:streaming:cold` started 30 of 30 sessions on each path.
  The 95th percentile to receive an H.264 parameter set and keyframe was
  1.10 seconds on simulated LAN and 2.04 seconds on loopback KVS in
  the original run. With the opening keyframe retained during negotiation,
  a repeat measured 0.105 seconds on simulated LAN and 2.04 seconds on
  loopback KVS. These figures measure transport readiness. A desktop
  cold-start presentation distribution still needs to be measured.
- In headless Electron, a 37-second visit to Camera preserved the playing
  wall streams. In one demo run, all retained tiles decoded at least three
  frames within 303 ms of pressing Back.
- `pnpm test:streaming` verified 1, 4 and 12 visible cameras with exactly
  one dial each and continued playback on existing tiles. Headless Linux
  Electron presented three new frames after a 6.3-second outage. Two runs
  took 1.02 and 1.11 seconds after traffic resumed, with the same stream
  and zero camera redials. The separate silent-peer
  test detected missing playback. A path pin survived five failures.
  Automatic selection switched after two failed LAN attempts in the fixture.
  The original run took about 16 seconds. A repeat with signaling
  prepared and the checked-address retry took 14.1 seconds from clearing
  the pin to selecting WebRTC. This excludes first-picture time. The
  worker reported two failed dials and the fake account saw one signaling
  lookup during the switch.
- `pnpm check`, `go test -race ./...` and cross-compilation of the worker
  for macOS, Windows and Linux on amd64 and arm64 passed. The installed
  dependency graph and built worker contain no go2rtc module.
- Remaining release work includes sustained load, resource measurements,
  automated playback checks on packaged builds for each OS.
  Simulated timing cannot establish a mobile app comparison.

## Playback diagnostics and recovery

Camera Details measures time to first picture, incoming and displayed
frame activity, local packet loss, dropped frames and reconnects. Only
numeric samples live in the renderer. The app stores no video, raw WebRTC
reports or playback history. A visible stall with continued frame receipt
can rebuild the local player before the general timeout. The worker
independently detects sources that have stopped sending video.

Window sessions can prepare cloud signaling after the first LAN failure.
The second attempt still uses LAN. See the [fallback rules](architecture/stream-server.md#wyze-paths-per-camera)
for request limits and expiry. Both paths remain subject to the account
budget. Preparing signaling can cost one unused request when LAN recovers.

The endurance test found detached video elements retaining entire views
while their streams played elsewhere. The renderer now clears each
element's media source during cleanup and hands the stream to its next
viewer. The [test](testing.md#streaming-reliability) checks retained
objects after repeated navigation. The 100-return run held steady at 1,277
DOM nodes and 815 listeners from the tenth through the final checkpoint.
The renderer JavaScript heap grew by about 1.4 MiB after collection.
These counts describe the demo fixture on headless Linux.

## Stages and acceptance

1. **M7.1 | Private control channel.** Version the ready handshake. Send
   authenticated requests and camera lists down stdin, correlate out-of-order
   responses on stdout, keep stderr strictly for scrubbed diagnostics.
   Preserve the engine commands and error codes. Bound pending requests,
   expire slow ones, release them on exit, discard late replies and never
   replay an action on restart. Reapply the latest camera list once ready.
   The built executable must reject listen flags. Test crash, stop, logout,
   cancellation and delayed replies with two simultaneous cameras.
2. **M7.2 | Viewer demand.** Stop opening every LAN camera at launch.
   A first visible viewer starts a single dial. Joining viewers share it.
   Reuse a healthy player for up to 45 seconds during video navigation.
   Close the camera session 15 seconds after its last viewer leaves.
   Reopening cancels expiry. Drop idle audio, intercom state and
   sessions on expiry. Invalidate immediately on removal or sign-out.
   Keep manual retry, bounded recovery, explicit route pins, headless
   controls and demo semantics intact. Test zero viewers, rapid navigation,
   slow starts and a camera that never answers. Verify actual dial counts.
3. **M7.3 | Fault harness.** Exercise the built Electron player against a
   loopback fake account, scripted Wyze producer and real Pion fake peer.
   Use synthetic clips and tones. Separate the time to select a transport,
   first received video, first presented frame and recovery after loss.
   Record counts and durations only. Run the short suite with one command.
   Keep a negative control that accepts signaling and withholds the picture.
4. **M7.4 | Private media candidate.** Build an opt-in demo path first.
   Send framed H.264 access units with stream generation, keyframe flag,
   timestamp and current parameter sets over a separate binary pipe.
   Transfer bounded buffers to the trusted window. Reuse one decoder
   across navigation where possible. On overflow discard dependent frames
   until a fresh keyframe, request one upstream and isolate the slow viewer.
   Never stall another camera or the control pipe. Compare WebCodecs with
   the existing Chromium video path on each platform. Include snapshots,
   aspect changes, mute, listen, talk, blur, suspend, hardware decode failure,
   and a usable fallback. Preserve the microphone permission lifetime.
   Retire local WebRTC only when feature and performance gates pass.
5. **M7.5 | Eliminate the go2rtc module.** Inventory the linked packages
   with `go list -deps .` in `streamd`. Replace the cloud wrapper with
   a Pion peer under Cam UI's lifecycle and a narrowly scoped signaling
   client. Preserve direct and TURN paths, H.264 repair, audio and expiry.
   For LAN isolate discovery, authentication, packet reading and control
   replies. Port only needed MIT-licensed protocol pieces at a recorded
   revision with original notices and regression tests. Keep established
   DTLS and codec libraries. Test a loopback device handshake, fragmentation,
   packet reordering, timing, changed addresses and unsupported firmware.
   No mobile app disassembly, traffic interception, proprietary SDK
   redistribution or AGPL code. Check production and test dependency graphs,
   all targets, About and notices before declaring removal. Attribution
   remains for retained code even after the module disappears.
6. **M7.R | Release decision.** Compare against the last passing build on
   the same host with identical fixtures. Ship each replacement separately.
   If a gate fails, retain the last passing transport and the reproducer.
   Package the host and matching worker together. Never fall back silently
   to an old binary, a weaker security policy or synthetic video.

## Playback recovery checks

The [streaming suites](testing.md#streaming-reliability) include a separate
eight-hour mode. A shortened local run covered 18 wall returns with three
network interruptions, four camera restarts and three paused players.
The 100-return test kept a single viewer per retained camera. The fake
peer resumed the original stream after a 6.3-second interruption with no
camera redial and returned to LAN after a prolonged cloud outage. These
runs use synthetic inputs. Full overnight stability, physical network
switches and native sleep remain unverified.

## Release measurements

Use [automated release tests](testing.md#release-testing) with synthetic
sources only. These proposed thresholds include scenarios still to automate.
Report missing measurements as coverage gaps.

| Scenario | Gate |
| --- | --- |
| Cold simulated playback, 30 runs per path | At least 29 successful starts, p95 first frame within 3 s on healthy loopback, report failures separately |
| 1, 4 and 12 visible cameras | No duplicate source sessions, no abandoned viewers, no idle LAN dials, report CPU, memory, dropped frames and p95 startup |
| 6.3 s media interruption | Freeze confirmed, same camera session, three new presented frames within 5 s after resume |
| Long outage, absent camera or silent peer | Finite retries, honest unavailable state, no illustration, working cameras continue |
| Authentication or signaling stalls | Known local status and playback stay responsive, no repeated sign-in or account burst |
| 100 wall and detail switches, 8 h soak | No accumulating peers, timers or queues, no repeated login on warm return, record memory and frame gaps |
| Worker termination and logout | Bounded restart, requests settle once, no replayed writes, no orphan process or old-session frames |
| Packaged builds | Automate offscreen demo playback and privacy checks on macOS, Windows and Linux before replacing the viewer |

Run tests with a throwaway profile. Never print camera identifiers, signed
URLs, SDP, credentials, images or audio. Never use a real feed for automation.
See [testing](testing.md) and [privacy boundaries](architecture/security.md).

## Hardware boundary

Simulations prove behavior under the injected failures. They cannot prove
firmware interoperability, real Wi-Fi performance, lamp actuation, or parity
with Wyze's proprietary client. Track these limits separately from releases.
