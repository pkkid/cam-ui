# M0: proof of concept

The maintainer runs this, on their own machine, against their own cameras.
Agents never run it. The goal is to learn which cameras play through
go2rtc's Wyze code (the code `streamd` will import), on which path, and how
fast, before any app code is written. It answers
[open questions](open-questions.md) 1, 2 and 13 and gives first hints for 4
and 11.

Time: about 30 minutes for part A. Part B is optional. Part C is M6's
stream path capture.

## What go2rtc does and does not do (v1.10.0)

Checked against go2rtc v1.10.0 (released 2026-11-29):

- Its Wyze source (`wyze://`) is **LAN only**: direct peer-to-peer to the
  camera's IP over TUTK with DTLS. The internet is used once, to sign in and
  load the camera list. There is no relay path.
- It needs firmware with DTLS. Its compatibility table lists v4, v3, v3 Pro,
  v2, Pan v1 to v3, Outdoor, Floodlight v1 and v2 and Doorbell v1 and v2 as
  TUTK.
- **Pan v4, Cam OG, OG Telephoto and OG (2025) use Gwell, which go2rtc does
  not support.** Doorbell Pro, Battery Doorbell, Duo Doorbell, Battery Cam
  Pro, Floodlight Pro and other newer models are listed as unknown.
- go2rtc can play Amazon Kinesis (KVS) WebRTC, but only from a signed URL
  that something else fetches from Wyze. It has no Wyze KVS signaling of
  its own. Our [stream server doc](architecture/stream-server.md) assumes
  the WebRTC path comes from go2rtc; it does not. Part B shows whether that
  path is worth building ourselves.

## Safety before you start

- When you add the account through the web UI, **go2rtc writes your Wyze
  email, password, API Key ID and API Key, plus each camera's IP, `uid` and
  `enr`, into `go2rtc.yaml` in plain text.** Run it from a folder you
  delete afterwards (`~/Private` works while it is unlocked), and delete the
  folder when you are done.
- The config below keeps the web UI and API on `127.0.0.1` and turns off the
  RTSP server. go2rtc lets any local process use its API without a password
  while it runs, so stop it when you finish.
- Keep camera names, MACs, IPs and pictures out of the results you paste
  back. Models, firmware versions and timings are fine.

## Part A: go2rtc against your cameras

1. Make a working folder and download go2rtc v1.10.0 from
   <https://github.com/AlexxIT/go2rtc/releases/tag/v1.10.0> (on this Linux
   machine: `go2rtc_linux_amd64`).

   ```bash
   mkdir -p ~/Private/cam-ui-m0 && cd ~/Private/cam-ui-m0
   curl -LO https://github.com/AlexxIT/go2rtc/releases/download/v1.10.0/go2rtc_linux_amd64
   chmod +x go2rtc_linux_amd64
   ```

2. Write `go2rtc.yaml` next to it:

   ```yaml
   api:
     listen: "127.0.0.1:1984"
   rtsp:
     listen: ""
   webrtc:
     listen: "127.0.0.1:8555"
   log:
     level: info
   ```

3. Start it: `./go2rtc_linux_amd64 -c go2rtc.yaml`, then open
   <http://127.0.0.1:1984/> in a browser.
