# Wyze client

The single Wyze HTTP client lives in `src/core/brands/wyze/`, with the
Wyze backend. Nothing else calls
Wyze. It mirrors Mesh UI's eero client rules: one client, a rate limiter,
token refresh in one place, errors mapped to the engine's codes, and no
secret ever in a result, log or error message.

Endpoint details are in [../wyze-api/endpoints.md](../wyze-api/endpoints.md).
Everything there comes from public open source clients and has not been
checked against the live API by us yet.

## Sign-in

- `POST https://auth-prod.api.wyze.com/api/user/login` with the email, the
  password hashed the way Wyze's apps do (MD5 applied three times), and the
  user's `keyid` and `apikey` headers.
- If Wyze answers that the account needs a second factor, the client returns
  `needs_verification` with what Wyze offers (TOTP or SMS), and
  `auth.login.verify` finishes it with the code. The password is held in
  memory only between the two calls, then dropped.
  Cam UI prefers TOTP when Wyze offers it; for SMS it asks Wyze to send the
  code (`/user/login/sendSmsCode`) before answering. Between the two calls
  only the password's hash is held, for 10 minutes; a wrong code or a rate
  limit leaves the sign-in waiting, any other failure or sign-out drops it.
- The result is an access token and a refresh token. They go to the
  `SecretStore` with the Key ID and API Key. The password never does.
- `auth.status` reads the stored section only (no request): signed in when
  it holds tokens, the email, the Key ID's last 4, and when the session
  started. `accountInfo` reads `/app/user/get_user_info` for the name and
  Cam Plus (the field is a placeholder until the capture shows it).
- Sign-out forgets the tokens and clears the brand's whole section, camera
  keys and the install's phone id included.
- The login endpoint is tightly rate limited. A failed sign-in is never
  retried automatically.

## Tokens

- Every request sends the access token. On Wyze's "access token expired"
  code (2001) the client refreshes once with the refresh token and replays
  the request. A failed refresh is `not_signed_in`.
- Refreshes are single-flight: concurrent requests wait for one refresh.

## Camera list and keys

- `get_object_list` returns every device; the client keeps cameras (by
  product type and model) and maps them to `Camera` in `model.ts`.
- Each camera's connection details (`p2pId`, `enr`, MAC, model, LAN IP,
  DTLS flag) come from the same list, plus `get_iotc_info` and then
  `get_device_Info` where needed (the list lacks them, or the last answer
  is over an hour old). The 2026-12-05 capture saw `get_iotc_info` answer a
  gateway error, so `get_device_Info` is the working fallback.
  They are stored in the `SecretStore`, never in `settings.json`, never
  returned by a command.
- `camera.import` re-reads them. The engine also runs it when a TUTK
  connect fails with an auth error, once per camera per hour, and then
  asks for that camera's details again (`get_iotc_info`, then
  `get_device_Info`) whatever their age
  (`sources({ fresh })`), so the retry never reuses the keys that failed.

## Controls

- **The property map** (`wyze/properties.ts`): per model, each control
  Cam UI offers, its route and where it reads back, with its source. A
  model gets a capability only from an entry there, so nothing is guessed;
  commands never use raw ids. Today: power, notifications and motion
  detection on played models (doorbells: no power), restart on wyze-sdk's
  camera models, the siren on `HL_CAM4` and `WYZE_CAKP2JFUS`, the
  floodlight on `HL_CFL2`.
- **Properties** (`set_property`, `pid` and `pvalue`): notifications,
  motion detection, floodlight.
- **Actions** (`run_action`): power on and off, restart, siren on and off.
  Night vision, status light, flip and spotlight have no cloud route for
  these models in the public clients; some may come as local K-commands
  over the camera session (when both exist, prefer the local path and keep
  the cloud one as the fallback).
- Writes go one at a time. A refusal is `brand_error`. Bind each request
  to its session before it queues and check again when the limiter grants
  a slot. A normal token refresh keeps the same session.
- The camera list still reads `power_switch` directly. It shares a
  ten-minute device summary cache with settings. A refused or limited
  property read leaves unknown values and the list still answers.
- **Pan and tilt** go through the stream server (local K-commands), not
  the cloud.

### Targeted settings and verification

