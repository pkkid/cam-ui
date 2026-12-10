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
A second framing, `CC51` (magic `0x51cc`, port 46656, a 20-byte
HMAC-SHA1 keyed with the UID and auth key over the 28-byte header), is used
by some Wyze firmware.

- `conn_dtls.go` `DialDTLS(host, port, uid, authKey, enr, verbose)` runs
  `discovery()` and then the DTLS handshake. `pkg/wyze/client.go` passes
  the URL's host and port (default 32761).
- `discovery()` sends, every 100 ms for up to 5 s, an IOTC `0x0601`
  discovery request (88 bytes: UID, SDK version, session id, stage 1 and
  the auth key) to the camera's address, and a CC51 discovery to that
  address and, when the port differs, to the same IP on 46656. It accepts the first `0x0602` (or CC51 `0x1002`) answer
  **whose source IP equals the address it dialed**, and adopts the
  answer's source port.
- The auth key sent in stage 1 is `CalculateAuthKey(enr, mac)`
  (`auth.go`): the first 6 bytes of SHA-256 of `enr` followed by the
  uppercased MAC, in base64 (8 characters) with `+`, `/` and `=` replaced
  by `Z`, `9` and `A`. It is not the PSK, but it is derived from the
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
| [kroo/wyzecam](https://github.com/kroo/wyzecam) (`wyzecam/tutk/tutk.py`, `wyzecam/iotc.py`) | MIT | Wyze clients connect by UID alone through ThroughTek's proprietary SDK: `IOTC_Initialize2` reaches the "masters" by IP, then by predefined domain names; `IOTC_Connect_ByUID_Parallel` connects; `IOTC_Session_Check` reports `mode` 0 P2P, 1 Relay, 2 LAN. Error codes include `IOTC_ER_MASTER_NOT_RESPONSE`, `IOTC_ER_FAIL_SETUP_RELAY` and `IOTC_ER_NOT_SUPPORT_RELAY`. So the SDK Wyze clients use exposes all three modes (which models and
firmware allow each is unproven), but the wire format lives inside a closed binary that Cam UI cannot ship, and wyzecam describes none of it. |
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

- `dtls.DialDTLS` gains a search mode, IOTC framing only (CC51 search
  waits until a camera is shown to need it): send the stage 1 discovery
  to the directed broadcast address of each up IPv4 interface on port
  32761 (Go sets `SO_BROADCAST` on UDP sockets on Linux, macOS and
  Windows) for the usual 5 s, and collect every `0x0602` answer from an
  address inside that interface's subnet (and naming the UID, if the
  answer carries one). An answer is only a candidate: the DTLS handshake
  with the PSK from `enr` is what authenticates the camera. Candidates are
  tried in arrival order; a failed handshake moves to the next, and none
  left is `timeout`. The winner's address is used for the rest of the
  session, as unicast discovery adopts the port.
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
IOTC discovery, whether it answers with the auth key field empty, and what
its answer carries. The runbook step below shows only that Wyze's own
client searches this way and that the camera answers it; the empty auth
field and the handshake after a search are MANUAL lines of M6.9 itself,
run on the built feature.

**Maintainer runbook step:** on the router (or any host that sees the LAN
bridge, OpenWrt or similar), set `CAM` to the camera's LAN IP in the shell
only, then run

```sh
sudo timeout 60 tcpdump -l -n -q -i <lan> \
  "udp and ((dst port 32761 and broadcast) or (src host $CAM and src port 32761))" 2>/dev/null \
  | awk -v c="$CAM" '{d = (index($3, c ".") == 1) ? "camera-answer" : "broadcast"; print d, $NF}' | sort | uniq -c
```

and open that camera in the Wyze app on a phone on the same Wi-Fi. Only
a direction word, packet lengths and counts print; no address, name or
payload, and nothing is written to disk. Expected if option a can work:
`broadcast 88` lines (the size of `msgDisco`) and `camera-answer` lines.
Record those lines only.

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

- Learn the 4.x master exchange (port unverified: 10001 is proven only
  for the classic stack; version `0x1a`, `TransCodeBlob`, likely
  new offsets and possibly the auth key) fresh, from the maintainer's own
  packet captures of the Wyze app, since no public description exists.
  The DTLS handshake and everything after discovery stay as they are.
- Learn which master hosts Wyze's SDK uses (from the maintainer's own
  capture, never recorded in the repo until a public source names them),
  and keep them as a brand constant in the Wyze backend, passed in the
  source.
- Fork patch: `dtls.DialDTLS` gains a remote mode (master query, then
  discovery to the returned address with hole punching), plus a stub
  master in the tests. `streamd` reports `route: "direct"`.
- New secrets on the wire: the UID goes to ThroughTek's servers (the Wyze
  app already does this). security.md would name the master leg.

**Only a real camera can prove:** that Wyze's masters answer a client that
is not the official SDK, the 4.x message layout, that the punch works
through the maintainer's NAT, and that the camera accepts DTLS from a peer
outside its subnet.

**Maintainer runbook step:** on the router, set `CAM` to the camera's
LAN IP in the shell only, then run

```sh
sudo timeout 60 tcpdump -l -n -q -i <lan> \
  "udp and src host $CAM and not dst net 10.0.0.0/8 and not dst net 172.16.0.0/12 and not dst net 192.168.0.0/16" 2>/dev/null \
  | awk '{n = split($5, a, "."); sub(":", "", a[n]); print "port", a[n]}' | sort | uniq -c
```

and, with the phone on cellular and Wi-Fi off, open that camera in the
Wyze app. It prints only the internet-side UDP ports the camera sends to
and packet counts; no address, name or payload. Expected if the camera
uses master-assisted signaling: a few small exchanges on one or two fixed
ports before the media. Record the port lines; whether one of them is a
TUTK master stays unverified until the M6.9 worker's stub matches it.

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

**Maintainer runbook step:** on the phone, with Wi-Fi off, look up its
cellular public IP on any what-is-my-IP page. On the router, set `CAM` to
the camera's LAN IP and `PHONE` to that address in the shell only, then
run

```sh
sudo timeout 30 tcpdump -l -n -q -i <lan> "udp and src host $CAM" 2>/dev/null \
  | awk -v p="$PHONE" '{n = split($5, a, "."); h = a[1]"."a[2]"."a[3]"."a[4]; k = (h == p) ? "to-phone" : "to-other"; b[k] += $NF} END {for (k in b) print k, b[k]}'
sudo timeout 30 tcpdump -l -n -q -i <lan> "udp and src host $CAM and udp[12:4] = 0x2112a442" 2>/dev/null | wc -l
```

while the Wyze app shows that camera. The first prints only two byte
totals, the second a count of STUN packets (magic cookie `0x2112a442`);
no address, name or payload. Read it as: most bytes `to-phone` is P2P;
most bytes `to-other` with STUN packets is TURN, so KVS; most bytes
`to-other` with no STUN is probably TUTK relay; anything else is
`unknown`. Record that one word per model.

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

**Option a**, chosen by the maintainer after M6.3 (#163), and built in
M6.9 (#156): the fork branch `cam-ui/lan-search` in `streamd/PATCHES.md`,
and [stream-server.md](stream-server.md#wyze-source). As built, the
search never sends the auth key (no camera has yet been shown to need
it, so security.md has nothing new to say); the empty auth field and the
handshake after a search are M6.9's MANUAL lines.

**Option b** moves to M7, to start only if the M6.1 capture shows a TUTK
model that plays remotely in the Wyze app but has no `get-streams`
answer. **Option c** is not planned.
