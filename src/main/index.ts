/**
 * The Electron host, ported from Mesh UI. It builds the engine (src/core)
 * with its backends and the `safeStorage` SecretStore, exposes it to the
 * window over src/main/ipc.ts, and keeps every web contents locked down.
 * With `--cli` it creates no window and hands the argv after the flag to
 * `cliMain` with the Electron CLI host, which builds the same engines
 * (docs/architecture/cli-and-mcp.md). A CLI host never shows a
 * dialog: error boxes and uncaught errors print to stderr and exit non-zero
 * (`guardCliHost`).
 *
 * Backends:
 * - demo: `CAM_UI_DEMO=1` or `--demo`. The demo backend replaces every
 *   brand: in-memory cameras, no secrets, settings in memory.
 * - otherwise every registered brand (src/core/brands), each with its own
 *   section of the SecretStore.
 * - `pnpm dev:fake` (unpackaged only): `CAM_UI_FAKE_ORIGIN` points every
 *   brand at its fake server (test/fake-wyze/) and the stream server plays
 *   the fake's sources as demo clips. Never a real brand host.
 *
 * Stream server: `cam-ui-streamd` from src/main/streamd.ts, started on the
 * first stream call and stopped on quit (window) or exit (CLI). Demo sends
 * its cameras to it as `demo:` sources; without the binary demo falls back
 * to simulated stream status. Live sends every signed-in backend's sources
 * (src/core/session.ts) and resends them after sign-in, sign-out and an
 * import.
 *
 * Paths: `<appData>/cam-ui`, or `--user-data-dir` / `CAM_UI_USER_DATA_DIR`
 * (src/main/paths.ts).
 *
 * Event media: the window loads thumbnails and clips from `cam-media://`
 * (src/main/media.ts), which runs `event.media` through the window's engine
 * and serves the bytes from memory. Only the app's own pages may load it.
 *
 * `CAM_UI_HEADLESS=1` renders the window offscreen and never shows it, so
 * agents can drive and screenshot the UI without a window on the desktop.
 * It also drops the native window-controls overlay, which crashes Electron
 * under `--ozone-platform=headless`, and never reads or writes the window
 * state. Inert unless set.
 */

import { spawn as spawnProcess } from "node:child_process";
import path from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { detectInstallKind } from "./install-kind";
import { createUpdater, loadElectronUpdater, macSignedForUpdates, previewUpdate } from "./updater";
import { writeFile } from "node:fs/promises";
import { createOpenVsx } from "./open-vsx";
import { pathToFileURL } from "node:url";
import { networkInterfaces } from "node:os";
import { app, powerMonitor, BrowserWindow, dialog, ipcMain, nativeTheme, protocol, safeStorage, screen, session, shell } from "electron";
import { version as appVersion } from "../../package.json";
import type { Backend } from "../core/backend";
import { createBrandBackends } from "../core/brands";
import { createDemoBackend } from "../core/demo";
import { accessControl } from "../core/access";
import { auditHook, fileAudit } from "../core/audit";
import { createEngine, type ExecutedRecord } from "../core/engine";
import { fileSettings } from "../core/settings";
import type { HostActions, Surface } from "../core/spec";
import type { StreamServer } from "../core/streams";
import { type CliHost, cliMain, type HostEngine, nodeHost } from "../cli";
import { IPC } from "../shared/types";
import { cliExitDelay, guardCliHost } from "./cli-host";
import { createDemoSwitch } from "./demo-switch";
import { microphoneGate, allowPermission, caughtKey, registerIpc } from "./ipc";
import { clearMediaCaches } from "../core/media";
import { MEDIA_SCHEME_PRIVILEGES, MEDIA_URL_FILTER, mediaRequestAllowed, mediaResponse } from "./media";
import { configPaths, resolveConfigDir } from "./paths";
import { createSecretStore, keychainName } from "./secret-store";
import { type FrameServer, frameClient, framesFile, startFrameServer, windowLive } from "./snapshot";
import { createStreamdHost, demoClipsDir, findStreamd, stopOnQuit } from "./streamd";
import { fitWindowState, readWindowState, trackWindowState, writeWindowState } from "./window-state";

