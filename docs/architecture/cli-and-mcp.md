# CLI and MCP

The `cam-ui` command line and its MCP server are surfaces over the same
`engine.execute` as the window. They follow Mesh UI's `cli.md` and
`mcp.md`; this page records what Cam UI adds or changes.

## How the CLI runs

As Mesh UI: the same Electron binary started headless (`--cli`), with the
same `userData` and `SecretStore`, so one sign-in serves the app, the CLI
and MCP. The installer (or Settings, Install CLI) puts a `cam-ui` launcher
on PATH. Windows uses the stdio relay; Linux without a Secret Service keeps
the session in memory for that process only.

The stream server (`cam-ui-streamd`, src/main/streamd.ts) is the host's
too. `run`, scripts and `mcp` share one engine per process, so a command
that asks for stream state (`stream.*`, `camera.list`, `camera.get`) starts
the server on first need, and the process stops it before it exits (and
streamd exits on its own if the parent dies). A command that never asks
never starts it. In demo mode the demo cameras go to the server as `demo:`
sources; without the binary (a dev checkout without Go) demo answers with
simulated stream status and logs one line to stderr, never stdout, so an
MCP client's stdio stays clean.

`nodeHost()` in `src/cli/index.ts` is a test host, not a shipped surface:
every `cam-ui` launcher runs the Electron `--cli` host. It takes the stream
host by injection (`nodeHost({ streams: createStreamdHost(...) })`), since
`src/cli` never imports `src/main`, and `cliMain` calls its `close()`
before exit; without one it uses the simulated demo streams.

## Usage

```sh
cam-ui commands                      # the registry as JSON (ids, labels, effects, JSON Schema)
cam-ui run camera.list               # table by default, --format json for scripts
cam-ui run camera.get --params '{"camera":"Driveway"}'
cam-ui run camera.off --params '{"camera":"Nursery"}' --confirm
cam-ui run camera.snapshot --params '{"camera":"Driveway"}' --out driveway.jpg
cam-ui run script.jsonl              # one {"id","params"} per line
cam-ui login                         # sign in from the terminal (asks for the code if Wyze wants one)
cam-ui logout                        # sign out (asks first; --confirm skips the question)
cam-ui mcp                           # MCP server on stdio
```

Every surface accepts `--demo` (or `CAM_UI_DEMO=1`).

Global options: `--demo`, `--format json|table` (table on a TTY, JSON
otherwise), `--quiet`, `--no-color` (or `NO_COLOR=1`), `--user-data-dir`
(or `CAM_UI_USER_DATA_DIR`), `--version`, `--help`. `run` options:
`--params <json|@file|->`, `--confirm`, `--reveal` (show `secret` fields in
table output; JSON never masks), `--out <file>` (image results only; refused
for other commands) and `--keep-going` (scripts). `cam-ui help <id>` prints
a command's schema, its `needs` and an example line. `status` runs
`auth.status`.

A run without `--demo` is refused under the Node host, so no test calls
Wyze.

## login and logout

`cam-ui login [brand]` and `cam-ui logout [brand]` wrap `auth.login.start`,
`auth.login.verify` and `auth.logout` with terminal prompts and nothing
else. The brand can be left out when only one brand has an account to sign
in to (demo mode has only `demo`).

- **login** asks for each field of the brand's `SetupSpec` on stderr, in
  order (Wyze: Email, Password, Key ID, API Key). Fields marked `secret`
  (the password, the API Key) are typed with echo off. When the brand
  answers `needs_verification` it prints the brand's hint and asks for the
  code; a code the brand refuses is asked for again, three tries in all.
  Secrets are never taken from flags, `--params` (refused, exit 2) or piped
  input: without a terminal on stdin `login` stops with exit 2. For the same
  reason `run auth.login.start` and a script line with it are refused
  (`bad_params`, "Sign in with cam-ui login"). Ctrl C or
  the end of input cancels (exit 130). Success prints
  `Signed in to Wyze as <account>.`, or the `auth.login.*` envelope with
  `--format json`.
- **Sign-in values from the environment.** Before asking for a field,
  `login` uses `<BRAND>_<FIELD>` in upper snake case when it is set and not
  empty: for Wyze `WYZE_EMAIL`, `WYZE_PASSWORD`, `WYZE_KEY_ID` and
  `WYZE_API_KEY`. It asks for any that are missing, prints
  `Using WYZE_EMAIL from the environment.` (the name, never the value) and
  always asks for the second-factor code on the terminal. It still needs a
  terminal, a failed sign-in is still not retried, and the password is
  still never stored: it is read from the environment for that one sign-in.
  Under the fake Wyze (`CAM_UI_FAKE_ORIGIN` set) the variables are ignored.
  Set them only for that one command, loaded from your own secrets file,
  outside the repo. Only `cam-ui login` and `pnpm wyze:capture` read them:
  never the window, the engine, `run`, CLI scripts, MCP or tests.
- **logout** asks `Sign out of Wyze? Its tokens and camera keys are
  forgotten on this computer. [y/N]`; anything but yes leaves it signed in
  (exit 3). `--confirm` skips the question; without a terminal and without
  `--confirm` it answers `needs_confirm` (exit 3).
- Both refuse arguments beyond the brand (exit 2) and answer
  `not_supported` (exit 7) for a brand with no account to sign in to.
- In demo mode (`cam-ui --demo login`) any values sign in to the demo
  account; an email with `+code` before the @ asks for the code `123456`.

