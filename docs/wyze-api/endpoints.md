# Wyze API endpoints

What Cam UI expects to call. Compiled from public open source clients
(go2rtc's `pkg/wyze`, `wyze-sdk`, and reading `docker-wyze-bridge` for
behaviour only, since it is AGPL), then checked against the maintainer's
read-only capture of 2026-12-05 ([captures.md](captures.md), shapes in
`test/fixtures/wyze/`). Rows the capture covered say "checked 2026-12-05";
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
  `P1623`, `P1901`, `P3000`. `P6`, `P7`, `P13` and `P50` (below) were not
  among them; M4 checks the ids before building controls on them.

## Hosts

| Host | Used for |
| --- | --- |
| `https://auth-prod.api.wyze.com` | Sign-in, token refresh |
| `https://api.wyzecam.com/app` | Device list, properties, actions, P2P info |
| `https://app-core.cloud.wyze.com/app` | Newer endpoints (events), signed requests |
| `https://wyze-mars-service.wyzecam.com` | WebRTC (KVS) signaling credentials, used for WebRTC-path cameras |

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
| `POST /app/v2/device/set_property` | write | **Not captured:** not used in M3 (M4). `pid` and `pvalue` (table below) |
| `POST /app/v2/auto/run_action` | write or disruptive | **Not captured:** not used in M3 (M4). `action_key`: `power_on`, `power_off`, `restart`, `siren_on`, `siren_off`, `spotlight_on`, `spotlight_off`, `floodlight_on`, `floodlight_off` (to confirm per model) |

### Property ids

From public clients; not used in M3. The capture did not show `P6`, `P7`,
`P13` or `P50` on the two models it saw (ids it did show are listed above).

| Property | Id | Values |
| --- | --- | --- |
| Status light | `P1` | 1 on, 2 off |
| Night vision | `P3` | 1 on, 2 off, 3 auto |
| Flip horizontal | `P6` | |
| Flip vertical | `P7` | |
| Motion detection | `P13` | 1 on, 0 off |
| Motion tagging | `P21` | |
| IR LED | `P50` | |

## Events

| Endpoint | Effect | Notes |
| --- | --- | --- |
| `POST /v4/device/get_event_list` (app-core host) | query | **Not captured:** not used in M3. Signed request (a signature header over the sorted body). `device_id_list`, `begin_time`, `end_time`, `count`, `order_by`. Returns events with `file_list` (thumbnail and clip URLs, signed and short-lived) |

## Streaming

These are reached by the stream server through go2rtc, not by the Wyze
client:

| Path | What |
| --- | --- |
| TUTK / IOTC | P2P to the camera's `p2p_id`, LAN first then relay, DTLS with `enr`, then K-commands (`K10000` challenge, `K10002` auth, `K10010` start video and audio, `K10056` resolution and bitrate) |
| WebRTC | KVS signaling with credentials from the mars service, then standard WebRTC |