/** Matches --titlebar-height in the renderer's index.css (design-system.md: 44px). */
const TITLEBAR_HEIGHT = 44;
/**
 * The overlay behind the native window controls is transparent, as in Mesh
 * UI and T3 Code, so the page's own topbar shows through and the buttons sit
 * on the same surface. `#00000000` does not work correctly on Linux, hence
 * the 1/255 alpha.
 */
const OVERLAY_COLOR = "#01000000";
/** Default and minimum window size (docs/ux/overview.md#window-layout). */
const WINDOW_LIMITS = { width: 1280, height: 800, minWidth: 800, minHeight: 520 };

const argv = process.argv;
const cliIndex = argv.indexOf("--cli");
const isCli = cliIndex !== -1;
/** When the app became ready in a CLI run (cliExitDelay). */
let cliReadyAt: number | null = null;

/** Every stream server this process starts (src/main/streamd.ts). */
// Dev: the checkout root, two up from out/main (app.getAppPath() is out/main when Electron runs the file directly).
const binaryInputs = { packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: path.resolve(__dirname, "../.."), platform: process.platform };
const streamd = createStreamdHost({
  command: findStreamd(binaryInputs),
  clips: demoClipsDir(binaryInputs),
  log: (line) => console.error(line),
});
/**
 * Ends a CLI run. On Windows it first lets Chromium's startup settle after
 * `ready` (cliExitDelay in src/main/cli-host.ts), or the exit can crash and
 * lose the exit code. After ready it uses app.exit, which shuts Chromium
 * down in order. Any stream server it started stops first.
 */
const cliExit = (code: number): void => {
  // A CLI run stops the stream server it started before it exits.
  void streamd.stopAll().finally(() => exitNow(code));
};
const exitNow = (code: number): void => {
  if (!app.isReady()) {
    process.exit(code);
    return;
  }
  const delay = cliExitDelay(process.platform, cliReadyAt, Date.now());
  if (delay > 0) setTimeout(() => app.exit(code), delay);
  else app.exit(code);
};
// The CLI is always headless: errors go to stderr, never a native dialog.
if (isCli) guardCliHost({ dialog, process, stderr: (text) => process.stderr.write(text), exit: cliExit });
// The CLI parses its own `--demo`.
const isDemo = process.env.CAM_UI_DEMO === "1" || (!isCli && argv.includes("--demo"));
const isHeadless = !isCli && process.env.CAM_UI_HEADLESS === "1";
/** `pnpm dev:fake`: the fake brand server's origin. Ignored in a packaged app. */
const fakeOrigin = !app.isPackaged && process.env.CAM_UI_FAKE_ORIGIN ? process.env.CAM_UI_FAKE_ORIGIN : null;

let mainWindow: BrowserWindow | null = null;

// ---------------------------------------------------------------------------
// Paths. Must run before the app is ready.

app.setName("Cam UI");
if (process.platform === "win32") app.setAppUserModelId("io.github.pkkid.camui");
const userDataSwitch = app.commandLine.getSwitchValue("user-data-dir");
const configDir = resolveConfigDir({ appData: app.getPath("appData"), userDataSwitch, env: process.env });
const paths = configPaths(configDir);
app.setPath("userData", configDir);
// The CLI shares session.json, settings.json and the safeStorage key, but not
// Chromium's profile files, so it can run next to an open window.
if (isCli) app.setPath("sessionData", paths.cliSessionData);

// ---------------------------------------------------------------------------
// Engine

/**
 * Set once this instance has handed the window over to a new one (demo
 * switch under the dev server): closing its windows must not quit it.
 */
let handedOff = false;

/**
 * The demo switch under `pnpm dev` (src/main/demo-switch.ts): a relaunch would
 * end electron-vite and its dev server, so start the new instance as a child
 * instead, close this one's windows, and exit with the child.
 */
function devHandOff(args: string[]): void {
  handedOff = true;
  // This process lives on until the child exits; its stream server is no longer needed.
  void streamd.stopAll();
  const child = spawnProcess(process.execPath, args, { stdio: "inherit", env: process.env });
  child.on("exit", (code) => app.exit(code ?? 0));
  child.on("error", () => app.exit(1));
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
}

