# Wall

Mockup: [01-wall](../../mockups/01-wall.html). Route `#/`, the home view.

Every camera live on one screen. This view is the reason the app exists, so
it gets the whole window: no hero, no sections, no 1000px column.

## Topbar

- Crumb "Cameras", subtitle from live data: "6 cameras · 4 live, 1
  offline, 1 off", "4 of 6 cameras · Outside".
- **Group** dropdown (`tool` size): All cameras, then the user's groups
  ("Outside", "Inside"), each with its count, then "Edit groups…" (opens
  Settings at Cameras). View state.
- **Layout** dropdown: Auto, 1 x 1, 2 x 2, 3 x 3, 4 x 4, 1 + 5 (one large
  tile and five small), 1 + 7. View state, remembered per group.

## Grid

- Tiles are 16:9 and the grid fits the window: Auto picks the column count
  that shows every camera in the group at the largest size without
  scrolling. Fixed layouts that hold fewer tiles than the group scroll
  vertically, a row at a time.
- 12px gutter around the grid, 8px between tiles. Tiles have the card
  radius (12px) and a 1px `border-border/60` edge; the video fills them
  edge to edge (`object-fit: cover`, letterboxed in "1 x 1").
- Order comes from Settings, Cameras (`app.cameras.order`). Drag the
  picture onto another tile to swap them in one save. The original dims
  and a small preview follows the pointer. It uses one visible frame, or
  just a label when there is no picture, and respects Show names. The
  destination gets an inset outline and a Swap chip. Escape cancels.
  Controls on the picture do not initiate drags.
- Hidden cameras (`hidden: true`) never appear on the wall but stay in the
  palette and on Camera.

## Tile

- **Name label**, bottom left: a small chip on `bg-background/72` with a
  backdrop blur, status dot then the name ("Front door"), plus the word "Motion" in
  the warning colour (the dot turns warning too) for 30s after the camera's
  latest motion or person event. No gradient scrim. The events come from
  the app's one `event.list` poll (`lib/events.ts`: every 60s, 30s while
  Events is open), so an event read after its 30s have passed shows no
  Motion.
- **Hover tools**, top right, appear on hover and focus (opacity only), as
  chips on the same translucent surface: Mute or unmute, Snapshot
  (`camera.snapshot`, also `S` on a focused tile), the light (Spotlight
  when the camera has one, else Floodlight: a lit or struck-out bulb for
  on or off, toggled with `camera.spotlight.set` or
  `camera.floodlight.set`), Open. Nothing disruptive is one click away on a
  tile; the siren and power off are on Camera.
