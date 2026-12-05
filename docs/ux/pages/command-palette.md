# Command palette

Mockup: [06-command-palette](../../mockups/06-command-palette.html).

Ported from Mesh UI's palette with the same look, keys and behaviour; this
page only lists what differs.

- **Search in** dropdown: All, Commands, Cameras, Places.
- **Commands**: icon, label, id in mono, effect tag (`query`, `write`,
  `disruptive` in the warning colour, `destructive` in the destructive
  colour). Labels ending in "…" take params: picking one moves to a params
  step (a camera picker first for camera commands, then the rest of the
  schema as fields).
- **Cameras**: each camera with its status dot and model. Enter opens it
  on Camera; the preview panel shows its latest snapshot (from the cache,
  never a new request per keystroke) and its quick actions.
- **Places**: every Settings section and row, built from the source as in
  Mesh UI (`scripts/places.ts`, `virtual:places`).
- **Preview panel** (right): what the highlighted result does, its CLI
  line (`cam-ui run camera.restart --params '{"camera":"Garage"}'
  --confirm`) with Copy (`Ctrl+Shift+C`), and its MCP tool name.
- Running a disruptive or destructive command confirms nested in the
  palette, as Mesh UI's `WriteConfirmDialog`.
