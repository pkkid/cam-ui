# Design system

How Cam UI looks. It is Mesh UI's design system applied to a camera app:
the look follows T3 Code (`~/Sources/t3code`), with quiet surfaces, a custom
titlebar, dense type and role-based theme palettes. Mesh UI's
`docs/design/design-system.md` is the long form of every rule here; when
this page is silent, that one applies, and the two are kept in step. What is
new for cameras is marked **Cam UI**.

The approved screens are the [mockups](../mockups/index.html); their shared
styles are `docs/mockups/assets/mockup.css`.

## Principles

- **Restrained.** Colour carries meaning only: chart series and status.
  Text, surfaces and controls are neutral. No gradients, glows or decorative
  colour.
- **The cameras are the colour (Cam UI).** Video is the one loud thing on
  screen. Chrome around it stays quieter than in Mesh UI: no section cards
  on the wall, translucent labels over video, tools that appear on hover.
- **Dense and calm.** 14px base type, small metadata, tight rows.
- **Two widths (Cam UI).** Video views (Wall, Camera) use the whole window;
  reading views (Events, Settings) use the 1000px content column. See
  [Page width](#page-width).
- **Flat hero.** Reading views open with a flat header closed by a rule, as
  Mesh UI's Overview. Video views have no hero; the video is the header.
- **Buttons act, links go.** Controls that change something are buttons,
  dropdowns, switches and inputs. Anything that only navigates is a dim
  text link.
- **Subtext under titles,** never beside them.
- **Pills have no borders**, highlights are fill only, hover changes the
  background never the border.
- **Scroll fades**, not hard edges, where content scrolls under something
  fixed.
- **Dropdowns, not pill toggles,** for view choices (layout, group, range).
- **Subtitles carry live data:** "6 cameras · 4 live, 1 offline, 1 off", not
  "Your cameras".
- **One look per kind of thing:** a camera state is always the same dot and
  word, a bitrate always the same formatter.
- **Every action is a command.** Controls map to command ids; risky ones
  confirm first.

## Themes

Identical to Mesh UI, ported with its code: `ThemeDefinition` palettes in
`lib/themePalettes.ts` (Classic default, Rose, Grove, Ocean, Ember, Iris),
[shared bundled themes](../themes.md) including Gruvbox Hard, Medium and Soft,
VS Code themes turned into palettes by `lib/vscodeTheme.ts` (a port of T3
Code's `vscodeThemeImport.ts`), the list in `lib/themeLibrary.ts`, applied
by `lib/themes.ts` as `--theme-*` CSS variables. Light and dark are picked
separately; Add theme searches Open VSX and imports files; the theme editor
floats bottom right. Settings live in localStorage (`cam-ui:theme:v1`,
`cam-ui:themes:v1`).

Surfaces paint as in T3 Code: `chrome` on the body with surface grain, the
main pane flat `bg-background`. Without a sidebar, the grain shows only
around the window edge and under the topbar on macOS vibrancy.

## Tokens

Semantic Tailwind tokens only, never literal colours: `bg-background`,
`bg-card`, `bg-popover`, `bg-muted`, `text-foreground`,
`text-muted-foreground`, `border-border`, `border-input`, `bg-primary`,
and the status tokens `success`, `warning`, `destructive`, `info`, which
mean status only. The mockup variables map to them as in Mesh UI's token
table.

**Over video (Cam UI).** Labels and tools that sit on a video use one
surface, `videoChip`: `bg-background/72`, `backdrop-blur-md`, 1px
`border-border/40`, 8px radius, `text-xs text-foreground`. Never a gradient
scrim, never pure black or white, so it follows the theme.

## Series colours

Defined once in `lib/chartColors.ts` from the theme's series palette.

| Series | Colour |
| --- | --- |
| Motion events | orange |
| Sound events | purple |
| Person events | blue |
| Vehicle events | aqua |
| Pet events | green |
| Package events | yellow |
| Other | neutral (foreground mixed with the background) |
| Each camera, where a chart needs one | assigned in wall order from blue, purple, aqua, orange, yellow, green, stable per id |

## Camera state (Cam UI)

| State | Dot | Word |
| --- | --- | --- |
| Live | `success` | Live |
| Motion (30s after an event) | `warning` | Motion |
| Connecting | none | Connecting… (muted) |
| Reconnecting | `warning` | Reconnecting… |
| Needs the cloud | `warning` | Waiting for Wyze |
| Camera off | muted | Camera off |
| Offline | `destructive` | Offline |
| Not supported | muted | Not supported |

A `size-1.5` dot and a plain `text-xs` word, as Mesh UI's status. Never
colour alone, never a filled pill.

## Typography

As Mesh UI: Inter Variable for text, the system mono stack for IPs, MACs,
command ids and stream figures. 14px base; `text-2xs` (11px) and `text-3xs`
(10px) custom sizes. Page title `text-[28px] font-semibold`, section
heading `text-base font-semibold`, settings row title `text-sm
font-medium`, descriptions `text-xs text-muted-foreground`. Numbers always
`tabular-nums`. Sentence case everywhere. Group and tile labels are the only
uppercase text.

## Shape and spacing

| Thing | Value |
| --- | --- |
| Controls (buttons, inputs, selects) | 8px radius |
| Section cards, popovers, toasts, **video tiles (Cam UI)** | 12px radius |
| Dialogs and sheets | 18px radius |
| Titlebar | 44px |
| Wall gutter / gap between tiles (Cam UI) | 12px / 8px |
| Camera view side panel (Cam UI) | 340px, 24px between sections |
| Content column (reading views) | max 1056px (1000px of content), padding 22px 28px 100px |
| Gap between sections (reading views) | 56px |
| Control heights | 20 badges and switches, 24 `xs`, 28 `sm`/`tool`/`hero`, 30 topbar icons, 32 default, 36 `lg` |

### Page width

Reading views (Events, Settings) render inside the shared content column,
at most 1000px of content, set once in the router; they never set their own
width. Video views (Wall, Camera) opt out with the router's `fullWidth`
route flag: they use the whole window inside a 12px gutter. No other view
may opt out.

## Borders and surfaces

Every border is 1px: `border-border` for dialogs, popovers and rules,
`border-border/60` for section cards and video tiles, `border-border/50`
for row dividers, `border-input` for controls. Section cards are
`bg-card/40` with `shadow-xs/5`. No double borders, no card in a card.

## Layout

### Shell (Cam UI)

No sidebar. A 44px topbar is the titlebar: app icon and wordmark, Back and
Forward, crumbs and subtitle, view tools, then search, Events, Refresh,
theme, Settings and window controls. It paints no background of its own and
has no bottom border; content scrolling under it fades (`topbar-scroll-fade`).
On the wall in full screen it slides away after 3s idle (opacity and
transform, reduced motion: opacity only). Details: [../ux/overview.md](../ux/overview.md).

### Video tiles (Cam UI)

- 16:9, 12px radius, `border-border/60`, `bg-muted` while there is no
  picture. Video fills the tile (`object-cover`).
- Name chip bottom left, hover tools top right, stream badge top left, all
  on `videoChip`. Tools fade in on hover and keyboard focus (opacity, 150ms).
- A focused tile shows the focus ring outside its border. A selected tile
  (keyboard navigation on the wall) uses the same ring; tiles never change
  border colour on hover.
- States without video use Mesh UI's off watermark centred in the tile.

### Sections and rows

As Mesh UI: a `<section>` with a heading row (title, muted line under it,
tools on the right at 28px) over a subtle card; settings rows `px-4 py-3`
with title over description and the control 32px to the right.

## Components

Primitives in `src/renderer/src/components/ui/`, ported from Mesh UI (which
ported them from T3 Code): Button (variants `default`, `outline`, `ghost`,
`ghost-muted`, `secondary`, `destructive`, `warning`, `link`; sizes as
above), Checkbox, Switch, Input, Select, Badge, Kbd, Tooltip (one surface,
every `title` drawn with it), Popover, Menu, Dialog, Sheet, Confirm,
Toast, KV list, Meter, Icon tile, Filter bar, Page kit, Write kit
(`useWrite`, `GatedButton`).

New for Cam UI:

| Component | Look |
| --- | --- |
| `VideoTile` | The tile above: `<video>` plus chips, states and hover tools |
| `VideoPlayer` | Camera view's player with the control bar under it |
| `PtzPad` | A 132px round pad on `bg-muted`, four chevron buttons (ghost, 32px) and a centre Home button; holds repeat every 250ms |
| `EventStrip` | A 24 hour track, 40px tall, event thumbnails at their time, `text-3xs` hour labels at 12 AM, 6 AM, 12 PM, 6 PM |
| `CameraStateDot` | The state dot and word, the only way to show a camera state. Built as `CameraStatus` in `components/ui/status.tsx`, with the state table as `CAMERA_STATUS` |
| `VideoChip`, `VideoChipButton` | `components/ui/video-chip.tsx`: the label and the 28px icon tool on the `videoChip` surface; `videoChip` is the exported class string |
| `AppIcon` | The Cam UI mark (a lens in a rounded tile) drawn inline in theme colours, never a lucide glyph |

**Buttons.** Primary fill only for a form's submit, a plain write's
confirm, sign-in, and the one action that brings a view back (Turn on
camera on a Camera that is off). Everything in the topbar, tools and
panels is `outline` or `ghost`. Icons in buttons are muted, labels bright.
An ellipsis (`…`) ends the label of a button that asks first.

**Gallery.** In development, `#/dev/ui` shows every primitive and the theme
controls with invented data (`features/gallery/UiGallery.tsx`), as Mesh
UI's `#/dev/charts`. It is not in production builds.

## Modals and popups

Mesh UI's standard, unchanged: confirm 448px, sheet 540px, wide sheet
640px; `bg-popover`, 18px radius, opening at `--dialog-top`; Esc and Cancel
close, the backdrop does not; confirms have a footer band; nested confirms
inside the palette and sheets.

## Confirmation

- Disruptive: yellow title, filled yellow button (`warning`). Destructive:
  red title, filled red button, type-to-confirm on a named thing.
- Title names the target as a question, the message is core's
  `needs_confirm` text, the button repeats the action.
- **Red text is for actions that do not undo themselves** (Format SD
  card, Delete events). Turn off camera and Restart camera are neutral
  outline buttons with a "Disruptive" label; their confirm carries the
  warning in yellow. Sound siren is neutral too.

## Charts

Hand-written SVG, no chart library, Mesh UI's rules: fixed viewBox,
non-scaling strokes, monotone curves, line plus soft area, horizontal
gridlines only, quiet labels, the shared tooltip, opacity-only loading. Cam
UI has few charts: events per hour on Events (a header bar chart without
gridlines), and the stream bitrate sparkline in Camera details.

## Numbers and copy

- Shared formatters in `src/core/format.ts`: kbps and Mbps, fps,
  resolution ("1080p", "2K"), bytes, durations ("12s", "3m 20s"), relative
  time ("5m ago").
- Times are in the computer's time zone (cameras have no network time zone
  in the app). Exact times in tooltips include seconds.
- Show `-` for a missing value.
- Copy: "camera", never "device" for a camera; "Camera off", not "Privacy
  mode"; "Wyze" capitalised as the company writes it.
- No emdashes in UI copy or docs.
- Example data is invented: Front door, Driveway, Backyard, Nursery,
  Garage, Living room, `alex@example.com`, `192.168.4.x`.

## App icon

One mark everywhere, drawn in the Gruvbox Plus app-icon style as Mesh UI's:
a camera lens (outer ring, inner iris, small highlight) in a rounded
square. `build/icon.svg` is the source; `pnpm icons` renders the launcher
and tray sizes. Inside the app `AppIcon` draws it flat in theme colours.
Wordmark: "Cam" bold, "UI" muted.

## Accessibility

- Visible focus ring on every control and tile; the whole app works from
  the keyboard (tiles are focusable and openable with Enter).
- Text contrast at least 4.5:1, chips over video included (the blurred
  `videoChip` surface guarantees it).
- Status is never colour alone.
- `prefers-reduced-motion`: opacity only, and the full screen topbar fades
  instead of sliding.
- Every video has an accessible name ("Front door, live").
