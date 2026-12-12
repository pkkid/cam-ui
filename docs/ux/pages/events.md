# Events

Mockup: [03-events](../../mockups/03-events.html). Route `#/events`.

Motion, sound and person events across every camera, newest first, with the
clip for the selected one. Uses the 1000px content column.

## Header

A flat hero as in Mesh UI: title "Events", status line from the data ("38
events today · most on Driveway"), and a small bar chart of events per hour
for the last 24 hours (no gridlines, Mesh UI's header chart style), one
series colour per event type.

## Filter bar

Mesh UI's filter bar, unchanged: search (camera name or event type), then
dropdowns for Camera (multi), Type (Motion, Sound, Person, Vehicle, Pet,
Package; types Wyze did not report are hidden), and Range (Today, Last 3
days, Last 14 days). Set filters show as removable chips.

## List and player

- Two columns: the list (rows of a 112 x 63 thumbnail, camera name, type
  with its series colour dot, the clock time under its day header with the
  exact time in the tooltip) and, on the right, the selected event: the clip player (plays on
  select, muted), camera, type, time, length, then **Save clip** and **Open
  camera**. Later: **Delete…** with the "Destructive" label.
- The first page holds up to 60 events. **Load older events** appends
  earlier pages within the range. Counts and filters use loaded events.
  A failed list has a Retry button. Missing previews have a placeholder.
  A clip that cannot play falls back to its image with a retry action.
- Rows group under day headers ("Today", "Yesterday", "Tue Dec 1").
- `Up` and `Down` move the selection; the player follows.
- `#/events?camera=<id>` opens with the Camera filter on that camera, and
  `?event=<id>` selects that event (widening Range until it shows). The
  today strip links here.
- Unseen events (newer than the last visit) have a small dot before the
  time. Opening Events marks them seen (view state, per computer).

## Scope

Only what Wyze stores for the account. Free accounts get short clips for a
limited window; Cam Plus accounts get more. The app shows whatever the API
returns and never upsells. See [../../open-questions.md](../../open-questions.md).

Footnote under the list: "Clips come from Wyze. How many and how long
depends on your Wyze plan."
