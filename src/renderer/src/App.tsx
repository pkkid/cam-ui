/**
 * The root component. Empty until M1.8 builds the shell (topbar, routes and
 * navigation) here; it mounts the theme editor and the toast stack, which
 * float over every view. In development `#/dev/ui` shows the primitive
 * gallery (features/gallery/UiGallery.tsx); M1.8 moves that into the routes.
 */
import { lazy, Suspense, useSyncExternalStore } from "react";

import { Toaster } from "~/components/ui/toast";
import { ThemeEditorHost } from "~/features/themeEditor/ThemeEditorHost";

const UiGallery = import.meta.env.DEV ? lazy(() => import("~/features/gallery/UiGallery").then((m) => ({ default: m.UiGallery }))) : null;

const subscribeHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};

export function App() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  return (
    <>
      <main aria-label="Cam UI" className="h-full">
        {UiGallery && hash === "#/dev/ui" && (
          <Suspense fallback={null}>
            <UiGallery />
          </Suspense>
        )}
      </main>
      <ThemeEditorHost />
      <Toaster />
    </>
  );
}
