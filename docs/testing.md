# Testing

Local-first and fast, as in Mesh UI: `pnpm check` (typecheck, test, `go vet`
and `go test ./...` in `streamd/` via `pnpm streamd:test`, build) before
calling work done; it needs Go installed. GitHub Actions only runs a light cross-platform
smoke on PRs and the release builds.

## The sandbox rule

The maintainer's cameras are real and watch a real home. Agents may read,
never change, and never look.

- **Read-only checks are allowed:** `query` commands that return metadata
  (`camera.list`, `camera.get`, `stream.status`, `event.list`), a few
  sequential calls, no polling loops, honouring `rate_limited`. Pipe output
  through `jq` so only shapes, counts and booleans reach the terminal.
- **No pictures.** Agents never run `camera.snapshot`, `event.get`
  thumbnails or `event.clip.save` against real cameras, never open a real
  stream in a window, and never screenshot one. "Allow camera images" stays
  off on the maintainer's machine unless they turn it on themselves.
- **Never a `write`, `disruptive` or `destructive` command on real
  cameras**, on any surface, even with `confirm`. No siren, no power, no
  settings.
- **How a CLI reaches the real session:** as Mesh UI, point the dev
  launcher at the app's config dir for one read-only command
  (`CAM_UI_USER_DATA_DIR=~/.config/cam-ui pnpm -s cam-ui run camera.list
  --format json | jq 'length'`). Never open, copy or decrypt
  `session.json`. If not signed in, record it and stop.
- **Everything else is sandboxed:** tests, screenshots and every window an
  agent starts use a throwaway user data dir and demo or fake data, and run
  headless (never on the maintainer's display).

## Guards and helpers

- `test/setup.ts` runs before every test file and makes `fetch` throw for
  any Wyze host (`wyze.com`, `wyzecam.com` and their subdomains) before a
  request is sent. Local requests to the fake server pass through.
- Every `--fake` flow needs the fake's loopback origin (M5's near miss: a
  CLI call with the fake's account and no `CAM_UI_FAKE_ORIGIN` would have
  sent it to real Wyze). The dev launcher (`scripts/cam-ui-dev.mjs`)
  refuses, exit 2 before Electron starts, any CLI run that names the fake
  (`--fake` anywhere, or a fake account's email, password, Key ID or API
  Key in its arguments, an `@file` or a `.json`/`.jsonl` it names), and
  any `login` (it asks on the terminal, out of the launcher's sight;
  the maintainer's real sign-in sets `CAM_UI_REAL_WYZE=1`, agents never
  do) without `CAM_UI_FAKE_ORIGIN`, and any `CAM_UI_FAKE_ORIGIN` that is not
  `http://127.0.0.1:<port>` (or `localhost`, `[::1]`); `--demo` runs pass.
  `--fake [command...]` and `e2e-smoke.mjs --fake` stop the fake and start
  nothing when it gives no loopback origin. To run a CLI command on the
  fake: `node scripts/cam-ui-dev.mjs --fake node scripts/cam-ui-dev.mjs run
  <id> ...`. Tests: `scripts/cam-ui-dev.test.ts`.
- `src/core/commands/testkit.ts` runs a command through `engine.execute`
  on a fresh demo engine (`demoEngine`, `run`, `runOk`, `runErr`), so
  command tests go through the same validation, `needs`, confirm and error
  mapping as the surfaces. Test-only specs go in its `commands` option.
  Its demo backend and demo stream server share one world, so a write shows
  in stream status. Pass `backend: createDemoBackend({ clock, scenario })`
  for a fixed clock or another demo scenario.
- `src/core/demo/backend.test.ts` keeps the fixtures honest: each camera's
  capabilities match the methods it uses (`not_supported` without them),
  settings are `null` exactly when the capability is missing, cameras and
  stream status agree in every scenario, and ids, addresses and the account
  are invented.

## Streaming reliability

Run `pnpm test:streaming` on Linux with Go and Electron installed. It
builds the worker and app, runs focused host, viewer and simulated camera
tests, then injects a 6.3-second network interruption into the fake peer
in headless Electron. It needs no account or phone. The check requires
stall detection, the same stream, zero camera redials and renewed
presentation of frames. The negative
control is the broken-signaling case in `pnpm test:e2e`. See the
[release gates](wyze-streaming.md).

