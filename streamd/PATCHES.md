# streamd patches

go2rtc is pinned to a tagged release in `go.mod` (v1.10.0). A fix that is
not upstream yet is carried as a `replace` to a fork under `pkkid/`, listed
here with its upstream PR, and dropped when upstream merges it
([stream-server.md](../docs/architecture/stream-server.md#what-it-is-built-from)).

| Patch | Fork | Upstream PR | Why |
| --- | --- | --- | --- |
| `pkg/tutk/dtls` LAN search: `dtls.SearchDTLS(targets, uid, enr, verbose)` sends the IOTC stage 1 discovery (auth key field empty) to each `SearchTarget` (a directed broadcast address and its subnet; `dtls.SearchTargets()` lists one per up IPv4 interface), keeps answers from inside a target subnet that name the UID or none, and dials them in arrival order without the auth key until one completes the DTLS handshake, else `ErrSearchTimeout` (no targets too); the search and its connection never print; `wyze.DialSearch` and `wyze.NewSearchProducer` use it in place of the URL host (a file, a stub-camera test on loopback, and two small entry points in `pkg/wyze`, on top of `cam-ui/kvs`) | [pkkid/go2rtc@`cam-ui/lan-search`](https://github.com/pkkid/go2rtc/tree/cam-ui/lan-search) (c47a7a0) | none; kept as a fork (decided at M6.R) | M6.9: find a Wyze camera whose reported IP is stale on the same subnet (`wyze.go`, [tutk-paths.md](../docs/architecture/tutk-paths.md) option a); v1.10.0 only dials one address and drops answers from any other |
| `pkg/webrtc/kinesis`: go2rtc's Kinesis (KVS) signaling client moved out of `internal/webrtc` and exported as `kinesis.Dial(ctx, url, pc, opts)` (a caller-built peer connection, a context for the whole exchange, `HandshakeError` for an HTTP refusal, remote candidates held until the answer, no logging); `internal/webrtc/kinesis.go` now calls it (a package and a test, on top of `cam-ui/ptz`) | [pkkid/go2rtc@`cam-ui/kvs`](https://github.com/pkkid/go2rtc/tree/cam-ui/kvs) (60f2f01) | none; kept as a fork (decided at M6.R) | The `kvs:` source (`kvs.go`) needs the Kinesis client, which v1.10.0 keeps in `internal/` |
| `wyze.Client.WriteIOCtrl(frame)`: sends one HL K-command frame over the camera's session (`pkg/wyze/ioctrl.go`, one method and a test, on top of v1.10.0) | [pkkid/go2rtc@`cam-ui/ptz`](https://github.com/pkkid/go2rtc/tree/cam-ui/ptz) (f5319ff) | none; kept as a fork (decided at M6.R); upstream's PTZ PRs #2761, #2762, #2779 cover it once merged | Pan and tilt (`ptz.go`) send K-commands go2rtc does not wrap over the session that is already streaming; v1.10.0 keeps that session private |

The branches stack: `cam-ui/lan-search` is on top of `cam-ui/kvs`, which
is on top of `cam-ui/ptz`, and the `replace` names the top one. To update: rebase the branches onto the new
go2rtc tag in order, push, then
`go mod edit -replace github.com/AlexxIT/go2rtc=github.com/pkkid/go2rtc@<sha> && go mod tidy`.
Drop a row once upstream has its change (for `cam-ui/ptz`, a way to send
these K-commands; for `cam-ui/kvs`, an exported Kinesis client; for
`cam-ui/lan-search`, a way to find a DTLS camera by UID), and the
`replace` once no row is left.
