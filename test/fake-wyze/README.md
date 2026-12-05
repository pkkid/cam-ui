# Fake Wyze

A stateful Node stand-in for the Wyze cloud, so the real Wyze client and
backend (`src/core/brands/wyze/`) are tested without ever calling Wyze.
Tests and `pnpm dev:fake` use it; nothing in it is real.

- `server.ts`: the server. `startFakeWyze(options?)` listens on
  `127.0.0.1` (port 0 by default) and answers as both the auth host and the
  app host, so pass `fake.hosts` to the client. Standalone (dev only):
  `node test/fake-wyze/server.ts [--port 0] [--parent-pid <pid>]` prints
  `{"event":"ready","origin":"http://127.0.0.1:<port>"}`.
- `fixtures.ts`: invented accounts and devices. MACs are locally
  administered (`02AA...`), IPs come from `192.0.2.0/24`, and p2p ids,
  `enr` values, keys and tokens are made up (`fake-...`).

Shapes follow [docs/wyze-api/endpoints.md](../../docs/wyze-api/endpoints.md)
until the read-only capture (M3.11) checks them against Wyze.

## Endpoints

| Path | What the fake does |
| --- | --- |
| `POST /api/user/login` | Checks the `keyid` and `apikey` headers (401, `errorCode` 1003), then the email and the password hashed MD5 three times (400, `errorCode` 1000). With a second factor, the first call answers `mfa_options` (`TotpVerificationCode` with `mfa_details.totp_apps`, or `PrimaryPhone` with `sms_session_id`) and empty tokens; the second call adds `mfa_type`, `verification_id` and `verification_code` (wrong: 400, `errorCode` 1100). Success: `access_token`, `refresh_token`, `user_id` |
| `POST /user/login/sendSmsCode` | Query `mfaPhoneType`, `sessionId`, `userId`. Answers a new `session_id` and counts `smsSent` |
| `POST /app/user/refresh_token` | Body `refresh_token`. A new pair in `data`; the old refresh token stops working. Refused: code 2002 |
| `POST /app/user/get_user_info` | `data`: `user_id`, `email`, `nickname`, and `cam_plus` (a placeholder for wherever Wyze reports the plan) |
| `POST /app/v2/home_page/get_object_list` | `data.device_list`: every device in the account |
| `POST /app/v2/device/get_device_Info` | `device_mac`, `device_model`. `data.property_list` (`pid`, `value`). Unknown device: code 3001; no `device_mac`: 1001 |
| `POST /app/v2/device/get_iotc_info` | `device_mac`, `device_model`. `data.params` (`p2p_id`, `enr`, `ip`, `dtls`), also for cameras the list lacks them for |

Every app host request needs a valid `access_token` in the body (else code
2001) and gets Wyze's envelope, `{ code: "1", msg: "SUCCESS", data }`, with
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
turned off, one whose P2P details are missing from the list (Nursery: the
backend asks `get_iotc_info`), and two devices that are not cameras (a plug
and a lock). `EXPECTATIONS` says which are cameras and which are supported.

## Controls

| Control | Effect |
| --- | --- |
| `expireAccessTokens()` | Every access token issued so far answers 2001 |
| `revokeRefreshTokens()` | Every refresh token issued so far is refused |
| `rateLimit({ kind, resetSec, header?, path?, times? })` | `http` answers 429, `code` answers Wyze's rate-limit code 1015; the reset goes in `X-RateLimit-Reset-By` (default), `Retry-After` or nowhere |
| `failNext({ kind, path?, times? })` | `500`, `drop` (socket closed with no answer) or `garbage` (200 that is not JSON) |
| `refreshDelayMs` | Holds refresh answers, to line up concurrent requests |
| `devicesOf(email)` | The account's devices, mutable |
| `requests`, `count(path)`, `smsSent`, `issued` | What the client sent, and every token issued (for secret scans) |

Options: `accounts`, `devices`, `budget`, `budgetWindowMs`, `port`, and
`clock` (pass the client's, so reset times line up).

## Codes not confirmed yet

The rate-limit envelope code (1015), the device codes (3001, 3002) and the
auth `errorCode`s (1000, 1003, 1100) and `get_user_info`'s `cam_plus` come from public clients or are
placeholders; `src/core/brands/wyze/errors.ts` maps the same set. M3.11
compares them with the capture and fixes both sides.
