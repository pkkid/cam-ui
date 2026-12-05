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

Requests are 3 seconds apart, about 20 a minute. Nothing else is called;
nothing on any camera changes. The password, tokens and keys stay in the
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
- Arrays keep one entry per distinct shape, so twenty cameras of three
  models become about three entries.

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

## Unverified

The second-factor calls (the SMS code request, the TOTP `verification_id`)
follow public client behaviour and have not been seen live: the first
capture's account had no second factor. If a later login shape shows a kind
the script does not know, it saves that shape and stops, and the next
change adds it. The script records bodies only, so HTTP statuses and
rate-limit headers are not captured either.
