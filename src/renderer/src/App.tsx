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
import { watchTransport } from "~/features/wall/connections";
import { clearWarmPlayers, videoRoute } from "~/features/wall/warmPlayers";
import { bridge, followHostEvents, useQuery } from "~/app/useCommand";
import { Toaster } from "~/components/ui/toast";
import { CommandPalette } from "~/features/palette/CommandPalette";
import { TopBar, TopBarProvider } from "~/features/shell/TopBar";
import { ThemeEditorHost } from "~/features/themeEditor/ThemeEditorHost";
import type { AuthStatus } from "../../core/model";

export function App() {
  const auth = useQuery<AuthStatus>("auth.status");
  useEffect(() => followHostEvents(), []);
  useEffect(() => {
    const clearAway = () => {
      if (document.hidden || !videoRoute(location.hash)) clearWarmPlayers();
    };
    const transport = watchTransport();
    const unsubscribe = bridge().on?.(event => {
      if (event.type === "transport.changed") transport.change(event.reason);
      if (event.type === "session.changed" || event.type === "demo.changed") clearWarmPlayers();
    });
    window.addEventListener("hashchange", clearAway);
    document.addEventListener("visibilitychange", clearAway);
    return () => {
      transport.stop();
      unsubscribe?.();
      window.removeEventListener("hashchange", clearAway);
      document.removeEventListener("visibilitychange", clearAway);
      clearWarmPlayers();
    };
  }, []);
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
