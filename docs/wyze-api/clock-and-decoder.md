# Camera clock and computer playback

Reviewed 2026-12-12 for [M8.19](../camera-settings.md). Both rows in
[Advanced](../ux/pages/camera.md#panel) give instructions only. Neither
adds a command, permission, camera capability or saved preference.

## Sync time

[Wyze's timestamp instructions](https://support.wyze.com/hc/en-us/articles/360033660511-The-timestamp-on-my-recordings-is-incorrect)
identify the phone or tablet as the time source. Check its date, time
and zone first. Open the camera in the Wyze app, then Settings → Advanced
Settings → Sync if offered. Wyze cautions that notification times can be
wrong in zones with 30 or 45 minute offsets from a whole hour.

| Question | Evidence and limit |
| --- | --- |
| Which cameras? | The [session review](settings-session.md#doorbell-and-time-m818-m819) covers Cam v3 and v4. Only these profiles receive the `sync_time` help topic. Wyze describes support for most cameras. No specific firmware range or account role is proven. |
| Can the PC supply a clock or offset? | The sanitized [v3](../../test/fixtures/wyze/get_device_Info.WYZE_CAKP2JFUS.json) and [v4](../../test/fixtures/wyze/get_device_Info.HL_CAM4.json) replies preserve only the types of `timezone_name` and `timezone_gmt_offset`. Neither establishes offset units, sign, daylight saving handling, an epoch or current device time. The PC may be in a different zone. |
| Can Cam UI verify a sync? | The [cloud evidence](settings-cloud.md#what-the-captures-establish) has no qualified sync request or independent clock read. The [worker](../../streamd/settings.go) has no clock setting or readback. Event times, video timestamps and the timestamp overlay switch cannot establish drift or a successful correction. |

Before offering a write, require a public transport contract for the
target model, firmware and role, including the reference instant, units
and zone rules. Compare independent device clock readings before and
after a single request against trusted time, allowing for elapsed time.
Check DST and fractional offsets. An acknowledgement alone leaves the
result unverified. Demo has the same mobile guidance and never fakes sync.

## Hardware decoding

The [worker](../../streamd/viewer.go) passes compressed video to a local
WebRTC peer for either camera path. [useWebRtc](../../src/renderer/src/features/wall/useWebRtc.ts)
requests a receive-only video track. [CameraVideo](../../src/renderer/src/features/wall/CameraVideo.tsx)
plays its MediaStream in a video element. Chromium selects the decoder.
Quality and path choices affect the source. Neither selects a decoder.

- The [WebRTC receiver](https://www.w3.org/TR/webrtc/#rtcrtpreceiver-interface)
  has no hardware preference. The [WebCodecs hint](https://www.w3.org/TR/webcodecs/#hardware-acceleration)
  applies to a separately configured codec, which this player does not use.
- [Electron's acceleration control](https://www.electronjs.org/docs/latest/api/app#appdisablehardwareacceleration)
  disables acceleration for the entire app before it becomes ready.
  Changing that policy would require restarting Cam UI and could affect
  all windows and rendering. Neither that API nor the
  [supported switches](https://www.electronjs.org/docs/latest/api/command-line-switches)
  provides a verified video decoder preference here. Leave app Settings
  unchanged. An app-wide GPU flag or feature report cannot identify the
  decoder in use by one stream.
- [Inbound WebRTC stats](https://www.w3.org/TR/webrtc-stats/#dom-rtcinboundrtpstreamstats-decoderimplementation)
  can name an implementation. The browser's power efficiency assessment
  alone cannot prove hardware use. [Hardware exposure](https://www.w3.org/TR/webrtc-stats/#limiting-exposure-of-hardware-capabilities)
  is restricted for privacy. Never request capture permission to reveal
  diagnostics.

### Demo observation

Built with `pnpm streamd` and `pnpm build`. On Linux x64 the locked
Electron 45.3.1 reported Chromium 156.0.8078.96. In a disposable
[`pnpm ui:shot`](../../scripts/ui-shot.mjs) run, start at `#/settings`.
In `--before`, retain the peer created when navigating to the demo
Backyard camera. Match its receiver track to the playing video's track.
Read the video `inbound-rtp` row of `peer.getStats()` before opening
Advanced and 1.3 seconds afterward. Resolve the codec through `codecId`.

| Sample | Codec | framesDecoded | decoderImplementation | powerEfficientDecoder |
| --- | --- | ---: | --- | --- |
| Before | H.264 | 63 | absent | absent |
| Advanced open | H.264 | 83 | absent | absent |

One peer and the same video source stayed active. This demonstrates
decoding without an observable implementation in ordinary receive-only
playback. The Linux headless runner passes `--disable-gpu`. It cannot
establish desktop GPU behavior on Linux, Windows or macOS. Results may
vary by driver, codec profile and concurrent streams. Keep the row
informational even when hardware acceleration is available.

### Manual checks for the maintainer

- MANUAL: Camera clock | On a spare v3 or v4, check mobile time and zone, compare the camera and a new event against trusted time before and after Wyze app Sync if offered | Record model, firmware, role, offset and observed drift, including DST or fractional offsets where applicable | An incorrect clock can misorder recordings and alerts
- MANUAL: Desktop decoder | On Linux, Windows and macOS with normal graphics settings, compare one and several demo streams against platform decoder diagnostics and inbound stats without capture | Record whether the active implementation is independently identifiable per stream and after fallback | Extra CPU or GPU load
