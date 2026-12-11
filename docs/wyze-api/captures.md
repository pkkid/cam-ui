# Wyze response captures

Real Wyze response shapes, captured read-only, so the client and the fake
(`test/fake-wyze/`) map what Wyze really sends rather than what open source
clients say it sends ("capture before mapping", [roadmap](../roadmap.md)).
The shapes live in [test/fixtures/wyze/](../../test/fixtures/wyze/README.md).

## What the script does

`pnpm wyze:capture` (`scripts/wyze-capture.mjs`) is standalone: it imports
no app code.

1. Refuses to start without a terminal (stdin and stdout both TTYs), or
   when `CI` or `VITEST` is set.
2. Asks for email, password, Key ID and API Key on the terminal, reading
   raw keystrokes with no line history. Only the email is echoed.
3. Signs in once (`POST /api/user/login` as go2rtc v1.10.0 does, password
   hashed as Wyze expects). If Wyze asks for a second factor it sends the
   SMS code request (`POST /user/login/sendSmsCode`, for `PrimaryPhone`) or
   uses the authenticator app (`TotpVerificationCode`), asks for the code,
   and sends it to `POST /user/login` (as wyze-sdk does). A failed sign-in
   is never retried: the script saves the error's shape and stops.
4. Calls `POST /app/v2/home_page/get_object_list` once.
5. For one camera of each model (up to 8; devices whose `product_type`
   reads like a camera, doorbell or floodlight), calls
   `POST /app/v2/device/get_device_Info` and
   `POST /app/v2/device/get_iotc_info`.
6. For the same camera, asks for its events over the last 24 hours (10 at
   most, newest first): `POST /app/v4/device/get_event_list` on the
   app-core host (`app-core.cloud.wyze.com`), signed. If that answers
   anything but a list, it also tries the unsigned
   `POST /app/v2/device/get_event_list` on the API host, the call wyze-sdk
   and wyzeapy make, and keeps both shapes.
7. For every other camera, calls `get_device_Info` once
   more and keeps only its `property_list` (see `properties.json` below).

Requests are 3 seconds apart, about 20 a minute. Nothing else is called;
nothing on any camera changes, and no thumbnail or clip is fetched (the
event list carries their URLs; the script keeps only their file type).

### The signed request

Written fresh from how public clients (wyzeapy, wyze-sdk) describe the
Wyze app's signed calls; no AGPL code was read, and it matches the app's
own client (`src/core/brands/wyze/signing.ts`). The body is compact JSON
with sorted keys and a `nonce`; `User-Agent` is the app info; headers `appid` (`9319141212m2ik`), `appinfo`
(`wyze_android_2.50.6.9`), `phoneid`, `access_token`, `requestid` (MD5 of
the MD5 of the nonce) and `signature2`: HMAC-MD5 over the exact body text,
keyed with the hex MD5 of the access token followed by the app's public
signing secret. The body sends the camera's MAC as both `device_id_list`
and `device_mac_list`, since public clients disagree on the name. Neither
the path nor the signature has been seen working: the first run's
`get_event_list.<model>.json` shows whether Wyze accepted it. The password, tokens and keys stay in the
script's memory and are gone when it exits.

## What it writes

One JSON file per response, `{ endpoint, captured, response }`, where
`response` is the shape:

- Every value becomes its type: `string`, `integer`, `number`, `boolean`,
  `null`, with a hint that never carries the value: `string:empty`,
  `string:ipv4`, `string:url`, `string:digits`, `string:hex`.
- Kept as is, only for these Wyze-set fields and only in these forms:
  `product_model` and `device_model` as an upper-case code (`HL_CAM4`,
  `WYZEC1-JZ`, no long hex or digit runs); `product_type` as one
  capitalised word (`Camera`); `code`, `errorCode` and `error_code` as up
  to six digits; `mfa_options` and `mfa_type` only when a known kind
  (`TotpVerificationCode`, `PrimaryPhone`, `Email`). In an object with a
  property id `pid` (`P3`), the `pid` and a `value` that is a small number
  (`1`, `"3"`).
- Object keys are kept only when they read like Wyze field names
  (lower-case start, no digit pairs) or property ids, and contain no value
  Wyze returned outside an enum field. Any other key (a MAC, id or camera
  name used in a map key) becomes `<key>`.
- Events: `event_value`, `event_category`, `event_type`, `event_tag`,
  `tag`, `tag_list`, `type` (a `file_list` entry: image or video),
  `file_type`, `media_type` and `read_state`, only inside an `event_list`,
  as numbers of up to six
  digits; `content_type` and `mime_type` as a media type (`image/jpeg`).
  A URL becomes `string:url`, or `string:url:<ext>` when its path ends in a
  media extension (`jpg`, `mp4`, `m3u8` and a few more), so the media kind
  survives without the URL. Ids, MACs, names and times become their type.
