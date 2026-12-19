# Camera protocol provenance

M7 removed the go2rtc module and fork replacement from the worker. The
remaining code under [internal/camera](internal/camera/) is maintained in
this repository. Each adapted file identifies its original path in
[pkkid/go2rtc at c47a7a0d60a0](https://github.com/pkkid/go2rtc/tree/c47a7a0d60a0),
formerly pinned as `v0.0.0-20261210013638-c47a7a0d60a0`, based on
[go2rtc](https://github.com/AlexxIT/go2rtc) v1.10.0. Keep the
[MIT license](internal/camera/LICENSE), the [redistribution notice](../THIRD_PARTY_NOTICES.md)
and the credit in About.

| Retained source | Responsibility and local changes |
| --- | --- |
| `pkg/wyze` client and IO control | Camera authentication, resolution, intercom and the K-command write hook from the PTZ patch. The new LAN producer owns startup, audio discovery and timeouts. |
| `pkg/tutk` and `pkg/tutk/dtls` | LAN discovery, including the local-subnet search patch, framing, Pion DTLS and camera authentication. Removed diagnostic prints, bounded out-of-order fragment assembly, per-session loss counters and retries, synchronized address changes and transaction sequencing. |
| `pkg/bits`, `pkg/h264`, `pkg/h264/annexb` | Bit reading, parameter sets, framing and RTP conversion for compressed video. Removed unused dependencies and narrowed the bit reader. |
| Codec, deadline, discovery and connection tests | Synthetic packets, in-memory peers and loopback discovery only. |

Cam UI owns the media types, LAN producer, WebRTC peers, signaling,
viewer queues, session lifecycle and private control channel. The old
Kinesis fork patch and go2rtc's server and stream registry are absent.

When firmware behavior changes, compare the affected code against the
recorded revision and review the license of any incoming fix. Add a
reproducer without camera data. Run `go vet ./...`, `go test -race ./...`
and inspect `go list -deps -test ./...` here, then run `pnpm check` and
`pnpm test:streaming` at the project root. Keep all targets buildable
with cgo disabled. No AGPL code.
