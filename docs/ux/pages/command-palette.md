# Command palette

Mockup: [06-command-palette](../../mockups/06-command-palette.html).

Ported from Mesh UI's palette with the same look, keys and behaviour; this
page only lists what differs. Code: `src/renderer/src/features/palette/`
(the pure logic and its tests are `search.ts` and `search.test.ts`).

- **Opening**: `F1` (rebindable), the topbar search, or `>` outside a text
  field, which opens it on an id search (`>camera.`). It reopens on the
  last query, scope and selection.
- **Search in** dropdown: All, Commands, Cameras, Places. Results group
  cameras first, then commands, then places.
- **Commands**: icon, label, id in mono, effect tag (`query`, `write`,
  `disruptive` in the warning colour, `destructive` in the destructive
  colour). The params form sits in the preview, as in Mesh UI, built from
  the command's JSON Schema: the camera picker first (only the cameras whose
  `capabilities` include the command's `needs`), then the rest of the schema
  as fields. `Tab` moves into it. A command no camera can run is dimmed
  with "No camera can do this".
- **Commands for a camera**: typing a camera's name also lists the commands
  that act on one camera and that it can run, with the camera filled in
  ("Camera details: Front door", `camera.get {"camera":"Front door"}`),
  below the commands matched by their own label. The video-only Shed is
  offered only what it supports.
- **Cameras**: each camera with its status dot and model. Enter opens it
  on Camera; the preview panel shows its state, Open and Events, and the
  `camera.get` call. It never substitutes a demo picture.
- **Places**: the views (Cameras, Events, Settings) and every Settings
  section and row, built from the source as in Mesh UI (`scripts/places.ts`,
  `virtual:places`, scanning `features/settings/`). A section or row shown
  only sometimes names a show-if rule (`when="demo"`) from
  `features/palette/placeRules.ts`; `places.test.ts` fails on one without.
  Picking one opens Settings and scrolls to it with a brief highlight.
- **Preview panel** (right): what the highlighted result does, its CLI
  line (`cam-ui run camera.restart --params '{"camera":"Garage"}'
  --confirm`) with Copy (`Ctrl+Shift+C`), and its MCP tool call and name.
  After a run, the result envelope shows under them.
- **Access levels**: as Mesh UI. A command neither the command line's nor
  MCP's level allows is not listed; the preview shows the CLI line and the
  MCP call only where the level allows it, and Run follows the command
  line's level, since the palette runs a command as the CLI would. A
  window-only command (no CLI or MCP surface) runs in the window.
- **Running**: a query runs and shows its result. Anything else runs once;
  when the engine answers `needs_confirm` (disruptive and destructive
  commands, or a `confirmWhen` write that would stop a camera watching),
  the confirm opens nested in the palette with the engine's message, as
  Mesh UI's `WriteConfirmDialog`, and only after it does the command run
  again with `confirm: true`. Destructive commands on a camera ask for its
  name to be typed. Changes normally toast "Done: <label>, <camera>" or
  the error. For power, restart, siren and Pan movement the toast uses the
  engine's request acknowledgement. Progress describes sending the request.