- Arrays keep one entry per distinct shape, so twenty cameras of three
  models become about three entries.

### properties.json

One more file, `{ endpoint, captured, cameras }`, where `cameras` maps
`<model>#<n>` (`HL_CAM4#2`) to `{ "<property id>": value }` for every
camera. A value is kept only when it is a small number; anything else is
its type. Cameras of one model are numbered in MAC order, so a camera keeps
its label between runs (the MAC is never written). Its own check allows
only labels, property ids, small numbers and type markers.

If a `properties.json` is already there, the run renames it
`properties.before.json` first, then prints what changed. To compare any
two files offline:

```sh
pnpm wyze:capture --diff test/fixtures/wyze/properties.before.json test/fixtures/wyze/properties.json
```

It prints one line per camera, such as `HL_CAM4#1: P50 2 -> 1` or
`no change`. `--diff` reads only the two files (no sign-in, no network)
and refuses a file holding anything but ids and small values.

Redaction runs once every response is in, so a value returned anywhere (a
camera name) is never kept in a key elsewhere. Before writing, each file is
checked against an allowlist: every value must be a type marker or exactly
the enum kept at that place, and nothing the maintainer typed, nor a token,
may appear anywhere. Otherwise nothing is written and the script fails with
"Refusing to write". Requests never follow redirects, and a failed request
prints a fixed line, never the error's text. The tests (`scripts/wyze-capture.test.ts`) run the whole capture
over invented responses with a planted value in every field and find none
in the output.

## Running it (maintainer only)

Agents and tests never run it against Wyze. On your own machine, in a
terminal, from a clean checkout of the milestone branch:

```sh
pnpm install
pnpm wyze:capture
```

Answer the prompts. It prints only progress (counts and model names) and
writes into `test/fixtures/wyze/`.

## Reviewing and pushing it

1. `git status` and `git diff -- test/fixtures/wyze/`: only `*.json`
   files should be new or changed.
2. Read every file. Look for anything that is yours: a camera or group
   name, an email, a MAC, an IP, an SSID, a time zone, a token, a URL. The
   only literal values should be model names, product types, codes,
   second-factor kinds and property ids with small numbers. A quick scan:

   ```sh
   grep -rhoE '"[^"]*"' test/fixtures/wyze/*.json | sort -u
   ```

3. If anything looks wrong, delete the files (`git clean -f test/fixtures/wyze/`
   leaves the README) and file an issue describing the field, not its value.
4. Otherwise commit and push on a branch off the milestone branch:

   ```sh
   git switch -c capture/wyze-shapes origin/milestone/M3
   git add test/fixtures/wyze/*.json
   git commit -m "Wyze response shapes from pnpm wyze:capture"
   git push -u origin capture/wyze-shapes
   ```

   and open a PR into `milestone/M3`. M3.11 maps from these files and
   fills the "checked" dates in [endpoints.md](endpoints.md).

## What the first capture showed (2026-12-05)

