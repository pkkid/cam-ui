/**
 * The window: the no-brand screen or the shell (docs/ux/overview.md#window-layout).
 * Started without `--demo` and with no brand signed in, `NoBrandYet` stands
 * in for sign-in until it is built; otherwise the shell shows the topbar
 * over the routed view. Both host the floating theme editor and the toast
 * stack (bottom right, at most 3, docs/ux/overview.md#toasts).
 */
import { useEffect } from "react";

import { RouterOutlet, useNavigationShortcuts } from "~/app/router";
import { followHostEvents, useQuery } from "~/app/useCommand";
import { Toaster } from "~/components/ui/toast";
import { CommandPalette } from "~/features/palette/CommandPalette";
import { NoBrandYet, shellMode } from "~/features/shell/NoBrandYet";
import { TopBar, TopBarProvider } from "~/features/shell/TopBar";
import { ThemeEditorHost } from "~/features/themeEditor/ThemeEditorHost";
import type { AuthStatus } from "../../core/model";

export function App() {
  const auth = useQuery<AuthStatus>("auth.status");
  useEffect(() => followHostEvents(), []);

  // Wait for the first answer so a start with no brand does not flash the shell.
  const waiting = auth.data === undefined && auth.error === null;
  const mode = shellMode(auth.data, auth.error);
  return (
    <>
      {waiting ? <div className="drag-region h-full bg-background" /> : mode.noBrand ? <NoBrandYet /> : <Shell demo={mode.demo} />}
      <ThemeEditorHost />
      <Toaster />
    </>
  );
}

function Shell({ demo }: { demo: boolean }) {
  useNavigationShortcuts();
  return (
    <TopBarProvider>
      <main aria-label="Cam UI" className="flex h-full min-w-0 flex-col bg-background">
        <TopBar demo={demo} />
        <RouterOutlet />
        <CommandPalette />
      </main>
    </TopBarProvider>
  );
}
