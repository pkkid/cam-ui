# streamd patches

go2rtc is pinned to a tagged release in `go.mod` (v1.10.0). A fix that is
not upstream yet is carried as a `replace` to a fork under `pkkid/`, listed
here with its upstream PR, and dropped when upstream merges it
([stream-server.md](../docs/architecture/stream-server.md#what-it-is-built-from)).

| Patch | Fork | Upstream PR | Why |
| --- | --- | --- | --- |
| `wyze.Client.WriteIOCtrl(frame)`: sends one HL K-command frame over the camera's session (`pkg/wyze/ioctrl.go`, one method and a test, on top of v1.10.0) | [pkkid/go2rtc@`cam-ui/ptz`](https://github.com/pkkid/go2rtc/tree/cam-ui/ptz) (f5319ff) | none yet; upstream's PTZ PRs #2761, #2762, #2779 cover it once merged | Pan and tilt (`ptz.go`) send K-commands go2rtc does not wrap over the session that is already streaming; v1.10.0 keeps that session private |

To update: rebase the branch onto the new go2rtc tag, push, then
`go mod edit -replace github.com/AlexxIT/go2rtc=github.com/pkkid/go2rtc@<sha> && go mod tidy`.
Drop the `replace` and this row once upstream exports a way to send
these.