Six files: `login.json`, `get_object_list.json`, and `get_device_Info` and
`get_iotc_info` for `HL_CAM4` and `WYZE_CAKP2JFUS`. What they changed is
in [endpoints.md](endpoints.md#what-the-capture-showed): the list and
`get_device_Info` carry every P2P key, and `get_iotc_info` answered a
gateway error, so Cam UI asks `get_device_Info` when it lacks keys.
M3.11 reshaped the fake to these files; `test/fake-wyze/shapes.test.ts`
keeps it there.

## The events and properties capture (M5)

For M5 the maintainer runs the capture twice from `milestone/M5`, with a
setting toggled between the runs:

1. `pnpm wyze:capture`.
2. In the Wyze app, change night vision, the status light, flip (rotate
   the image) and, where a camera has one, the spotlight, noting which
   camera and model got which change and the old and new setting.
3. `pnpm wyze:capture` again. It prints the property changes per camera.
4. Review as above (the `get_event_list` files too), then commit the JSON
   files, `properties.json` and `properties.before.json` included, on
   `capture/wyze-events` off `origin/milestone/M5` and open a PR into
   `milestone/M5`, with the setting changes from step 2 in its description.

M5.9 maps events and M5.10 maps the controls from that commit. The
maintainer's run of 2026-12-06 (PR #138, landed with M5.9) answered the
signed event call with a list for both models; what it showed is in
[endpoints.md](endpoints.md#events) and open question 10. The fake answers
the same shapes, and `shapes.test.ts` also checks its `property_list` ids
and value forms per model against `properties.json`.

## The paths capture (M6)

`pnpm wyze:capture --paths` asks which stream paths each camera model
offers, for M6's WebRTC (KVS) path. Same terminal-only start, refusals
(no TTY, `CI` or `VITEST` set) and single sign-in as above. Then:

1. `get_object_list` once (not written; only its P2P fields are kept).
2. For one camera of each model (an online one when the model has one, up
   to 8): `get_device_Info`, then `POST /app/v4/camera/get-streams`, the
   call the Wyze app and web app make for a camera's WebRTC stream info.
   The body is `device_list: [{ device_id, device_model, provider:
   "webrtc", parameters: { use_trickle: true } }]` plus a `nonce`, as
   wyzeapy (GPL-3.0, read for behaviour only; written fresh) describes it.
   It is sent first in M5's signed Android form on the app-core host (the
   same headers as the event call). Only if Wyze refuses that (anything but
   a `data` list) is it sent again in the web app's form on
   `app.wyzecam.com`: app id `strv_e7f78e9e7738dc50`, app info
   `wyze_web_2.3.1` and that app's public signing secret, the same
   HMAC-MD5 scheme (decided at M5.R). The mars host is not called: no
   public non-AGPL source describes a request to it, and M6.5 settles its
   row in [endpoints.md](endpoints.md).

No websocket is opened, no SDP is sent, and nothing on any camera is
changed. Asking for the stream info may make the camera open its side of a
signaling channel, which closes again when nobody connects (M5.R, question
5).

### What it writes

Into `test/fixtures/wyze/paths/` (a folder of its own, so the default
capture's files and `shapes.test.ts` are untouched). Models are indexed:
file names and progress lines say `model1`, never the model name.

- `model<n>.get-streams.<android|web>.json`: each answer's shape, as
  above, plus: `iot-device::iot-state` and `iot-device::iot-power` keys
  and their small values; a URL as its scheme and, for a Kinesis host,
  only its suffix (`string:url:wss:kinesisvideo.us-west-2.amazonaws.com`,
  any other host `other`); an ICE server URL as its scheme and transport
  (`string:ice:turn:udp`); a number under an expiry key as
  `integer:epoch_s`, `integer:epoch_ms` or `integer:seconds`. The
  signaling URL, its query, client ids, ICE usernames and credentials,
  ARNs, MACs and IPs become their type.
- `summary.json`: per `model<n>`, the model code, how many cameras of it
  and how many online, and:
  - `p2p`: `p2p_type`, `dtls`, `main_device_dtls`, `conn_state` (small
    numbers), whether `public_ip` is present (never its value), and the
    firmware cut to three parts (`4.36.11`), so a build number never reads
    like an IP;
  - `streams`: the form that answered (`android`, `web` or null), each
    form tried with its code, online and power, the number of ICE servers
    and their schemes (`stun`, `turn`, `turns`) with counts, the signaling
    URL's scheme and host suffix, the names of its `X-Amz-*` query keys,
    `X-Amz-Expires` in seconds, and minutes until the answer's expiry
    field.

Each file passes an allowlist before anything is written (`checkStreamsShape`,
`checkPathsSummary`); otherwise nothing is written. The tests run `--paths`
against a stub server with planted signaling URLs, AWS query credentials,
TURN usernames and passwords, client ids, MACs, IPs and names, and find
none in the files or progress lines.

### Running and reviewing it (maintainer)

Steps in [M0, part C](../m0-proof-of-concept.md#part-c-stream-paths-m6).
Review as above (`git diff -- test/fixtures/wyze/paths/`; the only literal
values are model codes, codes, small numbers, firmware to three parts,
`X-Amz-*` key names and the markers), then commit on `capture/wyze-paths`
off `origin/milestone/M6`. It lands inside M6.5, which updates the fake
to match.

### What it proved (M6.5)

The run of 2026-12-10 is committed (#175), and the Wyze backend now calls
`get-streams` for a camera's `kvs:` source (M6.5). It showed:

- The signed Android form on the app-core host answered (`code` `1`, a
  `data` list) for both captured models, so the web form was not needed
  and the mars host is not needed either.
- The signaling URL is a presigned `wss:` URL on
  `kinesisvideo.us-west-2.amazonaws.com`; the client id rides in its
  `X-Amz-ClientId` query key, not a field of its own.
- The answer has no expiry field; the URL's lifetime comes from
  `X-Amz-Date` plus `X-Amz-Expires` (1800 seconds in the capture).
- Five ICE servers per camera: three STUN, two TURN.

Still uncaptured, as `MANUAL:` checks: what `get-streams` answers for an
offline camera, and how long the TURN credentials last.

## Unverified

The second-factor calls (the SMS code request, the TOTP `verification_id`)
follow public client behaviour and have not been seen live: the first
capture's account had no second factor. If a later login shape shows a kind
the script does not know, it saves that shape and stops, and the next
change adds it. The script records bodies only, so HTTP statuses and
rate-limit headers are not captured either. The signed app-core event call
(path, body field names, signature) followed public client descriptions;
the run of 2026-12-06 showed Wyze accepts it.