/** What only the window can do. */
const updatePreview = previewUpdate(process.env, app.isPackaged);
const install = updatePreview?.install ?? detectInstallKind({
  packaged: app.isPackaged, platform: process.platform, env: process.env,
  resourcesPath: process.resourcesPath, exePath: process.execPath,
  readText(file) { try { return readFileSync(file, "utf8"); } catch { return null; } },
  list(dir) { try { return readdirSync(dir); } catch { return []; } },
});

function windowActions(settings: ReturnType<typeof fileSettings>): HostActions {
  const update = createUpdater({
    install,
    settings: () => settings.get(),
    load: loadElectronUpdater,
    selfInstall: () => install === "mac" ? macSignedForUpdates(process.execPath) : Promise.resolve(true),
    preview: updatePreview?.status ?? null,
    onChange(status) {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.event, { type: "update.changed", status });
    },
  });
  app.once("will-quit", () => update.stop());
  return { update, relaunch: createDemoSwitch({ app, argv: process.argv, env: process.env, handOff: devHandOff }) };
}

type EngineMode = "demo" | "live";

/** Where snapshots go until a folder is chosen: "Cam UI" in the OS Pictures folder. */
function defaultSnapshotDir(): string {
  try {
    return path.join(app.getPath("pictures"), "Cam UI");
  } catch {
    return path.join(app.getPath("home"), "Pictures", "Cam UI");
  }
}

/** The window grabs its own `<video>`; a CLI or MCP run asks the open window (src/main/snapshot.ts). */
const windowFrames = windowLive(() => mainWindow?.webContents ?? null);

/**
 * The engine for any surface. Demo never opens the SecretStore. Every surface
 * shares settings.json in the config dir. Only the window gets host actions.
 */
function buildEngine(mode: EngineMode, surface: Surface, dir: string): HostEngine {
  let backends: Backend[];
  let streams: StreamServer | undefined;
  let afterExecute: ((id: string) => void) | undefined;
  const settings = fileSettings(configPaths(dir).settings);
  const limited = mode === "live" && surface !== "ui";
  const audit = limited ? auditHook(fileAudit(configPaths(dir).audit)) : null;
  const access = limited ? accessControl(settings, surface) : null;
  if (mode === "demo") {
    // One demo world for the backend and the stream server, so writes show in stream status.
    const demo = createDemoBackend({ clipsDir: demoClipsDir(binaryInputs) });
    backends = [demo];
    // The stream server reads each camera's saved path and quality from the same settings.
    streams = streamd.demoStreams(demo, () => settings.get());
  } else {
    const secrets = createSecretStore({ file: configPaths(dir).session, safeStorage, platform: process.platform });
    backends = createBrandBackends((brand) => ({ secrets: secrets.forBrand(brand), settings, ...(fakeOrigin ? { fakeOrigin } : {}) }));
    const live = streamd.liveStreams(backends, { settings: () => settings.get(), autoRetry: surface === "ui", onDemand: surface === "ui", fakeSources: fakeOrigin !== null });
    streams = live;
    afterExecute = live.afterExecute;
  }
  const engine = createEngine({
    backends,
    ...(streams ? { streams } : {}),
    // Live CLI and MCP runs: the access levels and switches (Allow camera images) and the audit log (security.md).
    ...(access ? { authorize: access.authorize } : {}),
    ...(afterExecute || audit
      ? {
          onExecuted: async (record: ExecutedRecord) => {
            afterExecute?.(record.id);
            await audit?.(record);
          },
        }
      : {}),
    settings,
    surface,
    host: {
      version: appVersion,
      install,
      electron: process.versions.electron ?? null,
      configDir: dir,
      keychainName: mode === "demo" ? null : keychainName(safeStorage, process.platform),
      demo: mode === "demo",
      ...(surface === "ui" ? { actions: windowActions(settings) } : {}),
      images: {
        live: surface === "ui" ? windowFrames : frameClient({ file: framesFile(dir), demo: mode === "demo" }),
        defaultDir: defaultSnapshotDir(),
      },
    },
  });
  // A session that ended on its own (an expired refresh token) resends the list too.
  if (afterExecute) engine.onEvent((event) => event.type === "session.changed" && afterExecute("auth.logout"));
  // The grant goes with the engine, so `cam-ui mcp` lists tools by the level and switches it enforces.
  return access ? { engine, grant: access.grant } : { engine };
}

