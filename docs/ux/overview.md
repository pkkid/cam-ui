# Cam UI: app shell and global patterns

How the window is laid out and the patterns every view shares. The look and
the rules behind it come from Mesh UI and T3 Code; the detail is in
[../design/design-system.md](../design/design-system.md). Each view has its
own doc under [pages/](pages/), and the approved screens are the
[mockups](../mockups/index.html).

## Contents

- [Views](#views)
- [Window layout](#window-layout)
- [Topbar](#topbar)
- [Navigation](#navigation)
- [Command palette](#command-palette)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Confirmations](#confirmations)
- [Camera states](#camera-states)
- [Loading, empty and error](#loading-empty-and-error)
- [Live refresh](#live-refresh)
- [Toasts](#toasts)
- [Demo mode](#demo-mode)

## Views

Cam UI has no sidebar. It is small enough that every view is one step from
the wall, reached from the topbar, the command palette or a keyboard
shortcut.

| View | Route | Doc | Mockup |
| --- | --- | --- | --- |
| Wall (home) | `#/` | [pages/wall.md](pages/wall.md) | [01-wall](../mockups/01-wall.html) |
| Camera | `#/camera/:id` | [pages/camera.md](pages/camera.md) | [02-camera](../mockups/02-camera.html) |
| Events | `#/events` | [pages/events.md](pages/events.md) | [03-events](../mockups/03-events.html) |
| Settings | `#/settings` | [pages/settings.md](pages/settings.md) | [04-settings](../mockups/04-settings.html) |
| Sign in | in Settings, Camera accounts (`#/settings/account`); never outside the shell | [pages/sign-in.md](pages/sign-in.md) | [05-sign-in](../mockups/05-sign-in.html) |
| Command palette | over any view | [pages/command-palette.md](pages/command-palette.md) | [06-command-palette](../mockups/06-command-palette.html) |
| Confirm dialogs | over any view | [#confirmations](#confirmations) | [07-confirms](../mockups/07-confirms.html) |

## Window layout

```text
+--------------------------------------------------------------------------+
| topbar: icon · wordmark · crumbs · view tools ·  search · events ·        |
|         refresh · theme · settings · window controls     (drag region)   |
+--------------------------------------------------------------------------+
| content: the view (Wall and Camera fill the window; Events and Settings |
|          use the 1000px column and scroll)                               |
+--------------------------------------------------------------------------+
```

- The window always opens to the shell, signed in or not. With no camera
  account the wall shows its no-account state
  ([pages/wall.md#empty-states](pages/wall.md#empty-states)), and sign-in
  lives in Settings, Camera accounts, so more brands can sit beside Wyze.
- One pane on `bg-background`. The topbar is the window titlebar
  (`drag-region`); every control in it is `no-drag`.
- Custom titlebar on Windows and Linux: minimise, maximise and close at the
  far right. On macOS the native traffic lights sit at the top left, and the
  topbar pads its left edge by `--titlebar-inset-left`.
- **Two content widths.** The Wall and Camera views are video and use the
  whole window (12px gutter). Events and Settings are reading views and use
  the shared 1000px content column, as every Mesh UI page does. This is the
  one deliberate change from Mesh UI's single page width; see
  [design-system.md#page-width](../design/design-system.md#page-width).
- Minimum window size 800 x 520. Below 1100 wide, the Camera view's side
  panel moves under the video.

## Topbar

Left to right:

| Element | What it shows | Notes |
| --- | --- | --- |
| App icon and wordmark | `AppIcon` then "Cam" bold, "UI" muted, as Mesh UI's sidebar brand | Click goes to the wall. On macOS it sits after the traffic lights |
| Back, Forward | `ArrowLeft` / `ArrowRight` ghost `icon-sm` buttons, disabled at 64% when there is nowhere to go | As Mesh UI's sidebar header. `Alt+←` / `Alt+→` (`⌘[` / `⌘]` on macOS) |
| Crumbs | "Cameras", "Cameras / Front door", "Cameras / Events", "Settings" | As T3 Code's breadcrumb: earlier crumbs muted and links, the last one `text-foreground`. On Camera the last crumb is a switcher listing every camera (Mesh UI's crumb switcher) |
| Subtitle | Live data, never a fixed label: "6 cameras · 4 live, 1 offline, 1 off", "Live · LAN · 1080p" | `text-xs text-muted-foreground`, from the view's main query |
| View tools | Wall: Group and Layout dropdowns (`tool` size). Camera: Prev / Next | Navigation and view choices only. Camera actions live in the view |
| Waiting | "Waiting for Wyze…" with a warning dot, only while a change has not answered for 3s | Wyze's ~30 requests a minute can hold a write up to a minute after sign-in; this says why nothing happened yet (`trackWrite` in `components/ui/status.tsx`) |
| Search | "Search or run a command" with the palette shortcut hint (`F1`) | Opens the [command palette](#command-palette). Below 1100 wide it is the search icon alone, so the crumbs keep their room |
| Events | `Bell` ghost icon button showing the count of unseen events (up to "99+") while there are any, tooltip "Events (Ctrl+E)" and the count | Opens the Events view. Not a popover: events need room for clips |
| Refresh | `RefreshCw` ghost icon button, tooltip "Refresh (F5) · Updated 12s ago" and how often the view updates on its own | Refetches the view's queries past the engine cache. Also the app's only "updating" cue: the icon spins while a background refetch takes over 150ms. Does not restart live video |
| Theme | Sun or moon icon | Flips light and dark of the picked themes (view state) |
| Settings | `Settings` ghost icon button, tooltip "Settings (Ctrl+,)" | Opens Settings |
| Window controls | Minimise, maximise, close | Windows and Linux only |

## Navigation

- The wall is home. `Esc` on Camera, Events or Settings (with nothing open
  over it) goes back to where you came from, as Back does.
- Double-click a wall tile, or press `Enter` on a focused tile, to open
  Camera. The tile's Open button does the same.
- `[` and `]` step through cameras on Camera, in wall order.
- `Ctrl+1` ... `Ctrl+9` open the first nine cameras on Camera; `Ctrl+0`
  returns to the wall.
- Routes are hash routes, kept in history, so Back and Forward work as in
  Mesh UI. Scroll position is restored on Back for Events and Settings.

## Command palette

Same as Mesh UI's ([pages/command-palette.md](pages/command-palette.md)):
`F1`, the topbar search, or `>` outside an input. It lists commands (label,
id in mono, effect tag), cameras (open one), and Places (every Settings
section and row, built from the source as Mesh UI does). Running a command
from it follows the same confirm rules as every other surface.

## Keyboard shortcuts

`Ctrl` is `⌘` on macOS. The first six are rebindable in Settings, Keyboard
shortcuts, as in Mesh UI.

| Keys | Action | Where |
| --- | --- | --- |
| `F1` | Open or close the command palette | Rebindable. Global |
| `Ctrl+,` | Open Settings | Rebindable. Global |
| `Alt+←` / `Alt+→` | Back / Forward | Rebindable. Global (`⌘[` / `⌘]` on macOS) |
| `F5` | Refresh the view's data (never reloads the window) | Rebindable. Global |
| `F11` | Full screen wall: the topbar hides after 3s without pointer movement | Rebindable. Wall and Camera |
| `Ctrl+E` | Open Events | Global |
| `Ctrl+0` ... `Ctrl+9` | Wall, then camera 1 to 9 | Global |
| `M` | Mute or unmute the focused tile, or the camera | Wall, Camera |
| `S` | Snapshot of the focused tile, or the camera | Wall, Camera |
| `[` / `]` | Previous / next camera | Camera |
| Arrow keys | Pan and tilt (held: keeps moving) | Camera, Pan models, when the video has focus |
| `Space` (held) | Talk, on cameras with two-way audio | Camera |
| `Esc` | Close what is open, else go back | Global |

## Confirmations

Exactly as Mesh UI: driven by each command's `effect`, enforced by the
engine, made humane by the UI. Mockup: [07-confirms](../mockups/07-confirms.html).

| Effect | UI before running | Passes `confirm: true` |
| --- | --- | --- |
| `query` | Nothing | No |
| `write` | Nothing (except `confirmWhen` writes, below) | No |
| `disruptive` | Confirm dialog, yellow title and filled yellow button | Yes, after the user confirms |
| `destructive` | Confirm dialog, red title and filled red button, type-to-confirm on a named thing | Yes, after the user confirms |

- The dialog's message is the engine's `needs_confirm` text, so the same
  words reach the CLI and agents: "Sounds the siren on Driveway for 30
  seconds. Anyone nearby will hear it."
- Titles are questions naming the target ("Sound siren on Driveway?"), the
  button repeats the action ("Sound siren"), never "Are you sure?".
- **Writes that only sometimes reduce what the cameras watch** stay `write`
  and declare `confirmWhen`: turning motion detection or notifications off
  asks; turning them on does not.
- Buttons whose click asks first end with an ellipsis: "Restart camera…",
  "Turn off camera…", "Sound siren…".
- Rows for disruptive and destructive actions show a "Disruptive" or
  "Destructive" text label next to the button.

## Camera states

Every place a camera appears (a wall tile, the Camera view, a palette row)
uses the same state words and colours (status dot plus text, never colour
alone):

| State | Dot | Wall tile shows |
| --- | --- | --- |
| Live | success | Video |
| Connecting | none, muted text | A chip fades in after 150ms. 1/3 connects the camera, 2/3 opens the stream and 3/3 waits for a decoded frame |
| Reconnecting | warning | The warning dot alone marks a short stall. When the last frame reaches 30 seconds old, the picture dims and “Reconnecting…” appears in the centre |
| Motion | warning, for 30s after a motion event | Video, with "Motion" beside the name |
| Camera off | muted | Watermark `VideoOff` and "Camera off", with **Turn on** (a `write`) |
| Offline | destructive | Watermark `CloudOff`, "No video" if the camera reports online and powered on or "Offline" otherwise, retry status or last seen time, the reason in `text-2xs` (below), **Retry** |
| Needs the cloud | warning | For WebRTC-path cameras while Wyze's signaling is unreachable: "Waiting for Wyze" |
| Not supported | muted | Watermark and the model name: "Battery Cam Pro is not supported yet" |
| Missing connection details | muted | A supported camera its brand gave no complete stream source for (state `unsupported`, preferred path set): watermark "Missing connection details", "Re-import cameras in Settings to fetch them" |

The wall and Camera view detect a stalled picture after 3 seconds. If
complete frames keep arriving without new packet loss, a stuck player can
retry after 5 seconds. The general retry timeout is 12 seconds. A retry
never resets the display clock. Only a newly presented frame does. When
there is no picture, show the connection stages from the start. Offline,
No video and Camera off take precedence over any retained picture.

**Offline reasons** are fixed words per `lastError` (`offlineReason` in
`features/wall/cameraState.ts`), never the engine's message, an address, a
MAC, a key or brand text:

| `lastError` | Reason |
| --- | --- |
| `timeout` | The camera did not answer on your network. |
| `timeout` with `media_probe` | Camera answered, but the media stream did not start. |
| `timeout` with `video_stopped` | The camera stopped sending video. |
| `auth` | The camera did not accept its connection keys. |
| `stream_error`, cause `stale_ip` | LAN connection timed out. The camera address is unchanged. |
| `stream_error`, cause `gave_up` | The stream server stopped after repeated crashes. |
| `camera_offline` (demo) | The camera stopped answering. |
| `stream_error` or anything else | The stream could not start. |

A camera whose brand gave no complete connection details shows the Missing
connection details watermark instead (the last row above).

The window retries connection failures while it polls. It switches to cloud after two LAN failures when eligible. If a fresh cloud
connection also fails, it returns to LAN once. It pauses after five failures
on the same route. Local playback pauses after three failed attempts.
**Retry** runs `stream.restart`: the engine looks the camera up again
(address and keys) and redials on the preferred or pinned route. The tile shows Connecting at once
and keeps it until the stream server answers; a failed Retry is a toast.

Watermarks use a `text-muted-foreground` glyph and `text-foreground` words, centred in the tile, no border or fill beyond
the tile's own surface.

## Loading, empty and error

- First load keeps the layout: wall tiles appear at their final size with
  placeholders, faded in after 150ms. A background refresh never dims what
  is on screen.
- Empty states are one centred muted sentence: "No cameras on this account
  yet. Add one in the Wyze app, then press Refresh." "No events in the last
  14 days." The one exception is the wall with no camera account, which
  adds **Open Settings** and "Just looking? Try demo mode"
  ([pages/wall.md#empty-states](pages/wall.md#empty-states)).
- A failed query shows `SectionError` in its own section (what failed,
  Wyze's message, Retry); the rest of the view keeps working.
- A tile that fails to stream never blocks the others.

## Live refresh

- Video is live by nature and is not "refreshed": Refresh re-reads data
  (camera list, status, events), never restarts streams. Restarting a stream
  is **Reconnect** in the tile or camera menu (`stream.restart`).
- Poll intervals live in one table in `src/core/poll.ts`, as in Mesh UI:
  camera list and status 60s, events 30s while Events or a Camera view is
  open, stream status 2s (local, from the stream server, no Wyze calls).
- Hidden windows pause polling and stop streams after 30s (configurable in
  Settings, Wall: "Keep streams running in the background").

## Toasts

As Mesh UI: bottom right, at most 3, success closes after 4s, progress and
errors stay. A snapshot toast says where the file went with **Show in
folder**.

## Demo mode

`--demo` (or `CAM_UI_DEMO=1`) runs the whole app on invented cameras: the
demo backend for data and looping demo clips for video (see
[../architecture/backends.md](../architecture/backends.md)). Writes apply to
the fixtures, so turning a camera off or moving a Pan camera visibly works.
A "Demo" badge sits beside the wordmark.
