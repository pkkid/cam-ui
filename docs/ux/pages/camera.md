# Camera

See [Camera](../../mockups/02-camera.html) and [Camera settings](../../mockups/08-camera-settings.html). Route `#/camera/:id`.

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
  forbid literal black). Camera and the [wall](wall.md) hand off the
  same healthy player in both directions. Listening and Talk stop on exit.
  On-demand cameras start their player while Connecting. As on the wall,
  keep a held picture clear until the last frame reaches 30 seconds old.
  Then the picture dims under “Reconnecting…”. In full screen a warning
  dot at bottom left marks short stalls while the control bar is hidden.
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

See the [support matrix](../../wyze-api/settings-support.md) for each
model and demo profile. A setting can be editable, view-only or temporarily
unavailable. Unsupported controls and their search terms are absent.
The Wyze app rows are instructions. No new sign-in is needed here.

**Camera settings** opens beside the video. Below 1100px the panel stacks
under Today and the whole view scrolls. Quick controls stay in the panel
so the player and Today retain their space even in short windows.

- **Find a setting** searches this camera's categories, available controls,
  actions and details. All words must match, in any order. Unavailable
  capabilities add no links or search terms. A search with no results
  shows “No matching settings on this camera.” Clear or Esc resets it.
- Enter in search opens the first match. Down moves to the list. Up and
  Down move between links, Home and End jump to the first and last, and
  Up on the first returns to search. Tab and Enter work throughout.
  Arrows on settings controls and in search never move the camera.
- Opening a category focuses its Back button. Back, the topbar Back
  button and Esc outside fields or popups restore the filter, focus and
  scroll position. The route, live player, volume, Talk and Today strip
  stay in place. Switching cameras starts a fresh overview.
- Editors with unsaved changes ask before leaving, including switching
  cameras or following a Today link. Cancel keeps the draft. Discard
  changes leaves without saving. Instant switches keep their own
  confirmation flow.
- The overview can include Detection, Detection zone, Event recording,
  Notifications, microSD card, Lighting, Pan & tilt, Image & audio,
  Doorbell, Advanced and Device & access. Each appears only with content.
- **Lighting** keeps the immediate Spotlight or Floodlight switch apart
  from the settings draft. Saving Low or High brightness, Auto or Manual
  mode, a trigger or ambient light leaves that switch alone. Auto offers
  All motion and, when available, Smart events and Custom. Select at least
  one custom event. Ambient light keeps a dim light on after dark where
  offered. Reducing automatic coverage asks first. If another editor
  saved a change, compare the saved values with the draft and Cancel to
  load them. Retry only reads. These controls currently appear in demo
  only. The [lamp evidence](../../wyze-api/settings-session.md) is incomplete.
- **Detection** shares the Motion detection switch and its confirmation
  with Quick controls. When available, Detection zone opens its own editor.
  In demo, each sensitivity slider shows its own scale and sends one change
  on release or keyboard adjustment. Lowering sensitivity asks first because
  the camera may miss events. Motion tagging outlines movement. Enabling
  Motion warning asks before the camera can make a sound. While enabled,
  Warning sound offers only this camera's choices. Selection is silent.
  Failed changes show the requested value and a read-only Refresh.
- **Device & access** shares Details and Actions with the overview. The
  camera name is local to this computer. Save changes only the name
  (`app.cameras.set`), preserving group, order, visibility, path and quality.
  Clear the field and save to restore the account name. Cancel discards
  the draft. Offline, the network details are the last report. The stream
  path can still explain a choice, but route, resolution and bitrate
  require a live stream.