4. **Add > Wyze**: enter your API Key ID, API Key, email and password
   (the Key ID and API Key come from Wyze's developer console). Note what
   happens if your account has a second factor: does it ask, fail, or skip
   it? That answers part of question 8.
5. Select every camera and add them. Then on the main page, for each
   camera, open the stream (**stream** link, WebRTC mode) and record a row
   in the results table:
   - **Plays:** yes, no, or flaky. If no, copy the error line from the
     go2rtc log (strip IPs and IDs).
   - **Start time:** seconds from opening the page to the first picture.
   - **Latency:** wave at the camera and watch the screen. Rough buckets
     are enough: under 0.5 s, about 1 s, 2 s or more.
   - **Codecs:** from the camera's **info** link on the main page (the
     producer's medias, for example `H264, AAC`).
   - **HD and SD:** edit the URL's `subtype=hd` to `subtype=sd` in the
     config, restart, and check both play.
6. **Many streams** (question 13): open
   `http://127.0.0.1:1984/stream.html?src=NAME1&src=NAME2&...` with all
   your cameras at once, then note browser CPU and GPU in your system
   monitor after a minute. Repeat with `subtype=sd` if you have time.
7. **Keys** (question 11), optional: if a camera updates firmware during
   the next weeks, re-add it and see whether its `enr` in `go2rtc.yaml`
   changed. Just yes or no.
8. Stop go2rtc and delete the folder:
   `rm -rf ~/Private/cam-ui-m0`.

## Part B (optional): the WebRTC path

Only worth doing if Part A leaves a camera you care about that does not
play (Gwell models, a v4 that refuses TUTK, a newer doorbell). go2rtc's
docs point at docker-wyze-bridge for fetching the Wyze KVS signaling URL.
Running the bridge to learn whether a camera plays over WebRTC is fine;
copying its code is not (it is AGPL).

If you try it, record per camera: plays over WebRTC yes or no, whether
your account has Cam Plus on that camera, start time and latency.

## Part C: stream paths (M6)

Run from a worktree on `milestone/M6` (the lead gives you one) once
M6.1 has merged. About 10 minutes. It answers questions 1 and 2 for M6:
which models Wyze offers WebRTC (KVS) for, and what each camera's P2P
fields say.

1. In a terminal:

   ```sh
   pnpm install
   pnpm wyze:capture --paths
   ```

   Answer the sign-in prompts. It prints only counts and `model<n>` lines,
   and writes `test/fixtures/wyze/paths/`. No video is opened.

   To skip the typing, set `WYZE_EMAIL`, `WYZE_PASSWORD`, `WYZE_KEY_ID` and
   `WYZE_API_KEY` for this one command only, loaded from your own secrets
   file, outside the repo (for example `set -a; . <your file>; set +a;
   pnpm wyze:capture --paths` in a subshell). The capture asks only for the
   ones missing and always asks for a second-factor code on the terminal;
   it prints `Using WYZE_EMAIL from the environment` and never a value. It
   still refuses to run without a terminal or under tests or CI. Only this
   capture and `cam-ui login` read these variables: never the app, the
   engine, MCP or tests.
2. Map the index to your models: `jq '.models | map_values(.product_model)'
   test/fixtures/wyze/paths/summary.json`.
3. With the app's real sign-in (the app open and signed in, so streams
   are running), the read-only status check: per model, each camera's
   state, path and error code only, never an id or name:

   ```sh
   jq -n --argjson cams "$(pnpm -s cam-ui run camera.list)" \
     --argjson st "$(pnpm -s cam-ui run stream.status)" \
     '[$st.result[] as $s | {model: ([$cams.result[] | select(.id == $s.camera) | .model][0]),
       state: $s.state, path: $s.path, code: $s.lastError.code}]
      | group_by(.model) | map({model: .[0].model, cameras: map({state, path, code})})'
   ```

4. Note, per model: which offline cameras play in the Wyze app, and on
   which network (same Wi-Fi, another VLAN, mobile data).
5. Review and commit the files as
   [captures.md](wyze-api/captures.md#the-paths-capture-m6) says, on
   `capture/wyze-paths`, and paste the notes from steps 3 and 4 into its
   PR.

## Results

Paste this back filled in; an agent folds it into
[open-questions.md](open-questions.md) and the docs it affects.

```text
go2rtc version: v1.10.0
Second factor on account: none | TOTP | SMS | email ; go2rtc sign-in: ok | failed (error)

| Model (as Wyze names it) | Firmware | Part A plays | Start s | Latency | Codecs | HD | SD | Part B WebRTC | Cam Plus | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wyze Cam v3 | 4.36.x | yes | 2 | <0.5 s | H264, PCM | yes | yes | - | no | |

All cameras at once: N streams, browser CPU __%, GPU __% (HD) / __% (SD)
```
