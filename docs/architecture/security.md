# Security

What Cam UI protects and how. It follows Mesh UI's `security.md`; cameras
add two things eero did not have: keys that open a live view into someone's
home, and the pictures themselves.

## Assets

| Asset | Why it matters |
| --- | --- |
| Wyze access and refresh tokens | Full control of the Wyze account and every device on it |
| Key ID and API Key | Lets anyone with the password sign in as a third-party client |
| Camera connection keys (`p2pId`, `enr`, MAC) | Open a live video and audio stream from the camera, without the account. Camera ids never carry them: Wyze ids are a keyed hash of the MAC ([data-model.md](data-model.md#ids)) |
| Camera id key (Wyze `idKey`) | Turns a MAC back into its camera id. Kept in the brand's secrets section, never returned; the one value kept across sign-out |
| Video, snapshots, clips | Pictures of the inside and outside of a home |
| The password | Only in memory during sign-in, never stored |

## Threat model

In scope: other users and processes on the LAN, other local apps attempting
to control the worker, a compromised or malicious web page in the window,
an AI agent with MCP access doing more than the user meant (including text
in event or camera names written to mislead it), logs and crash reports
leaking secrets, and accidental commits of real data.

Out of scope: malware running as the same OS user (it can read the keychain
the same way we do), a compromised Wyze cloud, and physical access to an
unlocked machine.

## Secret storage

As Mesh UI: one `SecretStore`, Electron `safeStorage`, writing
`session.json` only when a real OS keychain is available (Keychain, DPAPI,
libsecret or KWallet; Linux `basic_text` does not count). Without one, the
session and camera keys stay in memory until quit, and sign-in says so.
Never a plaintext fallback.

`session.json` is `{ "v": 1, "brands": { "<brand>": "<ciphertext>" } }`:
each brand's section is a JSON object encrypted on its own, so a brand
reads, writes and clears only its section (`SecretStore.forBrand`). On
load, a file in any other shape is deleted, any file is deleted once the
keychain is gone, and a section that does not decrypt to an object is
removed while the other brands' sections stay. Writes are atomic and `0600`
(`src/main/secret-store.ts`).

## Process boundaries

| Process | Holds |
| --- | --- |
| Electron main (engine) | Every brand's tokens and API keys, camera keys, stream source URLs (signaling URLs, client ids and ICE credentials included) |
| Stream server | Source URLs for the cameras it serves, with their keys, signaling URLs, client ids and ICE credentials (from stdin, in memory only), a random API token |
| Renderer | Nothing secret. No tokens, keys, source URLs, brand URLs, or the worker's pipe or token |

These rules are the same for every brand ([brands.md](brands.md)). A
password in an RTSP URL is a secret exactly as a Wyze token is, and so is
everything in a `kvs:` source: the signaling URL (it is pre-signed), the
client id, and the ICE servers' usernames and credentials. They are
handled exactly as camera keys: stdin only, never in a command result,
IPC, MCP, the audit log, streamd's log or an error.

- Camera keys and source URLs reach the stream server only on its stdin. Never argv (other
  users can read process arguments), never the environment, never a file.
- The camera worker receives commands over inherited stdin and responds
  on stdout. Each request requires the per-child bearer token. The worker
  opens no HTTP control socket. Signaling and media remain separate.
- The bridge (`src/main/ipc.ts`) checks every result and host event before
  it leaves main. One holding a `StreamSource` or a field named like a
  secret (`token`, `accessToken`, `apiKey`, `keyId`, `password`, `enr`,
  `p2pId` and similar) is withheld: the renderer gets `brand_error`, and
  main logs only the command id and the field's path, never the value.
- Open VSX theme searches and downloads use dedicated trusted-window
  handlers in main. The renderer sends search text, sort order or an extension
  ID. Main checks the license and package checksum, bounds archive extraction
  and returns only metadata, inline icons and supported colors. Extension
  code never runs. Theme export uses a native save dialog. Main accepts a
  bounded JSON text export with a suggested filename and returns only the
  chosen basename. These view preferences stay outside the command engine.
- WebRTC signaling for the renderer goes through IPC (`stream.connect`),
  so the renderer's CSP never needs `connect-src` for localhost. Media
  candidates are restricted to loopback.
- **Two WebRTC legs.** A camera on the WebRTC path has two: the
  **renderer leg** (window to stream server) stays loopback only, with no
  STUN or TURN, exactly as above. The **camera leg** (stream server to
  camera) is the only WebRTC leg that may reach the internet: it dials the
  brand's signaling service (`wss` to the brand's host only) and uses
  only the STUN and TURN servers the brand hands out for that camera. The
  TUTK paths are outbound only too: to the camera itself on a direct
  path, or to the brand's own TUTK relay on a relayed one.
  The camera leg never serves anything; it carries one camera's media in.
  Its signaling URL, client id and ICE credentials expire; the engine
  fetches fresh ones from the brand
  ([stream-server.md](stream-server.md#kvs-source)).

## Window lockdown

Mesh UI's `web-contents-created` lockdown, unchanged: no off-app
navigation or redirects, no popups (an `https` link opens in the browser),
no webviews. Permissions are denied except `media` for the microphone
(audio only), granted only while Talk is held on a camera that supports it
and only for the main window's own top frame and origin. A successful
`stream.talk.start` allows one request within five seconds. Stop, blur,
navigation and session changes revoke any pending grant, including a late
start response. Releasing Talk stops the tracks and encoder. No microphone
audio goes to disk. See `microphoneGate` in `src/main/ipc.ts`.

## Event media

Event thumbnails and clips reach the window as `cam-media://` refs,
never as a brand's URL (`src/main/media.ts`, `src/core/media.ts`):

- A ref is `cam-media://event/<id>/thumbnail` or `.../clip`: the event id
  and the kind, nothing else. No brand URL, camera key or token is in it.
- Main registers the scheme as privileged (standard, secure, stream; never
  `bypassCSP` or `corsEnabled`) and handles it on the window's session.
  The handler runs `event.media` through `engine.execute`, like any other
  read; it never calls a backend. `event.media` is `ui` only, so the CLI
  and MCP never have it: they see pictures only through `event.get` and
  `event.clip.save`, behind Allow camera images.
- Answers carry the bytes' type, `Cache-Control: no-store` and `nosniff`,
  and honour `Range`, so `<video>` can seek. An unknown, malformed or
  expired ref answers a bare 404 (a refusing brand a bare 502); no
  response, log or error carries the brand's message or URL.
- Only the app's own pages may load the scheme: the session's
  `webRequest` cancels any `cam-media://` request whose frame or web
  contents is not an app URL, and any top-level or frame navigation to it.
  The window lockdown above still blocks every other origin, and the
  page's CSP allows `cam-media:` only for `img-src` and `media-src`.
- Core keeps the bytes in a small in-memory LRU per backend (128 MB total,
  items over 64 MB, the largest clip Wyze fetches, served but not kept,
  each for at most 10 minutes so an event the brand no longer has soon
  answers 404), dropped on any sign-in or sign-out and on a demo reset.
  Requests for the same media that arrive together share one fetch, so a
  `<video>`'s range requests and seeks fetch a clip once. Only bytes are
  kept: a brand's signed URL is looked up again for each fetch and dropped
  when it answers. Nothing is written to disk or temp.

## Confirmation

`disruptive` and `destructive` commands need `confirm: true` on every
surface, enforced by the engine ([commands.md](commands.md#confirmation)).

## Access levels

As Mesh UI: CLI access and MCP access (Off, Read only, Changes, Full
access), set only in the window (`app.access.set`), read fresh on every
call, enforced by the engine. Defaults: CLI Full access, MCP Changes.

Two switches apply at every level, both off by default:

- **Reveal secrets**: `sensitive: "secret"` commands. None in v1; reserved
  for anything that would return a key.
- **Allow camera images**: `sensitive: "image"` commands
  (`camera.snapshot`, `event.clip.save`, `event.get` thumbnails). Off means
  an agent can list cameras and change settings but cannot see through
  them. The MCP tool list leaves these tools out while it is off.

## Images

- The window shows video and pictures; nothing is written to disk unless
  the user takes a snapshot or saves a clip, into the folder they chose.
- No image is cached on disk. Snapshots used for tile placeholders and the
  palette preview, and event thumbnails and clips ([Event media](#event-media)),
  are kept in memory only.
- The audit log records that `camera.snapshot` ran, never the image.
- Screenshots, mockups, fixtures and docs never show a real camera's
  picture. Demo scenes are rendered by us.

## Audit log

`audit.jsonl` as in Mesh UI: one line per CLI or MCP call (time, surface,
command id, params with secrets removed, outcome), never results, capped
and rotated (newest 1000 lines, mode 600). Param keys that look like a
password, code, token, API key, Key ID, `enr` or `p2pId` are written as
`[removed]`. So is any string, in any field or list at any depth, shaped
like a secret whatever its field is called: a stream source or signaling
URL (`wyze://`, `kvs:`, `tutk:`, `rtsp(s)://`, `rtmp(s)://`, `webrtc:`,
`ws(s)://`), a TURN server (`turn:`, `turns:`), an AWS signed query
(`X-Amz-Signature`, `X-Amz-Credential`, `X-Amz-Security-Token`), an AWS
access key id, a URL with a user and password, a URL query parameter named
like a secret (`token`, `signature`, `enr`, `uid`, `key`...), the username
beside a TURN URL, a JWT or a bearer token (`src/core/audit.ts`
`secretShaped`). Live runs only: the window and demo runs are not audited.
Shown in Settings, Command line and agents.

## Logging

Logs carry camera ids (opaque, never a MAC) and model names, never tokens, keys, `enr`, MACs, IPs from
the real network in shared output, or URLs with signatures. The stream
server's stderr is filtered the same way before it reaches the dev tools
panel.

## Development rules

- Sign-in values from the environment: `WYZE_EMAIL`, `WYZE_PASSWORD`,
  `WYZE_KEY_ID` and `WYZE_API_KEY` are read only by the two human-run sign-ins,
  `cam-ui login` (on a terminal, not under the fake Wyze) and
  `pnpm wyze:capture` (on a terminal, never under tests or CI). Never by the
  window, the engine, `cam-ui run`, CLI scripts, MCP, other `scripts/` or
  tests (a CLI test checks that no other tracked file under `src`, `test`
  or `scripts` names them). Neither prints, logs or writes a value, and
  the second-factor code is always typed. The values come from your own
  secrets file, outside the repo, loaded into the environment of that one
  command only; never export them in a shell profile or put them in a repo
  file.

- Never print a token, key or `enr`. Pipe real output through `jq` so only
  shapes, counts and booleans reach the terminal.
- Real camera names, MACs, IPs, serials and pictures never go into files,
  commits, PRs, screenshots or logs. Fixtures are invented.
