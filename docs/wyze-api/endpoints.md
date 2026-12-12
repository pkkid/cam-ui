# Wyze API endpoints

What Cam UI expects to call. Compiled from public open source clients
(go2rtc's `pkg/wyze`, `wyze-sdk`, and reading `docker-wyze-bridge` for
behaviour only, since it is AGPL), then checked against the maintainer's
read-only capture of 2026-12-05 ([captures.md](captures.md), shapes in
`test/fixtures/wyze/`) and the events and properties capture of
2026-12-06. Rows a capture covered say "checked" with its date;
the others say why they were not captured and still follow public
clients. `test/fake-wyze/shapes.test.ts` holds the fake to the captured
shapes.

## What the capture showed

- **Envelope.** App host answers are `{ code: "1", ts, msg, data, traceId }`;
  `code` is a string. Only the success code was seen: the rate-limit code
  (`1015`), the device codes (`3001`, `3002`), the parameter codes and the
  sign-in `errorCode`s are still from public clients.
- **`get_object_list`.** `data` holds `device_list`, `device_group_list`
  (groups with `device_list` entries of `device_mac` and `product_model`)
  and `device_sort_list` (`mac`). Each device has `enr`, `mac`, `nickname`,
  `product_model`, `product_type`, `firmware_ver`, `conn_state` and
  `conn_state_ts` at the top, and `p2p_id`, `ip`, `dtls`,
  `main_device_dtls`, `p2p_type`, `power_switch`, `ssid`, `public_ip` and
  `camera_thumbnails` in `device_params`. So the list alone gives every
  detail a LAN TUTK stream needs.
- **`get_device_Info`.** `data` carries the same keys at its top level
  (`p2p_id`, `enr`, `ip`, `dtls`, `mac`, `product_model`, ...) plus
  `property_list` (`pid`, `value` as a string, `ts`) and `device_setting`.
  It takes its own `sc`/`sv` pair (`SC_SV_BY_PATH` in `client.ts`).
- **`get_iotc_info`.** Answered a gateway error body, not the envelope:
  `{ timestamp, path, status, error, requestId }` (Spring style). The
  request was go2rtc v1.10.0's (`GetP2PInfo`: the common fields with the
  default `sc`/`sv` and `device_mac`) plus `device_model`. go2rtc never
  calls `GetP2PInfo` itself, so nothing shows a request that works. Cam UI
  still tries it, treats the error as a refusal, and asks `get_device_Info`
  for the keys instead (`sources.ts`). The HTTP status was not captured;
  the fake answers 400.
- **Property ids** seen on `HL_CAM4` and `WYZE_CAKP2JFUS`: `P1` to `P5`,
  `P18` to `P21`, `P30`, `P1001` to `P1081`, `P1301` to `P1312`, `P1622`,
  `P1623`, `P1901`, `P3000`. `P6`, `P7`, `P13` and `P50` (older tables)
  were not among them, so nothing uses them.