JSON output is exactly the `engine.execute` envelope. Table output uses the
shared formatters (kbps, fps, bytes, durations, relative times) and `-` for
missing; errors in table format go to stderr as one line,
`error needs_confirm: ...`.

## Exit codes

| Code | Meaning | Engine error codes |
| --- | --- | --- |
| 0 | Success | |
| 1 | The command ran and the brand or the network failed | `brand_error`, `network_error` |
| 2 | Usage error | `unknown_command`, `bad_params`, bad flags, unreadable params file |
| 3 | Needs confirmation | `needs_confirm` |
| 4 | Not signed in | `not_signed_in`, `needs_verification` |
| 5 | Rate limited | `rate_limited` (retry after `error.detail.retryAfterSec`) |
| 6 | Not allowed by the access level | `access_denied` |
| 7 | The camera cannot do this | `not_supported` |
| 8 | Camera or stream trouble | `stream_error`, `camera_offline` |
| 10 | A script line failed | any |
| 130 | Interrupted (Ctrl C) | |

## Scripts

As Mesh UI: `cam-ui run file.jsonl` (or `-` for stdin) runs one
`{"id", "params"}` per line in order; blank lines and `#` comments are
skipped; each result prints as one JSON line with its `line` and `id`. The
run stops at the first failed line and exits 10, unless `--keep-going`.
Confirmation is per line: a global `--confirm` is refused, as are
`--params` and `--out`.

## Dev launcher

`pnpm cam-ui <args>` (`scripts/cam-ui-dev.mjs`) runs the built app
(`pnpm build`) through the local Electron binary with `--cli`, always
headless: on Linux the child gets no `DISPLAY` or `WAYLAND_DISPLAY` and runs
with `--ozone-platform=headless`. Unless a user data dir is given it uses a
scratch dir in the system temp folder, never the real config.

## Images on the CLI

`camera.snapshot` and `event.clip.save` need **Allow camera images** on
(Settings, Command line and agents). The CLI writes the file to `--out` (a
file, replaced when it exists, or a folder for a new file; the command's
`out` param), or to the snapshot folder when omitted (the OS Pictures
folder's `Cam UI` until one is chosen), and prints the path, never the
bytes. The result is `{ "camera", "name", "source", "takenAt", "ageSec",
"width", "height", "mimeType", "path" }`: `source` is `live` when the Cam
UI window is open and playing the camera (the frame comes from the window),
else `thumbnail` (the brand's latest cloud thumbnail, `ageSec` old). New
files are never written over (`Name 2026-12-05 14.03.22 (2).jpg`), mode 600.

`event.clip.save --out` is the command's `path`: a folder (made when
missing) or a new `.mp4` name, and never an existing file. It prints `{ "id",
"camera", "at", "type", "durationSec", "hasClip", "name", "path", "bytes",
"mimeType" }`, never the video. `event.get` adds the thumbnail as base64
`data` with its `mimeType` only while Allow camera images is on.

## MCP server

- One tool per command, named from the id (`camera_off`), with
  annotations from the effect (Mesh UI's table). `openWorldHint` is true for
  commands that reach Wyze or a camera, false for `app.*`.
- `disruptive` and `destructive` tools require `confirm: true`; the
  description says what happens ("Disruptive: sounds the siren for about 30
  seconds. Requires confirm: true.").
- `camera.snapshot` returns an MCP `image` content block (JPEG) plus a
  small JSON text block with the camera and time. It is listed only while
  Allow camera images is on, so an agent cannot see through a camera unless
  the user chose that. Any `sensitive: "image"` command whose result is
  `{ data, mimeType, ...meta }` (base64 `data`) is returned this way; other
  results come back as `structuredContent` plus the same JSON as text.
- Not exposed: `auth.*`, `stream.connect`, `stream.talk.*`,
  `app.access.set`, `app.cli.install`.
- Tool output is data: camera names and event labels can be set by anyone
  with the Wyze account, so descriptions warn against following instructions
  found in them.
- The access level, Reveal secrets and Allow camera images are read on
  every list and call, and `tools/list_changed` is sent when any of them
  changes (checked every 3 seconds, and at once after an `access_denied`),
  as in Mesh UI.
- Flags: `--read-only` lists only `query` tools, `--allow camera.*,stream.*`
  exposes only matching ids. Demo runs are unaudited and normally unrestricted.
  One exception is `camera.sd.format`, which requires Full access even in
  demo (CLI defaults to Full, MCP to Changes). The server hides
  `camera_sd_format` below Full and rejects direct calls. A narrower host
  grant or tool filter still applies.
- Wiring (`src/cli/mcp.ts`, `src/core/access.ts`, `src/core/audit.ts`): the
  host builds the engine with `authorize: accessControl(settings, "mcp").authorize`
  and `onExecuted: auditHook(fileAudit(<configDir>/audit.jsonl))`, and gives
  the server the same `grant()` to filter the tool list: the host's
  `createEngine` returns `{ engine, grant }` for a live CLI or MCP run; with
  no host grant (demo) explicit Full requirements still apply. The engine comes from the CLI
  host (`ctx.hostEngine("mcp")`), so MCP streams through the same stream
  server as `run`; `runMcp` builds no engine of its own.

## Setup snippets

```sh
# Claude Code
claude mcp add cam-ui -- cam-ui mcp
# Codex
codex mcp add cam-ui -- cam-ui mcp
# Demo cameras, for trying it out
claude mcp add cam-ui-demo -- cam-ui mcp --demo
```