- **Advanced** shows this camera's playback preferences on this computer.
  Stream path offers Auto and the same paths as Settings, Cameras
  (`stream.path.set`). Video quality shares HD and SD with the control
  bar (`stream.quality.set`). HD is the default. Choosing HD saves it. Unsaved LAN playback can
  [temporarily use SD](wall.md#performance) after repeated source damage.
  These choices describe preferences. Details shows what is playing.
  Where playback choices appear, Hardware decoding explains automatic
  selection. Cam UI cannot verify which decoder is active, so the row
  has no status or switch.
- **Wyze app** sections contain instructions only. Device & access covers
  firmware, sharing, Device Access History on Cam v4 and a warning about
  Reset Services if offered. Advanced points to RTSP on applicable models.
  On Cam v3 and v4, search for “clock” or “Sync time” to find the
  mobile instructions in Advanced. Sync uses the phone or tablet's time
  where available. Cam UI never sets the camera clock. See the
  [clock and decoder evidence](../../wyze-api/clock-and-decoder.md).
  The app checks firmware and service availability. Cam UI never requests
  sharing records, access history or RTSP credentials for these pages.
- **microSD card** (demo only) shows card status, capacity, used and free
  space. A full card is read-only. Missing and unreadable cards show
  guidance. Refresh checks for a replacement. Record to microSD card
  and Recording mode change local recording independently of cloud events
  and alerts. Stopping or switching to Events only asks first. The controls
  keep their confirmed values while saving. A conflict or failed verification
  keeps the requested change visible with an option to discard and reload.
  Record sound links to Image only when the shared setting is available.
- **Maintenance** appears below microSD settings for a ready demo card
  with separate format permission. Choose **Format…** and type the exact
  camera name shown, including capitalization. Cancel or Esc leaves the
  card alone. The window shows progress, checks status again and reports
  completion only after verification. On interruption use **Refresh** to
  check the card. There is no automatic retry.

**Notifications** shares its push switch, pending change and confirmed
value with Quick controls. Turning it off keeps recording and alert choices.
The confirmation names the camera and warns that you may miss push alerts.
It makes no claim about other accounts. Where event rules are available, **Notify for** lists
active event types from the saved Notify column. **Manage** opens those
rules. Pausing motion detection leaves sound alerts eligible. A missing
read shows Unavailable with Retry, distinct from no active types.

On supported demo cameras, Alarm sounds lets the camera
listen for a smoke or carbon monoxide alarm independently. Stopping either
requires confirmation. Neither switch triggers the siren, starts recording
on general sounds or changes whether recordings include audio.

**Doorbell** shows phone call and quick response instructions where
available. In demo, Front door offers its installed indoor chime or Off.
Opening the page and editing either setting are silent. The Ring notifications
switch controls push alerts for button presses. Notifications pauses delivery
without clearing that choice. Event alerts and phone calls keep their own
settings. Turning off the chime or ring alerts asks first. A failed save
shows the requested change. Reload reads the current values without
sending it again. Detection zone links to the existing editor when offered.

**Detection zone** (demo) overlays the existing live picture. Letterbox
bars stay outside the grid. Choose Add or Erase and drag, or Tab into the
grid, move with the arrow keys and toggle with Space. Selected squares
have a dot. Undo reverses a stroke, Select all or Clear. The active count
updates while editing. Editing and Save require live video.

Cancel restores the last confirmed selection. Turning the zone off
watches the whole picture and keeps the saved squares for next time.
Save checks for at least one active square and asks before excluding any
previously watched square. A failed save keeps the draft. Reload reads
the camera again and keeps the draft if the saved state is unchanged.
Moving or rotating the camera invalidates edits based on the old view.

**Image & audio** (demo) shares Night vision with Quick controls. Switch
at is available on Auto. Dusk starts earlier than Dark. Infrared lights
use the camera's available choices on Auto or On. Other modes keep the
saved choices visible but disabled. Picture groups Rotate 180°, Show
timestamp and Show logo. A disconnected logo control explains that it
needs a live session. Rotation changes the orientation used to validate
detection zones. Camera status light is independent of infrared lights.

**Record sound** is the single recording audio setting shared with Storage.
Turning it off asks first. Listening, Talk, microphone permission and sound
detection are independent. Demo settings change the saved configuration
for this session. They do not alter the bundled video or create recordings.

The unfiltered overview also keeps these sections available directly,
stacked 24px apart in the usual section cards.

1. **Quick controls** include Motion detection, Notifications and Night
   vision (Auto, On, Off) where supported. Opening a category shows its
   controls with the same pending state. Turning off motion detection or
   notifications asks first. Cancel keeps the confirmed value and returns
   focus to the switch. While saving, the switch keeps its confirmed value
   and shows the request separately. A mismatch shows the reported value.
   A partial save keeps the draft and offers a read-only Refresh. An
   unreadable value shows Unavailable with Retry. Refresh and Retry only
   read settings. They leave playback alone.
2. **Pan and tilt** (Pan models only): a round D-pad with a Home button in
   the middle, then a row of presets (later). The D-pad repeats while held.
3. **Details**: key-value list: Model, Firmware, IP address (mono, copy
   button), Wi-Fi signal (bars plus dBm), Stream path ("LAN", "LAN,
   relay", "Wyze cloud, direct"), Why (the path's reason, kept while the
   camera is not playing: "The usual path for Cam v3", "Chosen in Settings,
   Cameras", "Switched to Wyze cloud after 2 failed LAN tries."), Resolution, Bitrate. No MAC: the camera model has
   none. **Camera feed** shows incoming frame rate, bitrate, estimated
   missing and out-of-order packets, incomplete frames, keyframe count
   and the last keyframe interval for this connection. **Recent
   connections** appears after a source failure and lists the latest six
   failures and recoveries, newest first. **Playback** reports this visit's time to first picture,
   displayed frames per second, time since the player last received and
   displayed frames, packets lost, frames dropped and player reconnects.
   The player samples incoming frames about once a second. Loss and drops
   cover the current local connection from the worker to Electron. They
   cannot measure loss on the camera's Wi-Fi. A new visit resets the
   counters. All measurements stay in memory.
4. **Actions**, at the bottom, apart from the rest (Mesh UI's "disruptive
   actions sit apart"; on a wide window it sits at the foot of the panel):
   Sound siren… (when it has one), Restart camera… (`restart`), Turn off
   camera… (`power`), each a neutral outline button with its yellow
   "Disruptive" label, each asking first in the yellow confirm ("Sound siren
   on Driveway?", "Restart Driveway?", "Turn off Driveway?") with the
   engine's message. A toast shows the request being sent, then the
   engine's acknowledgement or error. After a siren request, **Stop siren**
   is available without confirmation for up to 30 seconds. The button
   does not indicate whether the siren is sounding.

The hero rule does not apply here: the video is the header.

### Pan and tilt

Use the direction pad and Home on the overview or open **Pan & tilt**.
On demo Nursery, **Track motion** follows movement. Adjust **Rotation
speed** and Save, or Cancel to keep the current speed. **Home position**
chooses Center or a saved waypoint without moving. **Reset position**
asks before requesting the default angle and keeps your Home choice.
The waypoint list shows the scan order. Edit angles and order in the
Wyze app. Demo simulates settings and position without changing the clip.

**Pan Scan** asks before starting or stopping. The camera can miss
motion between visits or at positions it stops visiting. Scanning
turns off the detection zone and keeps its squares. Open Detection zone
while scanning to return to Pan & tilt. After stopping, choose **Review
zone**, check the picture, then turn the zone on and save if wanted.
The zone stays off until you do. Reload after a view change or a failed
verification. Reload never repeats a write.

### Event recording

In demo, search for Event recording or an available event type. Motion
recording depends on Motion detection. The Sound switch and the Sound
cell in Record edit the same trigger. All events records every motion
type and keeps the Smart selections for later. Schedule points to
Automations in the Wyze app.

Record and Notify are independent. Turning off Notifications pauses all
alerts and keeps the Notify selections. With Motion detection off, only
sound alerts can remain active. Open Notifications or Detection to
change those masters. Saving rules never changes either one.

Save asks before reducing recording or alerts. Cancel restores the
camera values. A failed save keeps the draft. Retry reads the camera
without resending the edit. If another editor changed the settings,
compare the reported values and cancel the draft before editing again.

On real Wyze cameras, use the existing coupled Motion detection control.
Independent recording, timing and category writes remain
[unverified](../../wyze-api/settings-cloud.md#record-and-notify).

## States

When the camera is off, the video box shows the Camera off watermark with a
filled **Turn on camera** button (the one action that brings the view
back, as Mesh UI's Turn on guest network), and the Quick controls section is
dimmed and disabled with the reason in its tooltip ("Living room is off.
Turn it on to change its controls."). The actions are disabled with the
same reason. Offline, a setting may show its last report or Unavailable.
A failed edit does not establish a new confirmed value. Its video box shows "Offline" or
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
