import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

import { placesModule } from "./scripts/places";

const shared = { "@shared": resolve(__dirname, "src/shared") };

/**
 * `virtual:places`: the command palette's Places index (every Settings
 * section and row), built from the renderer source on every build and dev
 * reload by scripts/places.ts, so it never needs updating by hand.
 */
function places(): Plugin {
  const id = "virtual:places";
  const resolved = `\0${id}`;
  return {
    name: "cam-ui-places",
    resolveId: (source) => (source === id ? resolved : null),
    load: (moduleId) => (moduleId === resolved ? placesModule(__dirname) : null),
    // In the dev app a changed view rebuilds the index on the next reload.
    handleHotUpdate({ file, server }) {
      if (!file.includes("/src/renderer/src/features/") || !file.endsWith(".tsx")) return;
      const mod = server.moduleGraph.getModuleById(resolved);
      if (mod) server.moduleGraph.invalidateModule(mod);
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias: shared },
  },
  preload: {
    resolve: { alias: shared },
  },
  renderer: {
    // Talk uses AAC-LC only. Keep the optional HE-AAC encoder out of the bundle.
    worker: { format: "es", rollupOptions: { external: ["@audio/encode-aac-fdk"] } },
    resolve: {
      alias: { ...shared, "~": resolve(__dirname, "src/renderer/src") },
    },
    plugins: [react(), tailwindcss(), places()],
  },
});
