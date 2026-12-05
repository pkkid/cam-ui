# Settings

Mockup: [04-settings](../../mockups/04-settings.html). Route `#/settings`,
`Ctrl+,` or the gear in the topbar.

One scrolling page in the 1000px column: a flat header ("Settings", with
the signed-in account under it), then sections in Mesh UI's settings style. Every section and row title is plain text so the palette's Places can
index it.

## Sections

1. **Appearance**: System / Light / Dark tiles with the window wireframe,
   then the theme cards (Classic, Rose, Grove, Ocean, Ember, Iris, and added
   VS Code themes), **Add theme…**, the theme editor. Identical to Mesh UI's
   Application theme, ported with it.
2. **Wall**: Default layout (dropdown), Show camera names (switch), Show
   stream badge on hover (switch), Default quality for small tiles (SD, HD),
   Keep streams running in the background (switch, off), Snapshot folder
   (path with **Change…**).
3. **Cameras**: one row per camera, in wall order, with a drag handle,
   status dot, name, model muted, group dropdown, "Show on wall" switch, and
   a row menu (Rename…, Stream path: Auto, TUTK, WebRTC, Reconnect). Header
   tools: **Edit groups…**, **Re-import from Wyze** (`camera.import`).
4. **Wyze account**: email, API key ID (last 4 characters, mono), signed in
   since, **Sign out…** (asks first: camera keys are forgotten on this
   computer). A footnote says where keys are kept: "Stored in your system
   keychain. Cam UI never sends them anywhere but Wyze and your cameras."
5. **Command line and agents**: as Mesh UI. CLI access and MCP access
   (Off, Read only, Changes, Full access), **Reveal secrets** (off), and
   **Allow camera images** (off): when on, `camera.snapshot` and
   `event.clip.save` work from the CLI and MCP. Then Install CLI, the MCP
   setup snippets (Claude Code, Codex), and This week's audit list.
6. **Keyboard shortcuts**: the rebindable rows, as Mesh UI.
7. **About**: version, update status, links (website, GitHub, license),
   and the third-party notice for go2rtc.
