/**
 * The Cam UI mark and wordmark inside the app (topbar, the no-account wall,
 * the page loading mark), drawn in the theme's colours as Mesh UI's AppIcon:
 * a quiet tile in `--color-app-icon` and a camera lens with its status light
 * in `--color-app-icon-foreground` (index.css), so it follows every theme
 * without standing out. The shapes are the mockups' (docs/mockups/assets/mockup.js
 * `appIcon`). Size it with a `size-*` class.
 */
import { cn } from "~/lib/utils";

/** `tile={false}` draws the lens alone (the page loading mark). */
export function AppIcon({ className, tile = true }: { className?: string; tile?: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cn("inline-block shrink-0 text-app-icon-foreground", className)}>
      {tile && <rect x="1" y="1" width="22" height="22" rx="7" className="fill-app-icon" />}
      <circle cx="12" cy="12" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.9" />
      <circle cx="12" cy="12" r="2.9" fill="currentColor" />
      {tile && <circle cx="13.2" cy="10.8" r="0.9" className="fill-app-icon" />}
      <circle cx="18.4" cy="5.6" r="1.1" fill="currentColor" />
    </svg>
  );
}

/**
 * The app name as a two-tone wordmark, as Mesh UI's: "Cam" bold in the
 * current text colour, "UI" medium in `text-muted-foreground`. Plain text with
 * a real space, so it reads and copies as "Cam UI".
 */
export function AppWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("min-w-0 truncate tracking-tight", className)}>
      <span className="font-bold">Cam</span> <span className="font-medium text-muted-foreground">UI</span>
    </span>
  );
}
