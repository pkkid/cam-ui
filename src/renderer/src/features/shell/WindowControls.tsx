/**
 * The window controls' place at the right end of the topbar
 * (docs/ux/overview.md#window-layout). On Windows and Linux the controls
 * are Electron's native `titleBarOverlay` (minimise, maximise, close),
 * painted by the system over this spot in the theme's colours
 * (lib/themes.ts `setTitlebarColors`); this element only keeps the topbar's
 * own controls out from under them, `--titlebar-inset-right` wide, which
 * lib/titlebarInset.ts measures from the overlay. On macOS the traffic
 * lights sit at the top left instead (`--titlebar-inset-left`), and this
 * takes no space.
 *
 * Headless runs (ui:shot) have no overlay, so the spot shows empty there.
 */
export function WindowControls() {
  return <div aria-hidden data-window-controls="" className="h-full w-(--titlebar-inset-right) shrink-0" />;
}
