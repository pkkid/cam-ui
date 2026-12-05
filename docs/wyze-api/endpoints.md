# Wyze API endpoints

What Cam UI expects to call. Compiled from public open source clients
(go2rtc's `pkg/wyze`, `wyze-sdk`, and reading `docker-wyze-bridge` for
behaviour only, since it is AGPL). **Not yet checked against the live API
by us.** Every row gets a "checked" date once a read-only capture confirms
its shape; until then fixtures follow this page.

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
| `POST /api/user/login` (auth host) | `email`, `password` (MD5 three times, hex); headers `keyid`, `apikey`, app UA | write | May answer that a second factor is needed (TOTP or SMS), then is called again with the code. Strictly rate limited |
| `POST /api/user/refresh_token` (or the app host's refresh) | `refresh_token` | write | Access token code 2001 means expired |

## Devices

| Endpoint | Effect | Notes |
| --- | --- | --- |
| `POST /v2/home_page/get_object_list` | query | Every device with `product_model`, `mac`, `nickname`, `device_params` (IP, `p2p_id`, `enr`, DTLS flag, power and online state, thumbnails) |
| `POST /v2/device/get_device_Info` | query | One device's properties |
| `POST /v2/device/get_iotc_info` | query | P2P details for one camera when the list lacks them |
| `POST /v2/device/set_property` | write | `pid` and `pvalue` (table below) |
| `POST /v2/auto/run_action` | write or disruptive | `action_key`: `power_on`, `power_off`, `restart`, `siren_on`, `siren_off`, `spotlight_on`, `spotlight_off`, `floodlight_on`, `floodlight_off` (to confirm per model) |

### Property ids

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
| `POST /v4/device/get_event_list` (app-core host) | query | Signed request (a signature header over the sorted body). `device_id_list`, `begin_time`, `end_time`, `count`, `order_by`. Returns events with `file_list` (thumbnail and clip URLs, signed and short-lived) |

## Streaming

These are reached by the stream server through go2rtc, not by the Wyze
client:

| Path | What |
| --- | --- |
| TUTK / IOTC | P2P to the camera's `p2p_id`, LAN first then relay, DTLS with `enr`, then K-commands (`K10000` challenge, `K10002` auth, `K10010` start video and audio, `K10056` resolution and bitrate) |
| WebRTC | KVS signaling with credentials from the mars service, then standard WebRTC |
