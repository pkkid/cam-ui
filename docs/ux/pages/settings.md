# Settings

Mockup: [04-settings](../../mockups/04-settings.html). Route `#/settings`,
`Ctrl+,` or the gear in the topbar.

One scrolling page in the 1000px column: a flat header ("Settings", with
the signed-in account under it), then sections in Mesh UI's settings style. Every section and row title is plain text so the palette's Places can
index it.

## Sections

1. **Appearance**: System / Light / Dark tiles with the window wireframe,
   then the theme cards (Classic, Rose, Grove, Ocean, Ember, Iris, Gruvbox
   and local themes). Gruvbox includes Hard, Medium and Soft for both modes.
   **Add theme** searches Open VSX by popularity, rating or date and accepts
   pasted, dropped or chosen JSON. Install applies the matching modes.
   Each card menu exports a file or duplicates the selected style into the
   floating editor. Added themes also offer Edit and Remove. The editor
   previews changes live, with Simple, Advanced, chart colors and Inspect.
   See [Sharing desktop themes](../../themes.md).
2. **Wall**: Default layout (dropdown), Show camera names (switch), Show
   stream badge on hover (switch), Default quality for small tiles (SD, HD),
   Keep streams running in the background (switch, off), Snapshot folder
   (path with **Change…**).
3. **Cameras**: one row per camera, in wall order, with a drag handle,
   status dot, name, model muted, group dropdown, "Show on wall" switch, and
   a row menu (Rename…, Stream path: Auto, LAN, Wyze cloud with "Goes
   through the internet" under it, Reconnect). Header tools: **Edit groups…**, **Re-import from Wyze** (`camera.import`).
4. **Camera accounts**: one block per registered brand, so more providers
   can sit beside Wyze. Each block has a header with the brand's name, its
   state ("Signed in · 7 cameras", "Not signed in", "Waiting for a sign-in
   code") and one button. Signed in: Email, API key ID (last 4 characters,
   mono, when the brand has a key), Signed in since, Plan (read only, as the
   account reports it), and **Sign out…**, which asks first ("Sign out of
   Wyze?": the session and camera keys are forgotten on this computer) and
   then runs `auth.logout`. Not signed in: **Sign in…**, which opens the
   sign-in dialog ([sign-in.md](sign-in.md)). A footnote says where keys are
   kept: "Stored in your system keychain. Cam UI never sends them anywhere
   but the camera account and your cameras.", or, without a keychain, "No
   keychain found. You will sign in again next time Cam UI starts."
5. **Command line and agents**: as Mesh UI. CLI access and MCP access
   (Off, Read only, Changes, Full access), **Reveal secrets** (off), and
   **Allow camera images** (off): when on, `camera.snapshot` and
   `event.clip.save` work from the CLI and MCP. Then Install CLI, the MCP
   setup snippets (Claude Code, Codex), and This week's audit list.
6. **Keyboard shortcuts**: the rebindable rows, as Mesh UI.
7. **About**: version, update status, links (website, GitHub, license),
   and the third-party notice for go2rtc. Automatic updates and Beta
   updates follow Mesh UI. Check for updates, download on unsigned macOS,
   and Restart to update on supported installs live here. The topbar links
   to About when an update is available or ready.

## Built in M1

- Deep links: `#/settings/<section>` scrolls to `appearance`, `wall`,
  `cameras`, `account`, `agents`, `shortcuts` or `about`. The wall's
  "Edit groups…" opens `#/settings/cameras`.
- Wall view settings are renderer view state in localStorage
  (`cam-ui:wall-settings:v1`, read with `useWallPrefs()`), not commands.
- Cameras: a drag (or Move up and Move down in the row menu) writes
  `app.cameras.order` once for all changed positions. **Edit
  groups…** saves with `app.groups.set`, then moves a renamed group's
  cameras to its new name with `app.cameras.set {group}`. Rename… sets a
  local name; empty goes back to the account's name.
- The account section is titled "Camera accounts" (brand neutral) and lists
  what `account.get` and `auth.status` report. Its id is `settings-account`;
  the no-account wall opens it with `#/settings/account` (M3).
- About reads `app.info` (version, Electron, OS) and shows
  `THIRD_PARTY_NOTICES.md` in a dialog.
- Disabled until later milestones, each with a tooltip saying when:
  Snapshot folder Change… (M4), Stream path and Reconnect (M2), Re-import
  cameras (M3), Install CLI (M7). Sign in… and Sign
  out… arrived in M3.
