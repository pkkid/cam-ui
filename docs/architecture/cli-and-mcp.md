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

## Usage

```sh
cam-ui commands                      # the registry as JSON (ids, labels, effects, JSON Schema)
cam-ui run camera.list               # table by default, --format json for scripts
cam-ui run camera.get --params '{"camera":"Driveway"}'
cam-ui run camera.off --params '{"camera":"Nursery"}' --confirm
cam-ui run camera.snapshot --params '{"camera":"Driveway"}' --out driveway.jpg
cam-ui run script.jsonl              # one {"id","params"} per line
cam-ui login                         # sign in from the terminal (asks for the code if Wyze wants one)
cam-ui mcp                           # MCP server on stdio
```

Every surface accepts `--demo` (or `CAM_UI_DEMO=1`).

## Exit codes

As Mesh UI's table, plus `7` for `not_supported` and `8` for
`stream_error` and `camera_offline`.

## Images on the CLI

`camera.snapshot` and `event.clip.save` need **Allow camera images** on
(Settings, Command line and agents). The CLI writes the file to `--out`, or
to the snapshot folder when omitted, and prints the path, never the bytes.
`--format json` prints `{ "path", "width", "height", "takenAt" }`.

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
  the user chose that.
- Not exposed: `auth.*`, `stream.connect`, `stream.talk.*`,
  `app.access.set`, `app.cli.install`.
- Tool output is data: camera names and event labels can be set by anyone
  with the Wyze account, so descriptions warn against following instructions
  found in them.
- The access level is read on every call and `tools/list_changed` is sent
  when it changes, as in Mesh UI.

## Setup snippets

```sh
# Claude Code
claude mcp add cam-ui -- cam-ui mcp
# Codex
codex mcp add cam-ui -- cam-ui mcp
# Demo cameras, for trying it out
claude mcp add cam-ui-demo -- cam-ui mcp --demo
```