The [group command and setters](commands.md#per-camera-settings-contracts-m8)
resolve the camera through `cameras({ connectionsOnly: true })`. This
loads account membership without requesting properties for every device.
It leaves the playback index alone. The engine caches no group results.
Each Wyze reader checks its model mapping and projects one shared
`get_device_Info` response into typed fields. Check the returned MAC and
model before using the values. Keep only the mapped readings and their
original time in memory.

- On entry, reuse a device read less than 50 seconds old. Concurrent
  groups share one request. `fresh: true` skips cached values and can
  share another deliberate refresh. No background polling.
- Replacing the account, losing the session, signing out or removing a
  camera detaches its cached and pending readings. Writes also detach
  the target's readings. A late answer cannot populate the new slot.
- The engine rechecks the camera, owner, model and capability in the
  per-camera queue. Read the baseline and compare any supplied
  `expected` before dispatch. Both this read and the read after the write
  use internal `{ fresh: true, verify: true }` to start a new request,
  independent of any earlier one. Never expose `verify` as a parameter.
- Compare Notifications against `P1`. Motion changes `P1047` then
  `P1001`. Both must be present, known and equal before editing and both
  must match to confirm. A split may predate the edit. Show unavailable
  (null in the camera summary) and refuse to overwrite it. Never replay
  or undo a partial change.
- For a readable mismatch, allow one more read after the two-second
  settle time. Check the shared limiter before waiting and again before
  reading. Skip optional work if paused, queued, out of slots or unable
  to leave two requests for other activity. Preserve reset times on 429.
  Configuration readback cannot establish alert delivery or physical output.
  See the [cloud evidence](../wyze-api/settings-cloud.md).

## Signed requests (app-core)

- The newer host, `https://app-core.cloud.wyze.com`, takes signed requests
  (`signing.ts`, written fresh from how wyze-sdk, MIT, describes its
  "dynamic signature"). The body is JSON with sorted keys and a `nonce`
  (epoch ms as a string), with none of the app host's common fields. The
  headers carry `access_token`, `appid` (the app's public id), `appinfo`
  and `User-Agent` (`wyze_android_<app version>`), `phoneid`, `requestid`
  (MD5 of the MD5 of the nonce) and `signature2`: HMAC-MD5 over the exact
  body, keyed with the hex MD5 of the access token plus the app's public
  signing secret.
- `client.app({ host: "appCore", ... })` sends one. It shares everything
  else with the app host: the one limiter (slots, budget and Wyze's pauses
  count across both hosts), refresh once on 2001 and replay (each attempt is
  signed again, so the replay uses the new token), query-only retries and
  the error mapping. The refresh itself stays on the app host.
- The signature derives from the token, so it is handled like one: headers
  only, never in a log line (which names the host and path), an error or a
  result. The fake checks the signature and refuses a bad one (a
  placeholder code, 1005, until Wyze's real answer is seen).

## Events

- `get_event_list` (app-core host, signed request; checked 2026-12-06)
  returns events with thumbnail and clip URLs. URLs are signed and
  short-lived: core fetches the bytes and hands the renderer a local
  `cam-media://` URL, so Wyze URLs never reach the renderer
  (`src/core/brands/wyze/events.ts`).
- `events()` asks for the query's cameras in batches of 10 MACs, each
  request through the shared limiter, newest first in pages of 20,
  following `next_page` with `end_time` set just before the oldest event
  seen, until the limit (default 1000, `event.list`'s maximum) or `since` (sent as `begin_time`;
  default 14 days back; a `since` after now lists nothing). Types come from the captured tags and value only (table in
  [endpoints.md](../wyze-api/endpoints.md#events)); `hasClip` from a
  `file_list` entry of type 2 or 3; the length from `event_resources`.
- Cam UI's event id is `<camera id>~<event_ts>~<Wyze event id>`: no MAC,
  and enough to ask for that one event again.
- The window requests 60 events initially. Older pages use `before`
  to set the inclusive end time to one millisecond before the last row.
- `event()` looks up an id within one second of its time. Lookups arriving
  within 20 ms share a request spanning their times and up to ten cameras.
  Match the id, timestamp and camera. If a page was truncated, request a
  missing event separately.
  `event.get` and `event.clip.save` use it, never a search of every
  camera's list. Lookups for the same id that overlap (a thumbnail and
  its clip asked together) share one request; the answer, URLs included,
  is dropped as soon as it arrives.
- `eventMedia()` reads the event again on every call (that same lookup),
  takes the thumbnail (type 1) or the first clip (type 2,
  else 3), and fetches it: https only (plain http only from a loopback
  fake that is the configured app-core host), no redirects, 30 s timeout,
  8 MB for a thumbnail and 64 MB for a clip, then checks the bytes are a
  JPEG or PNG, or an MP4. The URL is never stored, logged or put in a
  result or an error. An event Wyze no longer lists, or media it lacks,
  answers `bad_params` (the window's 404); a refused or expired link, a
  link that is not https, or bytes of the wrong kind answer `brand_error`
  (502).
- Budget: core's media cache ([security.md](security.md#event-media))
  keeps the bytes, not the URL, so playing a clip, with every `<video>`
  range request and seek, costs one lookup and one media fetch while it is
  cached; a thumbnail the same. Requests that arrive together share one.

## WebRTC sources

- `Backend.streamSource(camera, "webrtc")` (`sources.ts`, `kvs.ts`) asks
  `get-streams` on app-core, signed, for one camera of a model that offers
  WebRTC (`models.ts` `webrtc`: `HL_CAM4` and `WYZE_CAKP2JFUS`, from the
  path capture of 2026-12-10), and maps the answer to a `kvs:` source
  (docs/wyze-api/endpoints.md#streaming). `"tutk"` answers the camera's
  `wyze://` source; any other path, model or camera, null.
- A `query` inside the one limiter: it counts against the shared budget,
  is retried only as queries are, and fails at once while Wyze's pause
  lasts. Calls for the same camera while one is in flight share it.
  Nothing is cached after it answers, so a source is never handed out past
  its expiry; the engine asks again when one expires
  (stream-server.md#kvs-source).
- Offline or off in the answer is `camera_offline`; a refusal or an
  unusable answer is `brand_error`. The signaling URL, client id, ICE
  servers and `auth_token` are secret like camera keys: they go only into
  the source, never into a log line (host and path only), an error or a
  result.
- Every captured model plays on the LAN today, so all keep `tutk`
  preferred and reach WebRTC only by a pin or the engine's fallback after
  two failed TUTK tries. A model prefers `webrtc` only with the capture
  or a named public report showing it KVS only. Gwell models stay
  unsupported.

## Requests

- An app-like `User-Agent` and the app's version headers, configurable, as
  Mesh UI does for eero.
- Rate limiter: stay under about 30 requests a minute in total. On 429 or
  Wyze's rate-limit code, honour the reset time and answer `rate_limited`.
  Retry only `query` requests, never writes.
- Every error maps to `brand_error`, `rate_limited`, `not_signed_in` or
  `network_error` with a plain message.
