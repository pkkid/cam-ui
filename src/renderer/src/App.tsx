/**
 * The window: always the shell, the topbar over the routed view
 * (docs/ux/overview.md#window-layout). With no camera account signed in the
 * wall shows its no-account state (features/shell/NoBrandYet.tsx); sign-in
 * lives in Settings, Camera accounts. The shell hosts the floating theme
 * editor and the toast stack (bottom right, at most 3,
 * docs/ux/overview.md#toasts).
 */
import { useEffect } from "react";

import { RouterOutlet, useNavigationShortcuts } from "~/app/router";
import { followHostEvents, useQuery } from "~/app/useCommand";
import { Toaster } from "~/components/ui/toast";
import { CommandPalette } from "~/features/palette/CommandPalette";
import { TopBar, TopBarProvider } from "~/features/shell/TopBar";
import { ThemeEditorHost } from "~/features/themeEditor/ThemeEditorHost";
import type { AuthStatus } from "../../core/model";

export function App() {
  const auth = useQuery<AuthStatus>("auth.status");
  useEffect(() => followHostEvents(), []);
  return (
    <>
      <Shell demo={auth.data?.demo === true} />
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
