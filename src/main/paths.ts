/**
 * Where the app keeps its files, per OS (docs/architecture/overview.md#config-and-files).
 * The config dir is `<appData>/cam-ui` (lowercase on every OS):
 * `~/.config/cam-ui` on Linux, `~/Library/Application Support/cam-ui` on
 * macOS and `%APPDATA%\cam-ui` on Windows, unless a throwaway dir is given
 * with `--user-data-dir` or `CAM_UI_USER_DATA_DIR`, which every automated run
 * and screenshot uses.
 */

import path from "node:path";

export type PathInputs = {
  /** Electron's `app.getPath("appData")`. */
  appData: string;
  /** Value of the `--user-data-dir` switch, or "" when absent. */
  userDataSwitch: string;
  env: NodeJS.ProcessEnv;
};

export function resolveConfigDir({ appData, userDataSwitch, env }: PathInputs): string {
  const override = userDataSwitch || env.CAM_UI_USER_DATA_DIR || "";
  return override ? path.resolve(override) : path.join(appData, "cam-ui");
}

/** Files inside the config dir. */
export function configPaths(configDir: string) {
  return {
    configDir,
    /** Every brand's secrets, encrypted with the OS keychain (src/main/secret-store.ts). */
    session: path.join(configDir, "session.json"),
    settings: path.join(configDir, "settings.json"),
    /** Main window size, position and maximized state (src/main/window-state.ts). */
    windowState: path.join(configDir, "window-state.json"),
    audit: path.join(configDir, "audit.jsonl"),
    logs: path.join(configDir, "logs"),
    /** Chromium profile data for the headless CLI, so it never fights the app's. */
    cliSessionData: path.join(configDir, "cli"),
  };
}

export type ConfigPaths = ReturnType<typeof configPaths>;
