# Wyze response shapes

Redacted shapes of real Wyze responses, written by `pnpm wyze:capture`
(`scripts/wyze-capture.mjs`) and committed by the maintainer after review.
Every value is replaced by its type except the enums Cam UI maps (product
model and type, property ids with small values, error codes, second-factor
kinds). No names, MACs, IPs, ids, URLs, tokens or keys.

How the script works, how to run it, and how to review the output before
committing: [docs/wyze-api/captures.md](../../../docs/wyze-api/captures.md).

| File | Endpoint |
| --- | --- |
| `login.json` | `POST /api/user/login` (first answer, a token or a second-factor request) |
| `login-sms.json` | `POST /user/login/sendSmsCode`, only when Wyze asked for an SMS code |
| `login-verified.json` | `POST /api/user/login` with the code, only after a second factor |
| `get_object_list.json` | `POST /app/v2/home_page/get_object_list` |
| `get_device_Info.<model>.json` | `POST /app/v2/device/get_device_Info`, one camera of that model |
| `get_iotc_info.<model>.json` | `POST /app/v2/device/get_iotc_info`, one camera of that model |

Until the first capture is committed, this folder holds only this README;
fixtures follow [endpoints.md](../../../docs/wyze-api/endpoints.md).