- **Stream badge**, top left on hover: "HD · LAN", "SD · Relay",
  "HD · Direct" or "HD · Cloud" (any camera on the Wyze cloud path) in
  `text-2xs` mono, so a slow tile explains itself. The words are in
  [camera.md, Paths and routes](camera.md#paths-and-routes).
- **Video:** a live tile plays its camera over WebRTC (`features/wall/useWebRtc.ts`):
  the SDP goes through `stream.connect`, so the window never sees the stream
  worker's pipe or token. Until the first frame the tile is blank.
  After 3 seconds without a new frame, the dot beside the camera name
  turns yellow. With names hidden, the dot appears alone at bottom left.
  Keep the last picture at normal brightness without a banner until it is
  30 seconds old. Then dim it and show “Reconnecting…” in the centre.
  Only a new frame from this camera resets the timer.
  Failed players show No video and Retry. No illustrated fallback is used.
- Visible tiles offer while Connecting for on-demand LAN and WebRTC
  cameras. They share one camera connection across viewers. Opening Camera
  reuses the selected player and keeps other healthy players muted for up
  to 45 seconds. Returning within that time reuses them. Hiding the window,
  leaving the video views or changing sessions clears the unused players.
  The worker releases each source 15 seconds after its last viewer leaves.
  Pending offers wait up to 10 seconds at a time, then retry after 1 second
  for the first 25 seconds before counting failed offers. See [stream worker](../../architecture/stream-server.md).
- Audio is muted on every tile by default. Unmuting one tile mutes the rest
  (the Mute tool, the tile menu, or `M` on a focused tile). View state.
- Double-click or `Enter` opens Camera. Right-click opens the tile menu:
  Open, Snapshot, Reconnect, Mute, Restart camera…, Hide from wall, Move
  to group. Restart camera… (`camera.restart`, disruptive) asks first in
  the confirm dialog, titled "Restart Front door?" with the engine's
  `needs_confirm` message. The toast changes from “Sending restart request
  for Front door” to “Requested restart of Front door” or an error.
  The tile continues to show the reported camera and stream state.
- States (Connecting, Reconnecting, Offline, Camera off, Not supported) as
  in [../overview.md#camera-states](../overview.md#camera-states). The state
  is `stream.status`'s (polled every 2s) when it reports the camera, else
  `camera.list`'s. The mapping is `features/wall/cameraState.ts`; the demo
  scenario `states` puts one camera in each. Over a live camera, the tile's
  own connection adds Connecting (first connection coming up) and
  Reconnecting. Player retries wait 1s and 2s. After three failures
  without a decoded frame the player pauses. Retry rebuilds the local
  peer. A failed camera connection has its own recovery budget of five
  attempts per route, with automatic cloud fallback after two LAN
  failures where offered. A failed cloud retry returns to LAN once per
  outage. A manual path selection prevents automatic switching.
  An online camera whose stream fails shows "No video".
- Reconnect runs `stream.restart` and starts the tile's connection afresh.
  The Offline tile's **Retry** does the same (the engine looks the camera up
  again first) and shows Connecting at once; the tile says why it is
  offline in `text-2xs` under "Last seen" (the reasons are in
  [../overview.md#camera-states](../overview.md#camera-states)).
  Beside Retry, a camera that offers the cloud path and is neither on it
  nor pinned to it gets **Try Wyze cloud** (`stream.path.set`, a write: the
  same pin as Settings, Cameras, Stream path), as on the Camera view's
  control bar; both read `tryPath` from `cameraState.ts`. It is hidden
  while Retry runs.
- Settings, Wall applies here: Default layout (until a layout is picked for
  the group), Show camera names (when off, Motion and the stall warning
  dot can still appear), and Show stream badge on hover.
- Which tools and items a tile shows is `tileActions` in
  `features/wall/TileMenu.tsx`: Snapshot, the light (Spotlight or
  Floodlight) and Restart camera… are hidden on a camera without the
  capability. The light and Restart
  show disabled with why ("Garage is offline", "Living room is off")
  while the camera cannot take them; Snapshot stays enabled, since an
  offline camera falls back to its cloud thumbnail. The Camera off tile's
  Turn on (`camera.on`) shows disabled with why on a camera without power.

## Empty states

- **No camera account yet.** While no camera account is signed in
  (`auth.status` says `signedIn: false`, demo's `signed_out` scenario
  included), the wall shows, centred and with no grid, Group or Layout:
  the app icon, "No camera account yet", a line pointing to Settings,
  Camera accounts, an **Open Settings** button (goes to
  `#/settings/account`, the Camera accounts section), and the small line
  "Just looking? **Try demo mode**" (`app.demo.set`, restarts in demo mode).
  In demo mode the link reads **Load the demo cameras** and runs
  `demo.scenario.set default` instead, since a restart would change
  nothing. Signing out of the last account brings this state back; there is
  no sign-in page outside the shell.
- **No cameras on the account:** one centred muted sentence, "No cameras on
  this account yet. Add one in the Wyze app, then press Refresh."
- **Every camera hidden**, or **an empty group:** one sentence saying so.

## Full screen

`F11` makes the window full screen and hides the topbar after 3s with no
pointer movement; moving the pointer brings it back. The grid uses the
freed height. A wall left running this way is the "kiosk" use.

## Performance

- New wall offers start at least 120 ms apart, with up to three in flight.
  The open camera gets priority and a fourth slot. Healthy retained
  players return immediately. Leaving the view cancels queued offers.
- Suspend closes players and drops retained views. Resume, browser network
  events and changes to the host's network interfaces trigger recovery
  after one second of quiet. Only visible cameras restart initially.
  Others rearm when viewed. The window uses `stream.restart` with
  `cached: true` to preserve the current path and avoid account refreshes.
- For automatic quality, two reports of new packet loss, incomplete frames
  or distinct source failures within 12 seconds request SD. Thirty seconds
  of steady SD playback restore the size-based target. The same rule
  applies in Camera, where the usual target is HD. Out-of-order arrivals
  alone do not lower quality.

- With more than four sources from a backend, the window initially
  requests SD on unsaved LAN cameras to reduce simultaneous HD starts.
  A saved quality always wins. Cloud has one stream and skips automatic
  quality switching.
- Tiles under about 480px wide ask for SD by default (Settings, Quality for
  small tiles), larger ones HD. A camera with a saved quality
  (`stream.quality.set`) keeps it; otherwise the tile switches the stream
  with `stream.quality.set` and `save: false`. Automatic HD upgrades wait
  800 ms for layout to settle. SD downgrades wait 10 seconds so a short
  visit to the wall does not switch quality twice. Leaving the wall,
  changing the target or stopping playback cancels the pending change.
  The worker has one quality per camera, so the tile that asked last wins.
  Supported live LAN sessions
  change resolution in place when moving between the wall and Camera.
  The stream badge follows the received resolution.
- A tile scrolled out of view, or in a hidden window for 30s (unless
  Settings keeps streams running in the background), closes its connection
  and keeps its last frame (copied to a canvas just before it closes).
- Decoding is the browser's (hardware where available). The stream server
  never transcodes.
