/**
 * The Electron host, minimal: it opens one empty, locked-down window, or with
 * `--cli` hands the rest of argv to `runCli` and exits with its code. M1.3
 * ports the rest of Mesh UI's host here: the engine, the SecretStore, IPC,
 * window state, the custom titlebar and the full `web-contents-created`
 * lockdown.
 *
 * - `CAM_UI_DEMO=1` or `--demo`: demo mode (in-memory cameras, no secrets).
 * - `CAM_UI_USER_DATA_DIR`: a throwaway config dir for tests and agents.
 * - `CAM_UI_HEADLESS=1`: render offscreen and never show the window, so
 *   agents can check the app without a window on the maintainer's display.
 */

import path from "node:path";
import { app, BrowserWindow, session } from "electron";
import { runCli } from "../cli";

const argv = process.argv;
const cliIndex = argv.indexOf("--cli");
const isCli = cliIndex !== -1;
const isDemo = process.env.CAM_UI_DEMO === "1" || argv.includes("--demo");
const isHeadless = !isCli && process.env.CAM_UI_HEADLESS === "1";

app.setName("Cam UI");
if (process.platform === "win32") app.setAppUserModelId("io.github.pkkid.camui");
const userDataDir = process.env.CAM_UI_USER_DATA_DIR;
if (userDataDir) app.setPath("userData", path.resolve(userDataDir));

// Mesh UI's lockdown, the short form until M1.3 ports it whole: no off-app
// navigation, no popups, no webviews, no permissions.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (url !== contents.getURL()) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 520,
    show: false,
    title: isDemo ? "Cam UI (demo)" : "Cam UI",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      ...(isHeadless ? { offscreen: true } : {}),
    },
  });
  if (!isHeadless) win.once("ready-to-show", () => win.show());
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, "../renderer/index.html"));
  return win;
}

if (isCli) {
  void app.whenReady().then(async () => {
    const code = await runCli(argv.slice(cliIndex + 1)).catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    });
    app.exit(code);
  });
} else {
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
