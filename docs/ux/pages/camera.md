# Camera

Mockup: [02-camera](../../mockups/02-camera.html). Route `#/camera/:id`.

One camera, large, with every control it has. Full window width: the video
on the left, a 340px panel on the right (under the video below 1100px).

## Topbar

- Crumbs "Cameras / Front door", the last crumb a switcher listing every
  camera (Mesh UI's crumb switcher: status dot, name, model muted on the
  right, a filter field past 10 cameras).
- Subtitle: "Live · LAN · 1080p, 20 fps" or the camera's state.
- Prev and Next buttons (`[` and `]`).

## Video

- The stream at the largest 16:9 size the column allows, the card radius,
  letterboxed on `bg-black` only inside the video box.
- **Control bar** under the video, one 32px row: state dot and "Live", the
  latency in muted mono ("0.4s"); then Mute and a volume slider; **Talk**
  (hold, or hold `Space`; later); Quality dropdown (HD, SD); Snapshot;
  Full screen. Outline and ghost buttons only.
- Pan models: arrow keys and a drag on the video pan and tilt. A faint
  crosshair shows while dragging.
- **Today strip** under the control bar: today's events as small
  thumbnails on a 24 hour track, so a glance shows when things happened.
  Clicking one opens it on Events.

## Panel

Sections in Mesh UI's card style (`bg-card/40`, 1px `border-border/60`,
12px radius), stacked 24px apart:

1. **Controls**: switch rows for Motion detection, Notifications, Status
   light; Night vision as a dropdown (Auto, On, Off); Spotlight or
   Floodlight as a switch when the camera has one. Turning motion detection
   or notifications off asks first (`confirmWhen`).
2. **Pan and tilt** (Pan models only): a round D-pad with a Home button in
   the middle, then a row of presets (later). The D-pad repeats while held.
3. **Details**: key-value list: Model, Firmware, IP address (mono, copy
   button), MAC (mono, copy), Wi-Fi signal (bars plus dBm), Stream path
   ("TUTK, LAN direct", "WebRTC through Wyze"), Resolution, Bitrate.
4. **Actions**, at the bottom, apart from the rest (Mesh UI's "disruptive
   actions sit apart"): Sound siren… (when it has one), Restart camera…,
   Turn off camera…, each with its "Disruptive" label. Later: Format SD
   card… with "Destructive".

The hero rule does not apply here: the video is the header.

## States

When the camera is off, the video box shows the Camera off watermark with a
filled **Turn on camera** button (the one action that brings the view
back, as Mesh UI's Turn on guest network), and the Controls section is
dimmed with the reason in its tooltip.