- **`get-streams`** (path capture, 2026-12-10, `test/fixtures/wyze/paths/`).
  `POST /app/v4/camera/get-streams` on app-core, signed with M5's Android
  scheme, answered `code` "1" for `HL_CAM4` (3 cameras, firmware 4.52.x)
  and `WYZE_CAKP2JFUS` (5 cameras, firmware 4.36.x). The web form was never
  needed, and the mars host was not called. Both models showed `p2p_type`
  3, `dtls` 1, `main_device_dtls` 0, `conn_state` 1 and a `public_ip`.
  Details under [Streaming](#streaming).
- **`get_event_list`** (second capture, 2026-12-06). The signed app-core
  call answered the envelope with `code` "1": `data.event_list` and
  `data.next_page`. The fields and the codes Cam UI maps are under
  [Events](#events).

## Hosts

| Host | Used for |
| --- | --- |
| `https://auth-prod.api.wyze.com` | Sign-in, token refresh |
| `https://api.wyzecam.com/app` | Device list, properties, actions, P2P info |
| `https://app-core.cloud.wyze.com/app` | Newer endpoints (events), signed requests (`signature2` header, see architecture/wyze-client.md). **Checked 2026-12-06** with `get_event_list` |
| `https://wyze-mars-service.wyzecam.com` | **Not needed** (path capture, 2026-12-10): `get-streams` on app-core answered for every captured model, so Cam UI never calls this host. Public clients used it for KVS credentials before `get-streams` |

## Sign-in

| Endpoint | Body or headers | Effect | Notes |
| --- | --- | --- | --- |
| `POST /api/user/login` (auth host) | `email`, `password` (MD5 three times, hex); headers `keyid`, `apikey`, app UA | write | **Checked 2026-12-05** without a second factor: `access_token`, `refresh_token`, `user_id`, and `mfa_options`, `mfa_details`, `sms_session_id`, `email_session_id` all null. May answer that a second factor is needed (TOTP or SMS), then is called again with the code. Strictly rate limited |
| Second factor: `POST /user/login/sendSmsCode`, then the code to `POST /api/user/login` (the fake and the client) or `POST /user/login` (wyze-sdk, the capture script) | `mfa_type`, `verification_id`, `verification_code` | write | **Not captured:** the maintainer's account has no second factor. Which route takes the code is not confirmed; Cam UI keeps `/api/user/login` |
| `POST /app/user/refresh_token` (app host) | `refresh_token` | write | **Not captured:** the capture script never refreshes (it would replace the maintainer's tokens). Access token code 2001 means expired, also unconfirmed |

## Devices

| Endpoint | Effect | Notes |
| --- | --- | --- |
| `POST /app/user/get_user_info` | query | **Not captured:** the script does not call it. The account's email and name; where Wyze reports Cam Plus (the fake's `cam_plus`) is a placeholder |
| `POST /app/v2/home_page/get_object_list` | query | **Checked 2026-12-05.** Every device with `product_model`, `mac`, `nickname`, `enr`, `conn_state`, and `device_params` (`ip`, `p2p_id`, `dtls`, `power_switch`, thumbnails) |
| `POST /app/v2/device/get_device_Info` | query | **Checked 2026-12-05.** One device's details: P2P keys (`p2p_id`, `enr`, `ip`, `dtls`) and `property_list`. Its own `sc`/`sv`. Cam UI's source of keys the list lacks |
| `POST /app/v2/device/get_iotc_info` | query | **Checked 2026-12-05: answered a gateway error** (above). Tried first for keys the list lacks; on any refusal Cam UI asks `get_device_Info` |
| `POST /app/v2/device/set_property` | write | **Not captured (writes are never run by agents).** From wyzeapy: `device_mac`, `device_model`, `pid`, `pvalue` (a string), plus the common fields. Ids per model in `wyze/properties.ts` (table below). Sent as a write: one at a time, never retried |
| `POST /app/v2/auto/run_action` | write or disruptive | **Not captured (writes are never run by agents).** From wyze-sdk and wyzeapy: `provider_key` (the product model), `instance_id` (the MAC), `action_key`, `action_params` `{}`, `custom_string` `""`. Keys Cam UI sends: `power_on`, `power_off` (wyze-sdk, wyzeapy), `restart` (wyze-sdk's camera models), `siren_on`, `siren_off` (wyzeapy). wyzeapy sends `floodlight_on`/`off` only for a model Cam UI does not list, and spotlights only through a newer device-management API for models Cam UI does not play, so neither is used. Never retried |

### Property ids

What Cam UI reads and writes, per model in `src/core/brands/wyze/properties.ts`
(the only place ids appear). Sources: wyze-sdk (Unlicense) and wyzeapy,
read for facts only. A model gets a control only from an entry there:
power, notifications and motion detection for every played model
(wyzeapy sends them for any camera on its legacy path; doorbells get no
power), restart only for wyze-sdk's camera models, hardware controls
(siren, floodlight) only for models the capture or a client names.
`properties.test.ts` holds the captured models to the captured ids.

| Property | Id | Values | Route | Source |
| --- | --- | --- | --- | --- |
| Notifications | `P1` | 1 on, 0 off | `set_property` | wyzeapy; captured on both models |
| Power | `P3` | 1 on, 0 off | read only; set with `run_action` `power_on` / `power_off` | wyze-sdk, wyzeapy; captured |
| Online | `P5` | 1 online | read only, not used | wyze-sdk, wyzeapy; captured |
| Motion detection | `P1047` and `P1001` | 1 on, 0 off | `set_property` both, `P1047` first; read `P1047` | wyzeapy (wyze-sdk names `P1047`); captured |
| Siren | `P1049` | 1 on, 2 off | read only; set with `run_action` `siren_on` / `siren_off` | wyzeapy; captured on both models (value 2) |
| Floodlight (accessory) | `P1056` | 1 on, 2 off | `set_property`, `HL_CFL2` only | wyzeapy; captured on both models (value 2). Unverified on an `HL_CFL2`: a public note says it does not switch that lamp (see Camera session settings) |
| Spotlight | `P1063` | 2 on, 1 off in the capture | Unsupported | The 2026-12-06 capture on `HL_CAM4` (#138) showed this property changing with the mobile control. The property can also update while the physical lamp remains off. Cam UI no longer sends the inferred write. |
| Outdoor cam motion | `P1029` | 1 on, 0 off | not used (`set_property_list`) | wyzeapy |

Not mapped, so no camera gets them from the cloud: night vision, status
light, flip and spotlight on every model.
On `HL_CAM4` night vision, status light, flip (rotate 180) and the Wyze
logo are **not in `property_list`** (capture of 2026-12-06: the maintainer
changed all four between two runs and no id moved but the spotlight's
`P1063`), so they need the P2P session, not `set_property` (see
[Camera session settings](#camera-session-settings)). The capture
showed no control changes on `WYZE_CAKP2JFUS`. Older tables (and this
doc before M4) gave `P1` as the status light and `P3` as night vision; both public clients read
them as notifications and power, and the capture's values fit that.

### Camera session settings

Night vision, status light, flip and the logo would go over the camera
session as K-commands (`via: "session"` in `properties.ts`, streamd's
`wyzeSettingFrames` in `streamd/settings.go`). An entry joins only where a
public, non-AGPL source shows the K-command and its payload, cited beside
it. **None does (M6.8, searched 2026-12-09)**, so the table is empty, no
model is granted these controls, and they stay hidden on Wyze cameras.
`streamd/wyzesettings_test.go` and `properties.test.ts` hold that. No
source describes the reply of `K10020` or `K10620` well enough to read
state back, so a mapped setting would read `null`.

| Source | Licence | What it has |
| --- | --- | --- |
| go2rtc `pkg/wyze`, v1.10.0 and master | MIT | Session K-commands only: `K10000` to `K10003`, `K10010`, `K10052`, `K10056`. No settings |
| IDisposable/go2rtc (fork) | MIT | As go2rtc, plus pan and tilt work. No settings |
| kroo/wyzecam | MIT | Reads only: `K10020` camera info (reply is JSON, keys not described: "not terribly well understood"), `K10620` night check and `K10640` spotlight status (no reply format). No writes |
| wyze-sdk | Unlicense | Cloud API only. No K-commands |
| jdeath/WYZE-HL_CFL2-LightToggle | MIT (its own code; `pkg/` is go2rtc's) | Only the `HL_CFL2` integrated floodlight lamp over the session. None of the four settings. It also says `P1056` does not switch that lamp from the cloud (see below) |
| apocaliss92/wyze-bridge-js and scrypted-wyze-native | "Apache" in `package.json` only; no licence file, GitHub detects none | Get and set for all four settings, but its command table matches docker-wyze-bridge's command for command (unrelated ones included) with no credit; it credits only go2rtc, for the session code. Treated as derived from AGPL code: **not acceptable** |
| docker-wyze-bridge | AGPL-3.0 | Read for behaviour only, to check the row above. Never a citation |
| itskiwi/Wyze-Tunnel | AGPL-3.0 | Not read. Never a citation |
| wyzeapy | GPL-3.0 | Cloud API. Never a sole citation |
| TUTK / ThroughTek public material | n/a | IOTC and AV transport only; Wyze's command ids are Wyze's own and not in it |
| Wyze support pages | n/a | The app's toggles only, no protocol |
| GitHub code search for the command ids | n/a | Only the rows above |

The `HL_CFL2` note above disagrees with the Floodlight row of
[Property ids](#property-ids). Decided at M6.R: the mapping stays, marked
unverified, until an `HL_CFL2` owner's capture settles it.

## Events

| Endpoint | Effect | Notes |
| --- | --- | --- |
| `POST /app/v4/device/get_event_list` (app-core host) | query | **Checked 2026-12-06** (`HL_CAM4`, `WYZE_CAKP2JFUS`): signed as Cam UI signs it (`signature2`, `requestid`, sorted body with a `nonce`), Wyze answered `code` "1"; the unsigned v2 fallback was not needed. Body as the capture sent it: the MAC in both `device_id_list` and `device_mac_list`, `begin_time`, `end_time` (epoch ms), `count`, `order_by` 2 (newest first), `event_type` "", empty `event_value_list` and `event_tag_list`. `data`: `event_list` and `next_page` (boolean). Each event: `event_id`, `device_id` (the MAC), `device_model`, `event_ts` (epoch ms), `event_value` ("13" on every captured event), `tag_list` (101, 102, 103 seen), `read_state` (0 seen), `thumbnail_only`, `event_params` ({}), `event_resources` (`resource_type`, `resource_version`, `begin_time`, `end_time`), and `file_list` of `{ type, url }`: `type` 1 a jpg, 2 and 3 an mp4 (`HL_CAM4` listed 1, 2 and 3; `WYZE_CAKP2JFUS` only 1). URLs are signed and short-lived: Cam UI reads them per call and never keeps one (architecture/wyze-client.md#events). Several MACs in one request, and paging by `next_page`, follow public clients and are not captured |

Event codes Cam UI maps, only those the capture showed, named as wyze-sdk
(Unlicense) names them (`AiEventType`, `EventAlarmType`), in
`src/core/brands/wyze/events.ts`:

| Field | Code | Cam UI type |
| --- | --- | --- |
| `tag_list` | 101 | `person` |
| `tag_list` | 102 | `vehicle` |
| `tag_list` | 103 | `pet` |
| `event_value` | "13" | `motion` (used when no known tag) |

Any other code maps to `other`; wyze-sdk's other codes (for example
`event_value` 2, sound, or tag 104, package) wait for a capture that shows
them.

## Streaming

These are reached by the stream server through go2rtc, not by the Wyze
client:

| Path | What |
| --- | --- |
| TUTK / IOTC | P2P to the camera's `p2p_id`, LAN first then relay, DTLS with `enr`, then K-commands (`K10000` challenge, `K10002` auth, `K10010` start video and audio, `K10056` resolution and bitrate) |
| WebRTC | KVS signaling with the pre-signed URL and ICE servers from `get-streams` (below), then standard WebRTC. streamd's `kvs:` source dials it (architecture/stream-server.md#kvs-source) |

The Wyze client asks for the WebRTC stream info; the stream server never
calls Wyze:

| Endpoint | Effect | Notes |
| --- | --- | --- |
| `POST /app/v4/camera/get-streams` (app-core host) | query | **Checked 2026-12-10** (`HL_CAM4`, `WYZE_CAKP2JFUS`): signed as Cam UI signs app-core requests (Android form: `signature2`, `requestid`, sorted body with a `nonce`); Wyze answered `code` "1". Body: `device_list` of one `{ device_id: <MAC>, device_model, provider: "webrtc", parameters: { use_trickle: true } }`. `data[]` per device: `device_id`, `provider`, `property` (`iot-device::iot-state` online, `iot-device::iot-power` on; 1 and 1 seen), and `params`: `signaling_url` (`wss://` to `kinesisvideo.us-west-2.amazonaws.com`, pre-signed: `X-Amz-Algorithm`, `X-Amz-ChannelARN`, `X-Amz-ClientId`, `X-Amz-Credential`, `X-Amz-Date`, `X-Amz-Expires` 1800, `X-Amz-Security-Token`, `X-Amz-Signature`, `X-Amz-SignedHeaders`), `auth_token` (not used), and `ice_servers[]` of `{ url, username, credential }` (2 `turn:`, 3 `stun:` with empty username and credential). No expiry field in the body. Asked per camera only when it plays on WebRTC, as a query in the shared budget, never kept: `src/core/brands/wyze/kvs.ts` |

How Cam UI maps the answer to a `kvs:` source (decided in M6.5):

- **Client id:** the URL's own `X-Amz-ClientId`, the viewer id Wyze
  signed into the URL; go2rtc's Kinesis client sends it as the viewer's
  `recipientClientId`. A URL without one is refused.
- **Expiry:** the body has none, so `expires` is the URL's `X-Amz-Date`
  plus `X-Amz-Expires`, less one minute (`EXPIRY_MARGIN_MS`), and handed out only with more than a minute left (the engine's near-expiry window). The ICE
  credentials come in the same answer and share it. An answer already
  inside that minute on arrival is asked for once more; a second is `brand_error`
  (the computer's clock is likely off).
- **ICE:** each server as `{ urls: [url] }`, with its username and
  credential only when not empty; at most 8, `stun:`, `turn:` or `turns:`.
- **URL check:** only `wss://` to a `kinesisvideo` host under
  `.amazonaws.com`, no user info or fragment (`ws://` to a loopback IP
  literal only when the client is pointed at a loopback fake).
- **Offline or off:** `iot-state` 0 or `iot-power` 0 is `camera_offline`.
  What Wyze answers for an offline camera is **not captured** (the capture
  asked one online camera per model); the fake answers the IoT state 0.
- **Refused** (any code but "1"), or an answer without the camera or a
  usable URL: `brand_error`, with a message that never holds the URL,
  client id or credentials.
