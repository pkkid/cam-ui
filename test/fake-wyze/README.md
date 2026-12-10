# Fake Wyze

A stateful Node stand-in for the Wyze cloud, so the real Wyze client and
backend (`src/core/brands/wyze/`) are tested without ever calling Wyze.
Tests and `pnpm dev:fake` use it; nothing in it is real.

- `server.ts`: the server. `startFakeWyze(options?)` listens on
  `127.0.0.1` (port 0 by default) and answers as the auth host, the app
  host and the app-core host, so pass `fake.hosts` to the client. Standalone (dev only):
  `node test/fake-wyze/server.ts [--port 0] [--parent-pid <pid>]` prints
  `{"event":"ready","origin":"http://127.0.0.1:<port>"}`.
- `fixtures.ts`: invented accounts and devices. MACs are locally
  administered (`02AA...`), IPs come from `192.0.2.0/24`, and p2p ids,
  `enr` values, keys and tokens are made up (`fake-...`).

Keys and value types follow the read-only capture in
[test/fixtures/wyze/](../fixtures/wyze/README.md) (2026-12-05):
`shapes.test.ts` asks the fake each captured request and compares the
answer's keys and types with the capture, and checks each captured
model's property ids and value forms against `properties.json`. Endpoints the capture did not
cover follow [docs/wyze-api/endpoints.md](../../docs/wyze-api/endpoints.md).

## Endpoints

