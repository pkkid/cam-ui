/**
 * The wall's empty state while no camera account is signed in
 * (docs/ux/pages/wall.md#no-camera-account). The app always opens to the
 * shell; sign-in lives in Settings, Camera accounts, so more brands can sit
 * beside Wyze. The wall shows the app mark, "No camera account yet",
 * **Open Settings** (to the Camera accounts section) and "Just looking? Try
 * demo mode". Signing out of the last account brings it back, since the wall
 * follows `auth.status`. Nothing here calls a brand.
 */
import { FlaskConical, Settings } from "lucide-react";

import { useCommand } from "~/app/useCommand";
import { AppIcon } from "~/components/cam/AppIcon";
import { Button } from "~/components/ui/button";
import type { SettingsSection } from "~/features/settings/logic";
import type { AuthStatus } from "../../../../core/model";

/** True when the wall shows the no-account state: `auth.status` answered and nothing is signed in (demo's `signed_out` included). */
export function needsAccount(auth: AuthStatus | undefined): boolean {
  return auth !== undefined && !auth.signedIn;
}

/** The Settings section that holds sign-in: **Open Settings** goes to `#/settings/account` (WallView navigates, so this file stays free of the router). */
export const ACCOUNTS_SECTION: SettingsSection = "account";

export type DemoAction = { label: string; id: "app.demo.set"; params: { enabled: true } } | { label: string; id: "demo.scenario.set"; params: { scenario: "default" } };

/**
 * The "Just looking?" link. Outside demo mode it restarts in demo mode
 * (`app.demo.set`); in demo mode (the `signed_out` scenario) it brings the
 * demo cameras back (`demo.scenario.set default`), since a restart would
 * change nothing.
 */
export function demoAction(auth: Pick<AuthStatus, "demo">): DemoAction {
  return auth.demo
    ? { label: "Load the demo cameras", id: "demo.scenario.set", params: { scenario: "default" } }
    : { label: "Try demo mode", id: "app.demo.set", params: { enabled: true } };
}

export function NoAccountWall({ auth, onOpenSettings }: { auth: AuthStatus; onOpenSettings: () => void }) {
  const action = demoAction(auth);
  const demo = useCommand<Record<string, unknown>, unknown>(action.id);
  // app.demo.set answering restarting: true means the window is about to reload; stay busy until it does.
  const busy = demo.running || (action.id === "app.demo.set" && (demo.result as { restarting?: boolean } | undefined)?.restarting === true);
  return (
    <div data-slot="no-account" className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-[10vh]">
      <div className="flex w-full max-w-[400px] flex-col items-center gap-4 text-center">
        <AppIcon className="size-9" />
        <div className="flex flex-col gap-1.5">
          <h1 className="font-semibold text-base text-foreground">No camera account yet</h1>
          <p className="text-muted-foreground text-sm">Sign in to a camera account in Settings, Camera accounts, and every camera on it shows here.</p>
        </div>
        <Button onClick={onOpenSettings}>
          <Settings />
          Open Settings
        </Button>
        <p className="flex items-center gap-1 text-muted-foreground text-xs">
          Just looking?
          <Button variant="link" size="xs" className="h-auto px-0 text-xs" disabled={busy} onClick={() => void demo.run(action.params)}>
            <FlaskConical className="size-3.5" />
            {busy && action.id === "app.demo.set" ? "Restarting…" : action.label}
          </Button>
        </p>
        {demo.error && <p className="text-destructive-foreground text-xs">{demo.error.message}</p>}
      </div>
    </div>
  );
}
