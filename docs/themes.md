# Sharing desktop themes

Use Settings > Add theme to search Open VSX, choose or drop a file, or paste
theme JSON. Use the card menu to duplicate any style, edit a local theme or
export a theme. A collection exports all its styles as one JSON file.
Import that file in another app to transfer both palettes and chart colors.
Each app keeps its own selections and edits.

## Ship a theme

Copy an exported JSON file into `src/renderer/src/lib/builtInThemes/` and
rebuild. Vite includes it offline. Keep theme IDs unique across files.
Include the license for any redistributed palettes. Gruvbox Hard, Medium
and Soft come from the six MIT-licensed jdinhlife.gruvbox fixtures.
Classic remains the initial theme. Bundled IDs have a separate prefix to
preserve earlier local imports.

## Share the implementation

From the app with the desired changes, run `pnpm themes:sync ../other-app`
to compare shared files. It reports differences and exits nonzero if they
differ. Append `--write` to copy them, then run the comparison again.
Review the target diff first if it has local edits. This copies the picker,
editor, converters, built-ins, registry client, tests and this guide.
It never deletes target files or accesses a user's saved settings.

For a new Electron and Vite app, use the same renderer aliases, semantic CSS,
UI primitives (including Sheet), count formatter and jsonc-parser as Mesh UI.
Add the sync script to package.json. Provide `lib/themeHost.ts` with a unique
`themeNamespace` and a `themeHost()` function returning the preload bridge.
It needs setTitlebarColors, searchThemes, downloadThemes and saveFile. Follow
the trusted-sender handlers in `src/main/ipc.ts` and createOpenVsx in main.
Keep the native save dialog and all network access in main.
Render AddTheme and ThemeCards in a Settings section with a plain title,
mount ThemeEditorHost once and apply the theme at startup. Run `pnpm check`
in each app. The sync script leaves application-specific wiring alone.