| Path | What the fake does |
| --- | --- |
| `POST /api/user/login` | Answers as captured: tokens, `user_id`, and `mfa_options`, `mfa_details`, `sms_session_id`, `email_session_id`. Checks the `keyid` and `apikey` headers (401, `errorCode` 1003), then the email and the password hashed MD5 three times (400, `errorCode` 1000). With a second factor, the first call answers `mfa_options` (`TotpVerificationCode` with `mfa_details.totp_apps`, or `PrimaryPhone` with `sms_session_id`) and empty tokens; the second call adds `mfa_type`, `verification_id` and `verification_code` (wrong: 400, `errorCode` 1100). Success: `access_token`, `refresh_token`, `user_id` |
| `POST /user/login/sendSmsCode` | Query `mfaPhoneType`, `sessionId`, `userId`. Answers a new `session_id` and counts `smsSent` |
| `POST /app/user/refresh_token` | Body `refresh_token`. A new pair in `data`; the old refresh token stops working. Refused: code 2002 |
| `POST /app/user/get_user_info` | `data`: `user_id`, `email`, `nickname`, and `cam_plus` (a placeholder for wherever Wyze reports the plan) |
| `POST /app/v2/home_page/get_object_list` | `data.device_list`: every device in the account (`enr` at the top; `p2p_id`, `ip`, `dtls` in `device_params`), one group of the cameras in `device_group_list`, and `device_sort_list` |
| `POST /app/v2/device/get_device_Info` | `device_mac`, `device_model`. The device's details with `p2p_id`, `enr`, `ip`, `dtls` at the top (also for cameras the list lacks them for; devices that are not cameras get the list's empty ones) and `property_list` (`pid`, `value`, `ts`): for `HL_CAM4` and `WYZE_CAKP2JFUS` every id the capture's `properties.json` shows, values in the captured form. Unknown device: code 3001; no `device_mac`: 1001 |
| `POST /app/v2/device/set_property` | `device_mac`, `device_model`, `pid`, `pvalue` (a string of digits). Sets the device's property, which `get_device_Info` then answers. An id the device lacks, `P3`, `P5`, or a value that is not digits: code 1001; unknown device: 3001 |
| `POST /app/v2/auto/run_action` | `provider_key` (model), `instance_id` (MAC), `action_key`. `power_on` / `power_off` set `power_switch` (1, 2) and `P3`; `siren_on` / `siren_off` set `P1049` (1, 2) on devices that have it; `restart` is only recorded. Each key a device took is in `actions`. Any other key: 1001; unknown device: 3001 |
| `POST /app/v2/device/get_iotc_info` | Always the gateway error the capture saw, HTTP 400 (the status is a guess): `{ timestamp, path, status, error, requestId }` |
| `POST /app/v4/device/get_event_list` (app-core) | Signed (below). `device_mac_list` or `device_id_list` (empty: every camera), `begin_time`, `end_time` (epoch ms), `count`, `order_by` (1 oldest first, else newest). Answers as captured (2026-12-06): `data.event_list` from `events()` in `fixtures.ts`, dated once from the fake's start time (`fake.eventsAt`) so ids stay the same for its life, three per camera that is online and on (tags 103, 102 and 101, `event_value` "13"; the first with `file_list` types 1, 2 and 3, the second a thumbnail only, the third types 1 and 2), and `data.next_page` when more match than `count`. `device_id` is the MAC. Media URLs point at the fake's own `/media/` with a signature. A bad `count` or time: 1001 |
| `POST /app/v4/camera/get-streams` (app-core) | Signed (below). `device_list` of `{ device_id, device_model }` (empty or without `device_id`: 1001; a device not a camera in the account: 3001). Answers as captured (2026-12-10): `data[]` per camera with `property` (`iot-device::iot-state` 0 when `conn_state` is 0, `iot-device::iot-power` 0 when `power_switch` is 2), `device_id`, `provider` "webrtc", and `params`: a `signaling_url` with the captured `X-Amz-*` keys and invented values, pointing at `signalingOrigin` (default the fake's own origin as `ws://`, which serves no websocket), an invented `auth_token`, and 2 `turn:` and 3 `stun:` servers on 127.0.0.1. `X-Amz-Date` is the fake's clock; `X-Amz-Expires` the next `streamTtlSec` entry, else 1800. Every URL, client id and credential handed out is in `issued` |
| `GET /media/<file>?sig=...` | An event's invented thumbnail (`FAKE_MEDIA.jpg`) or clip (`FAKE_MEDIA.mp4`), as Wyze's CDN would serve it. Each request is in `mediaServed`. `expireMedia()` makes every URL handed out so far answer 403 (expired); `expireMedia({ status, times })` refuses the next requests with that status |

App-core requests (`SIGNED_PATHS`) are checked first: `appid` must be the
app's public id, `requestid` the MD5 of the MD5 of the body's `nonce`, and
`signature2` the HMAC-MD5 of the raw body keyed with the MD5 of the
`access_token` header plus the public secret; anything else answers code
1005 (a placeholder: Wyze's real answer is not captured). The token comes
from the `access_token` header there. The check is written separately
from the client's `signing.ts`, so one bug cannot hide in both.

Every app host request needs a valid `access_token` in the body (else code
2001) and gets Wyze's envelope, `{ code: "1", ts, msg: "SUCCESS", data, traceId }`, with
`X-RateLimit-Remaining` and `X-RateLimit-Reset-By` headers. Past the budget
(300 a minute by default) it answers 429 by itself.

## Accounts

| Email | Second factor | Devices |
| --- | --- | --- |
| `plain@example.com` | none | all |
| `totp@example.com` | TOTP, code `123456` | all (Cam Plus) |
| `sms@example.com` | SMS, code `654321` | all |
| `empty@example.com` | none | none |

Passwords, Key IDs and API Keys are in `fixtures.ts`.

## Devices

Every camera model Cam UI plays in M3 over LAN TUTK (Doorbell, Cam v2, v3,
v3 Pro, v4, Pan v1, v2, v3, Floodlight v2, Doorbell v2), one camera that
only streams over WebRTC (`GW_BE1`, unsupported in M3), one offline, one
turned off, one whose P2P details are empty in the list (Nursery: the
backend asks `get_iotc_info`, then `get_device_Info`), and two devices that are not cameras (a plug
and a lock). Properties follow the capture's ids: `P1`, `P3`, `P5`,
`P1001`, `P1047`, `P1048` on every device, `P1049` (siren) on `HL_CAM4` and
`WYZE_CAKP2JFUS`, and `P1056` on those two and `HL_CFL2`. `EXPECTATIONS` says which are cameras and which are supported.

## Controls

| Control | Effect |
| --- | --- |
| `expireAccessTokens()` | Every access token issued so far answers 2001 |
| `revokeRefreshTokens()` | Every refresh token issued so far is refused |
| `rateLimit({ kind, resetSec, header?, path?, times? })` | `http` answers 429, `code` answers Wyze's rate-limit code 1015; the reset goes in `X-RateLimit-Reset-By` (default), `Retry-After` or nowhere |
| `failNext({ kind, path?, times? })` | `500`, `drop` (socket closed with no answer) or `garbage` (200 that is not JSON) |
| `refuseNext({ code, path?, times? })` | Wyze's envelope with `code` (HTTP 200): a refused write or read |
| `propertiesOf(mac)` | The device's properties as writes left them |
| `refreshDelayMs` | Holds refresh answers, to line up concurrent requests |
| `devicesOf(email)` | The account's devices, mutable |
| `requests`, `count(path)`, `smsSent`, `issued`, `actions` | What the client sent, and every token issued (for secret scans) |
| `eventsAt` | Epoch ms the events are dated from: the clock at start, fixed for the fake's life |
| `streamTtlSec` | `X-Amz-Expires` for the next `get-streams` answers, one entry per answer (a short one is expired on arrival) |

Options: `accounts`, `devices`, `budget`, `budgetWindowMs`, `port`,
`clock` (pass the client's, so reset times line up), and
`signalingOrigin` (a loopback `ws://` origin for `get-streams` URLs: the
fake KVS peer).

## Codes not confirmed yet

The capture (2026-12-05) saw only success answers and `get_iotc_info`'s
gateway error. The rate-limit envelope code (1015), the device codes
(3001, 3002), the parameter code (1001), the auth `errorCode`s (1000,
1003, 1100), the token codes (2001, 2002), the second-factor route and
`get_user_info`'s `cam_plus` still come from public clients or are
placeholders; `src/core/brands/wyze/errors.ts` maps the same set.