The wall return test in `pnpm test:e2e` opens Camera for 37 seconds,
then checks stream identity and fresh frames on the wall. A second visit
checks that the other viewers close after 45 seconds while Camera plays.

The playback endurance suite under `pnpm test:e2e` forces a local
presentation stall, checks automatic recovery with the original producer,
verifies the HD downgrade delay, then runs 100 wall returns
including 20 direct switches between cameras. It requires new frames on
each return and one viewer per retained camera at each checkpoint. After
garbage collection it compares renderer heap, DOM node and event listener
counts to the tenth return. The limits are 12 MiB, 2,000 nodes and 500
listeners of growth. These checks catch accumulating views and players.
Native decoder memory stays outside these measurements.

`pnpm test:streaming:overnight` runs a separate eight-hour Linux test in
headless Electron with a temporary demo profile. It mixes seeded random
camera visits and returns with interrupted video tracks and browser
offline/online events, simulated camera restarts that remove the producer,
and paused players. It waits for resumed frames, checks viewer counts,
samples wall frame progress every 500 ms with a 12-second limit and
compares post-GC renderer samples against the first return. Growth limits
are 16 MiB of JS heap, 2,500 DOM nodes and 600 listeners. This exercises
application recovery without changing the host network or sleeping the
computer. For a shorter run set `CAM_UI_SOAK_SECONDS=80`. Runs below
120 seconds skip idle waits and always exercise all three faults.
Neither the regular check nor the usual end-to-end suite starts this test.

Run `pnpm test:streaming:cold` to measure 30 fresh connections per path.
Each timed interval starts before creating the viewer offer and ends when
the loopback receiver has seen the H.264 parameter set and a keyframe.
The LAN producer uses an invented clip and KVS uses a local WebRTC peer.
Each test creates its own worker state. No camera account is needed.
For concurrency checks run `go test -race ./...` inside `streamd/`.

## Layers

