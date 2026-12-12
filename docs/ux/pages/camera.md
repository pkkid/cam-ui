# Camera

Mockup: [02-camera](../../mockups/02-camera.html). Route `#/camera/:id`.

One camera, large, with every control it has. Full window width: the video
on the left, a 340px panel on the right (under the video below 1100px).

## Topbar

- Crumbs "Cameras / Front door", the last crumb a switcher listing every
  camera (Mesh UI's crumb switcher: status dot, name, model muted on the
  right, a filter field past 10 cameras).
- Subtitle: "Live · LAN · 1080p, 20 fps" ("Live · Cloud · ..." on the
  Wyze cloud path; the words are in [Paths and routes](#paths-and-routes))
  or the camera's state.
- Prev and Next buttons (`[` and `]`).

When opening a camera from the wall, the view uses its existing
`camera.list` entry and polls local stream status immediately. A route
that needs name resolution still uses `camera.get`.

## Video

- The stream at the largest 16:9 size the column allows, the card radius,
  letterboxed on `bg-muted` only inside the video box (the video chip rules
  forbid literal black). A camera on the WebRTC path starts its player
  while Connecting, as on the wall ([wall.md](wall.md), Video).
- **Control bar** under the video, one 32px row: state dot and "Live"
  (no latency figure: the stream server does not report one); then Mute
  and a volume slider. Unmute or `M` listens without microphone access.
  A six-second wait without audio shows a warning. **Talk**
  (hold the button or focus it and hold `Space` on a compatible live LAN
  stream. Release, leaving the view, losing focus or 30 seconds stops
  the microphone. Demo simulates the speaker); Quality dropdown (HD, SD); Snapshot;
  Full screen. Outline and ghost buttons only. An offline camera that
  offers the Wyze cloud path and is neither on it nor pinned to it gets
  **Try Wyze cloud** beside the state: it pins the camera to that path
  (`stream.path.set`, a write, the same pin as Settings, Cameras), its
  tooltip saying the video then goes through the internet and where to
  change it back. Hidden for every other camera.
- Pan models: arrow keys and a drag on the video pan and tilt. A faint
  crosshair shows while dragging.
- **Today strip** under the control bar: today's events as small
  thumbnails on a 24 hour track, so a glance shows when things happened.
  Clicking one opens it on Events.

## Panel

Sections in Mesh UI's card style (`bg-card/40`, 1px `border-border/60`,
12px radius), stacked 24px apart:

1. **Controls**: in this order, switch rows for Motion detection,
   Notifications, Night vision as a dropdown (Auto, On, Off), Status light,
   Flip picture, Logo (the brand's logo on the picture, `camera.logo.set`,
   for a camera with `logo`), and Spotlight or Floodlight. A row shows only when the
   camera has its capability (on Wyze today: motion detection,
   notifications and the floodlight); the section is hidden when it has
   none. A change shows at once and goes back, with an error toast, when
   the write fails. Turning motion detection or notifications off asks
   first (`confirmWhen`): the switch stays on while the yellow confirm shows
   the engine's message, and Cancel leaves it on. A value the camera does
   not report is the dashed, unusable switch.
2. **Pan and tilt** (Pan models only): a round D-pad with a Home button in
   the middle, then a row of presets (later). The D-pad repeats while held.
3. **Details**: key-value list: Model, Firmware, IP address (mono, copy
   button), Wi-Fi signal (bars plus dBm), Stream path ("LAN", "LAN,
   relay", "Wyze cloud, direct"), Why (the path's reason, kept while the
   camera is not playing: "The usual path for Cam v3", "Chosen in Settings,
   Cameras", "Switched to Wyze cloud after 2 failed LAN tries."), Resolution, Bitrate. No MAC: the camera model has
   none.
4. **Actions**, at the bottom, apart from the rest (Mesh UI's "disruptive
   actions sit apart"; on a wide window it sits at the foot of the panel):
   Sound siren… (when it has one), Restart camera… (`restart`), Turn off
   camera… (`power`), each a neutral outline button with its yellow
   "Disruptive" label, each asking first in the yellow confirm ("Sound siren
   on Driveway?", "Restart Driveway?", "Turn off Driveway?") with the
   engine's message. After the siren sounds its button reads **Stop siren**
   (no confirm) for the 30 seconds it sounds by itself. Later: Format SD
   card… with "Destructive".

The hero rule does not apply here: the video is the header.

## States

When the camera is off, the video box shows the Camera off watermark with a
filled **Turn on camera** button (the one action that brings the view
back, as Mesh UI's Turn on guest network), and the Controls section is
dimmed and disabled with the reason in its tooltip ("Living room is off.
Turn it on to change its controls."). The actions are disabled with the
same reason. An offline camera keeps its controls: a write fails and rolls
back with a toast saying it is offline. Its video box shows "Offline" or
"No video" if the camera still reports online, with the reason under it and **Retry**, as on the wall
([../overview.md#camera-states](../overview.md#camera-states)): Retry runs
`stream.restart` and shows Connecting at once.

## Paths and routes

People's words for `stream.status`'s path and route
(`features/wall/cameraState.ts`), the same on the Camera view, tiles and
Settings:

| What | Value | Words |
| --- | --- | --- |
| Path | `tutk` | LAN |
| Path | `webrtc` | Wyze cloud |
| Route | `lan` | LAN |
| Route | `direct` | Direct |
| Route | `relay` | Relay |

Stream path in Details is the path, then the route when it adds something
("LAN", "LAN, relay", "Wyze cloud, direct"). The tile badge and the topbar
subtitle use one word: "Cloud" on the Wyze cloud path whatever its route,
else the route ("LAN", "Relay", "Direct"). A path the window does not know
shows as the brand names it.
