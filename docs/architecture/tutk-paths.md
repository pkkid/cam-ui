# TUTK remote paths (M6.3 spike)

A written spike, 2026-12-09: no product code, no real camera. It compares
three ways to reach a Wyze TUTK camera when the LAN path in
[stream-server.md](stream-server.md#wyze-source) fails, and ends with a
recommendation for M6.9. The maintainer's choice is recorded at the end.

Today `streamd` reaches a Wyze camera only by unicast to the IP Wyze last
reported, through go2rtc v1.10.0's `pkg/wyze` and `pkg/tutk/dtls`. That
fails when the IP is stale, when the camera sits on another subnet or VLAN,
behind client isolation, or on firmware that blocks TUTK. M6.5 to M6.7 add
Wyze's own WebRTC (KVS) path for the cameras that answer `get-streams`;
this doc asks what a TUTK-only remote path would add on top.

## What go2rtc v1.10.0 has

go2rtc carries two separate TUTK stacks. Both are MIT.

**Classic stack, `pkg/tutk`** (used by Xiaomi, not by Wyze). IOTC packets
with version byte `0x19`, SDK 3.3.0.6, scrambled with `TransCodePartial`.

- `conn.go` `Dial(host, uid, ...)`: if the host's port is `10001` it calls
  `connectRemote`, otherwise `connectDirect` (unicast to the camera,
  default port 32761).
- `session0.go` `connectRemote` treats the host as a TUTK master server:
  it sends `stageGetRemoteIP` (a 112-byte request carrying the UID and a
  random session id), reads the camera's IPv4 and port from bytes 38 to 43
  of the master's answer, points the connection at that address, then
  runs `stageRemoteAck` and `stageRemoteOK` with the camera itself. This
  is server-assisted P2P: the master only tells each side where the other
  is; media then flows camera to client directly.
- `stageGetPublicIP` and `stageRemoteReq` are defined in `ConnectByUID`
  but never sent. There is no relay code, no list of master servers (the
  caller supplies `host:10001`), and nothing in go2rtc builds such a URL:
  `10001` appears only in `conn.go` (and as the unrelated K-command id in
  `pkg/wyze`).
- `Read` drops packets from any IP but the current peer.

**DTLS stack, `pkg/tutk/dtls`** (what `pkg/wyze` uses). IOTC packets with
version byte `0x1a`, SDK 4.2.1.1 in the discovery body, scrambled with
`TransCodeBlob`, then DTLS with a PSK from `enr` and ChaCha20-Poly1305.
A second framing, `CC51` (magic `0x51cc`, port 46656, HMAC-SHA1 over the
UID and auth key), is used by some Wyze firmware.

- `conn_dtls.go` `DialDTLS(host, port, uid, authKey, enr, verbose)` runs
  `discovery()` and then the DTLS handshake. `pkg/wyze/client.go` passes
  the URL's host and port (default 32761).
- `discovery()` sends, every 100 ms for up to 5 s, an IOTC `0x0601`
  discovery request (88 bytes: UID, SDK version, session id, stage 1 and
  the auth key) to the camera's address, and a CC51 discovery to the same
  IP on 46656. It accepts the first `0x0602` (or CC51 `0x1002`) answer
  **whose source IP equals the address it dialed**, and adopts the
  answer's source port.
- The auth key sent in stage 1 is `CalculateAuthKey(enr, mac)`
  (`auth.go`): the first 6 bytes of SHA-256 of `enr` and the MAC, in
  base64 (8 characters). It is not the PSK, but it is derived from the
  camera key and goes on the wire only lightly scrambled.
- A comment in `discovery()` says some CC51 cameras answer on 46656 "even
  when UDP 32761 is only available for LAN broadcast discovery". That is
  the only hint in go2rtc that Wyze firmware answers a broadcast search.
- There is no master server query and no relay in this stack. Porting
  `connectRemote` to it is not a rename: the packet version, scrambling,
  SDK version and every offset differ, and nobody has published the 4.x
  master exchange.

## Public sources

| Source | Licence | What it tells us |
| --- | --- | --- |
| go2rtc v1.10.0 (`pkg/tutk`, `pkg/tutk/dtls`, `pkg/wyze`, `pkg/xiaomi`) | MIT | Everything in the section above. The only open, readable TUTK wire code. |
| [kroo/wyzecam](https://github.com/kroo/wyzecam) (`wyzecam/tutk/tutk.py`, `wyzecam/iotc.py`) | MIT | Wyze clients connect by UID alone through ThroughTek's proprietary SDK: `IOTC_Initialize2` reaches the "masters" by IP, then by predefined domain names; `IOTC_Connect_ByUID_Parallel` connects; `IOTC_Session_Check` reports `mode` 0 P2P, 1 Relay, 2 LAN. Error codes include `IOTC_ER_MASTER_NOT_RESPONSE`, `IOTC_ER_FAIL_SETUP_RELAY` and `IOTC_ER_NOT_SUPPORT_RELAY`. So all three modes exist on Wyze cameras, but the wire format lives inside a closed binary that Cam UI cannot ship, and wyzecam describes none of it. |
| docker-wyze-bridge | AGPL-3.0 | Not cited and nothing taken. It also drives the proprietary SDK, so it holds no wire description either. |
| wyzeapy | GPL-3.0 | Nothing on TUTK paths (it is cloud API only). |

No MIT, Unlicense or other permissive public source describes the master
exchange for SDK 4.x, the master host names Wyze's licence uses, or the
TUTK relay protocol at all.

## The options

### a. LAN search by UID broadcast

**Fixes:** a stale or wrong IP when the camera is on the same subnet as
Cam UI (DHCP moved it, Wyze has not seen a check-in). **Does not fix:**
another subnet or VLAN, client isolation, firmware that blocks TUTK.
Broadcasts do not cross routers.

**What go2rtc has:** the exact discovery packet, built by `msgDisco(1)`.
Only the destination and the source-IP filter are in the way.

**Public sources:** go2rtc's code and its CC51 comment. wyzecam confirms a
LAN mode exists, not how it searches.

**Protocol work and fork patch** (in `pkkid/go2rtc`, offered upstream,
listed in `streamd/PATCHES.md`):

- `dtls.DialDTLS` gains a search mode: send the stage 1 discovery to the
  directed broadcast address of each up IPv4 interface on port 32761 (Go
  sets `SO_BROADCAST` on UDP sockets on Linux, macOS and Windows), accept
  the first `0x0602` answer from any address, and adopt that address for
  the rest of the session exactly as unicast discovery adopts the port.
  The request names one UID, so only that camera should answer; the
  answer's UID is also checked if it carries one.
- The auth key question: by default the broadcast omits the auth key
  (stage 1 with the auth key field left empty). If the camera answers only with it,
  send it only on the interface whose subnet contains the IP Wyze last
  reported, and say so in security.md. CC51 needs no such choice: it
  sends an HMAC, not the key.
- `streamd/wyze.go`: when unicast discovery times out, search once before
  reporting `timeout`; a found camera plays with `route: "lan"` and keeps
  its found address until the source changes. No address or UID is
  logged. The engine's stale-IP refresh (#146) still runs after a failed
  search.
- Tests: a stub camera on loopback that answers discovery from a second
  loopback address (the broadcast target is injectable in tests).

**Only a real camera can prove:** that DTLS firmware answers a broadcast
(IOTC and CC51), whether it needs the auth key to answer, and what its
answer carries.

**Maintainer runbook step:** on a Linux machine on the same Wi-Fi as a
phone, run
`sudo timeout 60 tcpdump -l -n -q -i <iface> 'udp dst port 32761 and broadcast' 2>/dev/null | awk '{print $NF}' | sort | uniq -c`
and open one camera in the Wyze app on that phone (Wi-Fi on). Only packet
lengths and counts print, no addresses or payloads, and nothing is written
to disk. Expected if Wyze's own client searches by broadcast: a run of
88-byte packets (the size of `msgDisco`). Record the count and lengths.

**Size: S.** About 150 lines in the fork, 60 in `streamd`, plus tests;
two to three worker days.

### b. Server-assisted P2P through TUTK master servers

**Fixes:** a camera Cam UI cannot reach on the LAN but which can reach the
internet: another VLAN, client isolation, Cam UI away from home, as long
as both NATs allow a UDP hole punch (and, for a VLAN in the same home, the
router hairpins). **Does not fix:** symmetric NATs (that needs relay) or
firmware that blocks TUTK.

**What go2rtc has:** `connectRemote` for the classic 3.x stack only, with
the master address supplied by the caller.

**Public sources:** go2rtc's classic code; wyzecam shows Wyze's SDK
contacts masters by IP and then by built-in domain names. No permissive
source names Wyze's master hosts or describes the 4.x exchange.

**Protocol work and fork patch:**

- Learn the 4.x master exchange (version `0x1a`, `TransCodeBlob`, likely
  new offsets and possibly the auth key) fresh, from the maintainer's own
  packet captures of the Wyze app, since no public description exists.
  The DTLS handshake and everything after discovery stay as they are.
- Learn which master hosts Wyze's SDK uses (runbook step below), and keep
  them as a brand constant in the Wyze backend, passed in the source.
- Fork patch: `dtls.DialDTLS` gains a remote mode (master query, then
  discovery to the returned address with hole punching), plus a stub
  master in the tests. `streamd` reports `route: "direct"`.
- New secrets on the wire: the UID goes to ThroughTek's servers (the Wyze
  app already does this). security.md would name the master leg.

**Only a real camera can prove:** that Wyze's masters answer a client that
is not the official SDK, the 4.x message layout, that the punch works
through the maintainer's NAT, and that the camera accepts DTLS from a peer
outside its subnet.

**Maintainer runbook step:** on the router's DNS log (or `tcpdump -n -q
udp port 53` on the router), with the phone on cellular and Wi-Fi off,
open one camera in the Wyze app and note only the host names the camera
looks up and whether the camera then exchanges packets with any host on
UDP 10001. Record names and the yes or no; no addresses.

**Size: L, uncertain.** One to two weeks, most of it learning an
undocumented exchange from captures, with a real chance it does not work
(masters may refuse a non-SDK client or require licence fields).

### c. Relay through TUTK relay servers

**Fixes:** everything b fixes, plus symmetric NATs, because ThroughTek's
servers forward the media. **Does not fix:** firmware that blocks TUTK.

**What go2rtc has:** nothing. No relay code in either stack.

**Public sources:** only the existence of relay mode and its error codes
(wyzecam). Nothing describes the relay protocol.

**Protocol work and fork patch:** everything in b, plus the relay
allocation through the master, the relay framing, and keepalives, all
learned from captures of a closed client. Media would leave the home
through a third party's server.

**Only a real camera can prove:** all of it.

**Maintainer runbook step:** on the router, with the phone on cellular,
open one camera in the Wyze app for 30 seconds and capture only the
camera's UDP peers, printed as port and packet count (`tcpdump -n -q -i
<lan> udp and host <camera> | awk ...`, run by the maintainer, not
recorded). Note only whether the peer carrying the video is the phone's
carrier address (P2P), a fixed server (relay) or a STUN or TURN port 3478
(KVS). Record that one word per model.

**Size: XL, not feasible today.** No source to work from; the whole
protocol would be reverse engineered from a closed SDK's traffic.

## Comparison

| | a. LAN search | b. Master-assisted P2P | c. TUTK relay |
| --- | --- | --- | --- |
| Fixes stale IP, same subnet | Yes | Yes | Yes |
| Fixes another VLAN, isolation, away from home | No | Usually | Yes |
| go2rtc code to start from | Discovery packet, as is | Classic 3.x only | None |
| Public description for Wyze's stack | Enough | None for 4.x or master hosts | None |
| Third party in the path | None | ThroughTek masters (signaling) | ThroughTek relays (media) |
| `route` | `lan` | `direct` | `relay` |
| Size | S | L, uncertain | XL, not feasible |

The WebRTC path (M6.5 to M6.7) already covers the remote cases through
Wyze's own service for every model that answers
`get-streams`. b and c only add value for a camera that plays remotely in
the Wyze app but gets no answer from `get-streams`; the M6.1 capture will
show whether any of the maintainer's models are like that.

## Recommendation

**Build option a in M6.9 (size S, two to three worker days); move b to
M7, to start only if the M6.1 capture and M6.5 show a TUTK model that
plays remotely in the Wyze app but does not answer `get-streams`; do not
plan c.**

- a is small, keeps traffic on the LAN, needs no third party, and builds
  on go2rtc's own packet. It shortens the stale-IP case #146 handles with
  Retry and a DHCP hint, without waiting for Wyze to see a check-in.
- b depends on facts no permissive source gives (4.x master exchange,
  Wyze's master hosts) and would be learned from captures; KVS covers the
  same cameras for most models with a protocol go2rtc already implements.
- c has no source at all and puts video through a third party's relay.

For M6.9 under this recommendation, its done-when line "a MANUAL line
covers a camera on another VLAN" becomes "a MANUAL line covers a camera
whose Wyze-reported IP is stale on the same subnet", and the route stays
`lan`.

## Maintainer's choice

Pending. The lead records the choice here and in M6.9's block in
[roadmap.md](../roadmap.md).