| Layer | Tests |
| --- | --- |
| Commands | Every command through `engine.execute` on the demo backend, with its `bad_params`, `needs_confirm`, `not_supported` and `access_denied` cases |
| Wyze client | Against `test/fake-wyze/`: sign-in, second factor, refresh, rate limits, property writes, events, error mapping |
| Stream server | Go tests in `streamd/`: private pipes, authentication, cancellation, on-demand sessions, synthetic packet loss, real loopback viewers and demo clip looping |
| Stream server client | Against `test/fake-streamd/` (a Node stand-in for the same contract): start, ready line, stdin config, token on every call, restart after a crash, giving up after repeated crashes, error mapping, no token or source URL in errors or logs |
| Host wiring | `src/main/streamd.test.ts`: binary resolution (dev and packaged), start on first need, demo cameras as `demo:` sources, stop on quit, the missing-binary fallback, and that the server dies with its parent; the real binary too when `pnpm streamd` has built it |
| Main and streamd together | `pnpm test:e2e` ([below](#main-and-streamd-together)): the built app and the real binary in demo mode, headless, checking a wall tile decodes frames and the server exits with the app; and [sign-in on the fake](#sign-in-on-the-fake) the [Camera view on the fake](#camera-view-on-the-fake), [Events on the fake](#events-on-the-fake) and [paths on the fake](#paths-on-the-fake) in live mode |
| Renderer | Component tests for the wall layout math, state mapping and the confirm flow; `pnpm ui:shot` screenshots in demo mode |

## Main and streamd together

`pnpm test:e2e` runs `test/e2e/streamd-smoke.test.ts`, about 45 seconds,
so it is not part of `pnpm check`; run it when a change touches main, the
stream commands, `streamd/` or the wall player. It needs Go and runs on
Linux (on macOS closing the last window does not quit the app).

`scripts/e2e-smoke.mjs` is the check itself (`--help` lists its options).
It builds `out/` and `resources/bin/cam-ui-streamd` when they are stale,
starts the app as `scripts/ui-shot.mjs` does (demo mode, a temp user data
dir, `CAM_UI_HEADLESS=1`, no display on Linux, DevTools on a random port),
and waits on the wall until a tile's `<video>` reports decoded frames
(`getVideoPlaybackQuality`). It checks the drag preview and Swap marker,
cancels with Escape, then drags two live tiles to swap them, pauses
one picture to check that the warning dot appears without a banner
through a player replacement, verifies recovery, toggles the demo spotlight
on and off, then opens the camera and
holds Talk with synthetic audio. It checks the gain on a quiet PCM packet,
loops the generated microphone signal through AAC and compares the decoded
440 Hz tone with 35 Hz rumble. Playback is disconnected for these checks.
Releasing outside the button must stop the audio track. The Go suite
exercises the viewer channel with a stub speaker, including burst timing,
backlog limits, rapid re-press and disconnect during a hold. The smoke test then closes
the window and checks every
`cam-ui-streamd` process under the app has exited. The page only ever
calls `window.cam`; the worker's pipe and token stay in main.

The test runs it three times: against the app as built, which must pass,
and against two staged copies that must fail: one with no binary in
`resources/bin/`, and one whose binary plays clips cut down to their SPS
and PPS, so cameras are live and connect but no picture is ever sent.

`pnpm test:e2e` runs its files one at a time (`--no-file-parallelism`), so
two files never build `out/` at once; together about twelve minutes.

### Sign-in on the fake

`test/e2e/signin-fake.test.ts` runs the same script with `--fake`: live
mode, not demo, against the fake Wyze (`test/fake-wyze/`, started inside
the script on a random `127.0.0.1` port, with `CAM_UI_FAKE_ORIGIN` as
`pnpm dev:fake` sets it, so its cameras play as demo clips). Through the
window, the way a person does it, it:

1. opens Settings, Camera accounts and **Sign in…**, types the account,
   then the Key ID and API Key, and the code (`totp@example.com`, 123456);
2. waits for Cameras found to list cameras, then **Open the wall**;
3. waits for a tile to decode frames, as the demo run does;
4. checks the brand's section in `session.json`: present while signed in
   when there is a real keychain, never written when there is none;
5. signs out (**Sign out…**, confirmed) and checks the stream server holds
   no camera, the wall has no tile video and the sign-in secrets are gone
   (the section may stay only as the camera id key, which sign-out keeps
   so ids stay the same: a ciphertext no longer than that key alone);
6. closes the window and checks `cam-ui-streamd` exited with the app.

Sign-out sends the stream server an empty camera list; the process itself
stops with the app. The run reads the server's own camera count from its
`cameras` log line: in `--fake` the app runs from a staged copy whose
`cam-ui-streamd` is a wrapper that copies the server's stderr (log lines,
never a key or source) to the run's temp dir. `stream.status` cannot show
it, since it hides cameras the account no longer lists. With a keychain the run uses the app's existing
"Cam UI Safe Storage" key; `session.json` lives only in the run's temp
user data dir.

It must fail twice more: with `--break-signin` (the fake answers 500 to
every sign-in) and with a staged app that has no stream server binary.

### Camera view on the fake

`test/e2e/camera-fake.test.ts` runs the script with `--fake --camera`. After
signing in as above, and before signing out, it:

1. opens Den from the wall by double-clicking its tile and waits for the
   Camera view to play it;
2. turns **Motion detection** on and waits until the fake's `P1047` and
   `P1001` are `1` and the switch shows on (night vision has no Wyze cloud
   route, so no fake camera shows it; motion detection is the control);
3. presses **Snapshot** and checks one picture (PNG or JPEG) landed in the
   run's temp folder (`snapshotDir` in the temp `settings.json`), where the
   toast says;
4. presses **Restart camera…**, checks the confirm names Den and nothing
   restarted while it was open, confirms, and waits for the fake to record
   the `restart` action; then checks Den's wall tile plays and decodes new
   frames;
5. opens Nursery (Cam Pan v3, the fake's camera with `ptz`), presses and
   holds **Pan right**, checks the arrow lights while held and no failure
   toast shows, then sends `camera.ptz.goto` and checks it answers ok. The
   fake plays every camera as a demo clip and keeps `ptz=true` for the Pan
   camera (`fakeSource` in src/main/streamd.ts), so the stream server moves
   its demo position: the step crossed IPC, the engine and the stream
   server's API for that camera. This verifies command delivery. Physical
   movement remains unverified.

Sign-in, the wall, the Camera view and the writes spend the Wyze client's
budget (about 30 requests a minute) within a few seconds, so one Wyze step
can wait up to a minute (the restart, or Den's tile redialing after it);
the run allows 75 seconds for each. The snapshot waits until Den plays in
the Camera view, since the fake's cloud thumbnail is unreachable. About 80
seconds a run.

It must fail once more with `--break-control` (the fake refuses every
`set_property`), `--break-confirm` (the confirm is answered Cancel) and
`--break-snapshot` (the snapshot folder is a file), each failing only its
own check.

### Events on the fake

`test/e2e/events-fake.test.ts` runs the script with `--fake --events`. The
fake serves real media for its events: the demo's Front door clip
(test/fixtures/demo/events/front-door.mp4) and a JPEG frame of it
(test/fake-wyze/event-thumbnail.jpg), so the player has frames to decode.
Before signing in, the run sets Events' last seen to a day ago (the
`cam-ui:events-seen:v1` view state, then a reload), as for a person who
last opened Events yesterday; a first run starts it at now and would count
nothing. The fake dates its events once, from its start time
(`fake.eventsAt`), so an event's id (which holds its time) is the same in
every list for the fake's life, `pnpm dev:fake` included. The app runs in a
whole-hour time zone (`TZ`) whose midnight falls in the hour before the
earliest of the cameras' newest events, so whenever the run starts every
camera has events today and yesterday. Then it:

1. checks the topbar's Events button counts unseen events
   ("Events, N unseen");
2. opens Events from that button and checks every event `event.list`
   answers is a row (`data-testid="event-row"`) under its own day header,
   Today or Yesterday, with its thumbnail decoded, and that the count is
   gone;
3. picks the camera of the newest event with a clip in the **Camera** filter and
   checks the list narrows to that camera's three events;
4. selects that camera's oldest event with a clip and checks the player
   (`data-testid="event-player"`) decodes that event's clip: `videoWidth`
   above 0, at least 5 frames, `currentTime` past half a second and still
   moving 300 ms later;
5. presses **Save clip** and checks one MP4 landed in the run's temp folder
   (`snapshotDir` in the temp `settings.json`), where the toast says, with
   the fake's bytes and mode 600 (not checked on Windows);
6. presses **Open camera**, follows the first today strip thumbnail, and
   checks Events opens at that event, filtered to the camera.

Concurrent previews share event lookups within the client's budget. The
run allows 75 seconds for each media check. The broken-player run also
checks for a decoded preview and **Retry clip** after playback fails.

It must fail twice more: with `--break-player` (the fake's clip is a bare
`ftyp` box) and `--break-save` (the clip folder is a file) together, each
failing only its own check; and with `--break-list` (the fake answers 500
to every event list), which fails the list and the unseen count.

### Paths on the fake

`test/e2e/paths-fake.test.ts` runs the script with `--fake --paths`. Two
fakes stand in for what only real cameras and Wyze's servers can show,
both on `127.0.0.1` and random ports:

- **The fake KVS peer** (`streamd/cmd/fake-kvs`, a Go helper never
  shipped: `pnpm streamd` builds only streamd's main package; the run
  builds it into its temp dir). A KVS-shaped signaling websocket that
  takes a dial only with the URL's `X-Amz-ClientId` and `X-Amz-Signature`,
  and a Pion peer behind it that answers the offer, trickles loopback
  candidates and plays the demo Front door clip at 15 fps. Its
  `--mode silent` takes the websocket and never answers.
- **An unreachable camera.** `startFakeWyze({ signalingOrigin, unreachable:
  true })` points `get-streams` at the fake KVS peer and gives Kitchen (a
  Cam v3, `UNREACHABLE_MAC`) the IP `127.0.0.1:<port>` of a UDP socket that
  answers TUTK discovery and nothing after, so streamd's session times out
  (`timeout`). It answers discovery on purpose: a camera that never
  answers would start streamd's LAN search, a broadcast on the real
  network.

`fakeSource` (src/main/streamd.ts) leaves `kvs:` sources and sources to a
loopback address as they are, so those two reach streamd while every other
fake camera plays its demo clip, and the host starts streamd with
`--dev-loopback-signaling` only in that mode, which main sets only with
`CAM_UI_FAKE_ORIGIN`. After signing in as above, and before signing out,
the run:

1. waits for Kitchen's first TUTK dial to fail and the engine's stale-IP
   check to run on it;
2. pins Kitchen to TUTK (`stream.path.set`) and waits for five automatic
   retries. It must stay on TUTK with `reason: "override"`.
3. clears the pin (`auto`) and waits without pressing Retry. After
   the first failure it must stay on TUTK (`reason: "model"`) and prepare
   signaling. The second moves it to WebRTC with `reason: "fallback"`.
   The fake account must receive just one signaling lookup across both.
   The worker's failure events count dials even when the status changes
   between two window polls.
4. checks Kitchen's wall tile decodes frames from the fake KVS peer and
   `stream.status` says `live`, path `webrtc`, route `lan`. It then sends
   `pause` and `resume` to the loopback fake over stdin, dropping all
   outbound camera UDP for 6.3 seconds. The original video stream must
   stop advancing, then present at least three more frames within five
   seconds without a new camera dial.
5. hovers the tile and checks the badge shows `HD · Cloud` (on screen,
   not just in the page), and that the Camera view's Details
   say Stream path "Wyze cloud, LAN" and why ("Switched to Wyze cloud
   after 2 failed LAN tries...").
6. changes the fake camera's LAN address to one that the fake host maps
   to a playable demo clip. It pauses cloud traffic until the session
   fails and verifies "No video", automatic return to LAN and decoded
   frames on the wall without clicking Retry.

`--shots <dir>` also saves the Camera view's Details and Kitchen's tile,
badge showing, in the default theme, light and dark. The retry backoff paces the seven
automatic attempts.

It must fail once more with `--break-signaling` (the fake KVS peer never
answers), which fails only the play check. Breaking the fallback count
(`FALLBACK_AFTER` 4) or the reason (a fallen-back camera reporting
`model`) fails the fallback check, and the reason also fails Details; that
was shown by hand in M6.12's PR.

`pnpm dev:fake` starts the same two fakes when Go is installed: Kitchen
fails on TUTK and moves to WebRTC on the second failure, and any camera
pinned to WebRTC plays the fake KVS peer's clip.

## Screenshots

`pnpm ui:shot` renders views headless with demo data, in the maintainer's
theme (Gruvbox Hard dark) for chat and the default theme for PRs, as Mesh
UI's AGENTS.md describes. Only demo scenes ever appear.

`scripts/ui-shot.mjs` is Mesh UI's, ported: it builds `out/` when `src/`
is newer, starts it with `CAM_UI_HEADLESS=1` (offscreen, never shown; on
Linux with no `DISPLAY` and `--ozone-platform=headless`) and a temp user
data dir, drives it over the DevTools protocol, and fails when the renderer
logs an error. `--help` lists the options. The ones used most:

- `--route '#/events'`, `--theme light|dark` (default dark), and
  `--theme-file none` for the default theme instead of Gruvbox Hard
  (`test/ui-shots/themes/gruvbox-hard.json`).
- `--crop header` (a CSS selector, here the topbar) or `--crop x,y,w,h`.
- `--drag-from <selector> --hover <selector>` holds a drag between two
  elements for a demo shot.
- `--set <name>`: a named list from `test/ui-shots/shots.ts` (`shell` is
  the topbar on every route in light and dark), with `--out-dir`.
- `--live`: starts without demo, to see the wall's no-account state. It
  never signs in and never calls a brand. `--scenario signed_out` shows the
  same state in demo mode (`--set no-account`).

## Packaging and CI

Packaging checks run locally: `pnpm streamd:all`, `pnpm dist:dir`, then
`pnpm dist:smoke` (the packaged stream server answers its ready line, the
packaged CLI and an offscreen demo window), and on Linux
`pnpm test:keychainless` (`--password-store=basic` selects `basic_text` and
no `session.json` is written). CI is only the smoke in
[build and release](platform/build-and-release.md#ci).

## Release testing

PRs, milestone reviews and releases use automated tests only. Report the
checks that ran, failures, skips and coverage gaps. No one needs to run
a camera, desktop or installer checklist before a merge or release.

Use the [streaming suites](#streaming-reliability), [headless end-to-end
tests](#main-and-streamd-together) and [packaging checks](#packaging-and-ci)
for their respective areas. The [release measurements](wyze-streaming.md#release-measurements)
include targets for future automation. Record missing coverage alongside the results.

Record device limitations in the [support matrix](wyze-api/settings-support.md).
A simulated result cannot establish physical behavior. Missing evidence
blocks only the affected new capability. It does not hold up a release.
