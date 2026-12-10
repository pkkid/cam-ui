# streamd patches

go2rtc is pinned to a tagged release in `go.mod` (v1.10.0). A fix that is
not upstream yet is carried as a `replace` to a fork under `pkkid/`, listed
here with its upstream PR, and dropped when upstream merges it
([stream-server.md](../docs/architecture/stream-server.md#what-it-is-built-from)).

| Patch | Fork | Upstream PR | Why |
| --- | --- | --- | --- |
| `pkg/webrtc/kinesis`: go2rtc's Kinesis (KVS) signaling client moved out of `internal/webrtc` and exported as `kinesis.Dial(ctx, url, pc, opts)` (a caller-built peer connection, a context for the whole exchange, `HandshakeError` for an HTTP refusal, remote candidates held until the answer, no logging); `internal/webrtc/kinesis.go` now calls it (a package and a test, on top of `cam-ui/ptz`) | [pkkid/go2rtc@`cam-ui/kvs`](https://github.com/pkkid/go2rtc/tree/cam-ui/kvs) (60f2f01) | none yet; the branch is ready to offer | The `kvs:` source (`kvs.go`) needs the Kinesis client, which v1.10.0 keeps in `internal/` |
| `wyze.Client.WriteIOCtrl(frame)`: sends one HL K-command frame over the camera's session (`pkg/wyze/ioctrl.go`, one method and a test, on top of v1.10.0) | [pkkid/go2rtc@`cam-ui/ptz`](https://github.com/pkkid/go2rtc/tree/cam-ui/ptz) (f5319ff) | none yet; upstream's PTZ PRs #2761, #2762, #2779 cover it once merged | Pan and tilt (`ptz.go`) send K-commands go2rtc does not wrap over the session that is already streaming; v1.10.0 keeps that session private |

The branches stack: `cam-ui/kvs` is on top of `cam-ui/ptz`, and the
`replace` names the top one. To update: rebase the branches onto the new
go2rtc tag in order, push, then
`go mod edit -replace github.com/AlexxIT/go2rtc=github.com/pkkid/go2rtc@<sha> && go mod tidy`.
Drop a row once upstream has its change (for `cam-ui/ptz`, a way to send
these K-commands; for `cam-ui/kvs`, an exported Kinesis client), and the
`replace` once no row is left.
