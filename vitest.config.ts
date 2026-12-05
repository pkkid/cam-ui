import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

export default defineConfig({
  // The renderer's `~` alias, so tests can import renderer modules that use it.
  resolve: { alias: { "~": resolve(__dirname, "src/renderer/src"), "@shared": resolve(__dirname, "src/shared") } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts", "scripts/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    restoreMocks: true,
  },
});