/**
 * The Electron CLI host: nodeHost's terminal handling plus this app's paths
 * and the keychain-backed live engine.
 */
function electronCliHost(): CliHost {
  const base = nodeHost();
  return {
    ...base,
    createEngine({ mode, surface, userDataDir }) {
      const dir = userDataDir ? path.resolve(userDataDir) : configDir;
      return buildEngine(mode, surface, dir);
    },
  };
}

// ---------------------------------------------------------------------------
// Window

function createWindow(): BrowserWindow {
  const dark = nativeTheme.shouldUseDarkColors;
  const isMac = process.platform === "darwin";
  // Headless runs (ui:shot) always use the default size, so screenshots match.
  const bounds = fitWindowState(
    isHeadless ? null : readWindowState(paths.windowState),
    [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].map((d) => d.workArea),
    WINDOW_LIMITS,
  );
  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: WINDOW_LIMITS.minWidth,
    minHeight: WINDOW_LIMITS.minHeight,
    title: isDemo ? "Cam UI (demo)" : "Cam UI",
    show: false,
    backgroundColor: dark ? "#000000" : "#fcfcfc",
    // The topbar is the titlebar: traffic lights inset on macOS, the native
    // controls overlay on Windows and Linux (the renderer pads by
    // --titlebar-inset-left and --titlebar-inset-right).
    ...(isMac
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 15 } }
      : isHeadless
        ? { titleBarStyle: "hidden" }
        : {
            titleBarStyle: "hidden",
            titleBarOverlay: { color: OVERLAY_COLOR, symbolColor: dark ? "#f5f5f5" : "#18181b", height: TITLEBAR_HEIGHT },
          }),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      ...(isHeadless ? { offscreen: true } : {}),
    },
  });
  mainWindow = win;

  // Ctrl+R / Cmd+R and F5 never reload the window: main catches them and hands
  // them to the renderer's shortcut registry (F5 is Refresh by default).
  win.webContents.on("before-input-event", (event, input) => {
    const combo = caughtKey(input, process.platform);
    if (combo === null) return;
    event.preventDefault();
    win.webContents.send(IPC.caughtKey, combo);
  });

  if (!isHeadless) {
    trackWindowState(win, (state) => writeWindowState(paths.windowState, state));
    win.once("ready-to-show", () => {
      if (bounds.maximized) win.maximize();
      win.show();
    });
  }
  win.on("blur", microphone.cancel);
  win.webContents.on("did-start-navigation", microphone.cancel);
  win.webContents.on("render-process-gone", microphone.cancel);
  win.on("closed", () => {
    microphone.cancel();
    if (mainWindow === win) mainWindow = null;
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(path.join(__dirname, "../renderer/index.html"));
  return win;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** True for URLs that belong to the app itself (dev server or built files). */
function isAppUrl(url: string): boolean {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  // The dev server: the same origin exactly, so another port that starts with its port does not match.
  if (!app.isPackaged && devUrl) return sameOrigin(url, devUrl);
  return url.startsWith(pathToFileURL(path.join(__dirname, "../renderer/")).href);
}

// The renderer can reach the secret-holding main process over IPC, so it must
// only ever run our own code: no navigating away, no popups, no webviews.
app.on("web-contents-created", (_e, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // Open external links in the user's browser, never inside the app.
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
});

const microphone = microphoneGate();

function lockDownSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
    const granted = _wc === mainWindow?.webContents && details.isMainFrame &&
      allowPermission({ permission, requestingUrl: details.requestingUrl, mediaTypes }, { isAppUrl, talking: microphone.allowed });
    if (granted) microphone.cancel();
    callback(granted);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/**
 * `cam-media://` for the window (src/main/media.ts): event thumbnails and
 * clips through the engine, loaded only by the app's own pages.
 */
function serveMedia(engine: HostEngine["engine"]): void {
  session.defaultSession.protocol.handle(MEDIA_SCHEME_PRIVILEGES.scheme, (request) => mediaResponse(request, (id, params) => engine.execute(id, params)));
  session.defaultSession.webRequest.onBeforeRequest(MEDIA_URL_FILTER, (details, callback) => {
    const allowed = mediaRequestAllowed(
      { resourceType: details.resourceType, frameUrl: details.frame?.url ?? null, contentsUrl: details.webContents?.getURL() ?? null },
      isAppUrl,
    );
    callback({ cancel: !allowed });
  });
  // Signed in or out: the media read under the old session goes.
  engine.onEvent((event) => {
    if (event.type === "session.changed") { microphone.cancel(); clearMediaCaches(engine.backends); }
  });
}

// ---------------------------------------------------------------------------
// Start

if (isCli) {
  app.dock?.hide();
  void app.whenReady().then(() => {
    cliReadyAt = Date.now();
    lockDownSession();
    return cliMain(argv.slice(cliIndex + 1), electronCliHost(), cliExit);
  });
} else {
  if (isHeadless) app.dock?.hide();
  // Must happen before ready.
  protocol.registerSchemesAsPrivileged([MEDIA_SCHEME_PRIVILEGES]);
  void app.whenReady().then(() => {
    lockDownSession();
    const { engine } = buildEngine(isDemo ? "demo" : "live", "ui", configDir);
    serveMedia(engine);
    const transport = (reason: "suspend" | "resume" | "network") => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.event, { type: "transport.changed", reason });
    };
    powerMonitor.on("suspend", () => transport("suspend"));
    powerMonitor.on("resume", () => transport("resume"));
    // A change between two working networks need not fire an online event.
    // Keep addresses in main. Ignore interface order and IPv6 privacy rotations.
    const interfaces = () => {
      try {
        return [...new Set(Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
          (addresses ?? []).filter(a => !a.internal).map(a => name + "/" + (a.family === "IPv4" ? a.address : a.family))
        ))].sort().join("|");
      } catch { return undefined; }
    };
    let previous = interfaces();
    setInterval(() => {
      const next = interfaces();
      if (next === undefined) return;
      if (previous !== undefined && previous !== next) transport("network");
      previous = next;
    }, 5000).unref();
    registerIpc(ipcMain, {
      engine, microphone,
      themes: createOpenVsx((url, init) => fetch(url, init)),
      saveFile: {
        async choosePath(name) {
          if (isHeadless) return null;
          const options = {
            defaultPath: path.join(app.getPath("downloads"), name),
            filters: [{ name: "JSON", extensions: ["json"] }],
          };
          const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
          return result.canceled ? null : result.filePath;
        },
        write: (file, text) => writeFile(file, text, "utf8"),
      },
      isAppUrl,
      broadcast: (channel, event) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, event);
      },
      setTitlebarColors: (colors) => {
        if (!mainWindow || process.platform === "darwin" || isHeadless) return;
        // Only the symbol colour follows the theme; the overlay stays transparent.
        mainWindow.setTitleBarOverlay({ color: OVERLAY_COLOR, symbolColor: colors.symbolColor, height: TITLEBAR_HEIGHT });
      },
      onWithheld: (what, field) => console.error(`[cam-ui] withheld ${what}: it held a secret field (${field})`),
    });
    createWindow();
    // CLI and MCP runs get this window's live frames, only while Allow camera images is on.
    let frames: FrameServer | null = null;
    void startFrameServer({
      file: framesFile(configDir),
      demo: isDemo,
      live: windowFrames,
      allowImages: async () => (await fileSettings(paths.settings).get()).allowImages === true,
    }).then(
      (s) => {
        frames = s;
      },
      (err: unknown) => console.error(`[cam-ui] snapshot frames for the command line are off: ${err instanceof Error ? err.message : "error"}`),
    );
    // Synchronous, so window-frames.json is gone even when nothing else holds the exit open.
    app.on("will-quit", () => frames?.closeSync());
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  stopOnQuit(app, streamd);

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && !handedOff) app.quit();
  });
}
