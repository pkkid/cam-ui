#!/usr/bin/env node
/**
 * Dev launcher for the `cam-ui` CLI: runs the built app (`pnpm build`)
 * through the local Electron binary in headless `--cli` mode, the same way
 * the packaged launchers do (docs/architecture/cli-and-mcp.md#how-the-cli-runs).
 *
 *   pnpm cam-ui --demo run app.settings.get
 *   node scripts/cam-ui-dev.mjs --demo commands
 *
 * It never uses the real config dir: unless --user-data-dir or
 * CAM_UI_USER_DATA_DIR is given, it runs with a scratch dir in the system
 * temp folder.
 *
 * The CLI is always headless. On Linux the child gets no DISPLAY or
 * WAYLAND_DISPLAY and runs with `--ozone-platform=headless`, so it cannot
 * reach the display server even if something tried to show UI. The keychain
 * (Secret Service over the D-Bus session bus) does not need a display.
 *
 * `--ensure-streamd` (what `pnpm dev` runs first) only builds the stream
 * server into resources/bin/ when it is missing and exits. Without Go it
 * says so and exits 0: the app then shows simulated demo stream status.
 *
 * `--fake [command...]` (`pnpm dev:fake`) starts the fake Wyze
 * (test/fake-wyze/server.ts) on a random 127.0.0.1 port, then runs the
 * command (default `electron-vite dev`) with `CAM_UI_FAKE_ORIGIN` set to it
 * and a scratch user data dir, so the app signs in to the fake and plays
 * its cameras as demo clips. It never reaches a real Wyze host or the real
 * config dir. The fake stops with the command.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * What to spawn: Electron's argv after the binary and the child env. Pure, so
 * a test can check the child never sees a display.
 */
export function launchPlan({ main, args, env, platform, tmp }) {
  const given = args.find((a) => a.startsWith("--user-data-dir"));
  const userDataDir = env.CAM_UI_USER_DATA_DIR || (given ? null : join(tmp, "cam-ui-dev-cli"));
  const extra = [];
  if (userDataDir) extra.push(`--user-data-dir=${userDataDir}`);
  const childEnv = { ...env, ...(userDataDir ? { CAM_UI_USER_DATA_DIR: userDataDir } : {}) };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  if (platform === "linux") {
    delete childEnv.DISPLAY;
    delete childEnv.WAYLAND_DISPLAY;
    // No GPU either: headless ozone has none, and the GPU process would only log errors.
    extra.push("--ozone-platform=headless", "--disable-gpu");
  }
  return { argv: [main, "--cli", ...extra, ...args], env: childEnv, userDataDir };
}

/** The dev stream server binary (src/main/streamd.ts streamdPath, unpackaged). */
export function streamdBinary(root, platform) {
  return join(root, "resources", "bin", platform === "win32" ? "cam-ui-streamd.exe" : "cam-ui-streamd");
}

/**
 * Builds the stream server when it is missing. Returns what it did:
 * "present", "built", "no-go" or "failed". Never throws.
 */
export function ensureStreamd({ root, platform, exists = existsSync, run = spawnSync, log = (l) => process.stderr.write(`${l}\n`) }) {
  if (exists(streamdBinary(root, platform))) return "present";
  const go = run("go", ["version"], { stdio: "ignore" });
  if (go.error || go.status !== 0) {
    log("streamd: Go not found, so no stream server; demo shows simulated stream status. Install Go 1.26+ and run pnpm streamd.");
    return "no-go";
  }
  log("streamd: building the stream server (pnpm streamd)");
  const res = run(process.execPath, [join(root, "scripts", "streamd.mjs"), "build"], { stdio: "inherit" });
  if (res.error || res.status !== 0) {
    log("streamd: build failed; demo shows simulated stream status.");
    return "failed";
  }
  return "built";
}

/**
 * The child env for `--fake`: the fake's origin, a scratch config dir that
 * is never the real one, and no demo flag. Pure, for tests.
 */
export function fakePlan({ origin, env, tmp }) {
  const childEnv = { ...env, CAM_UI_FAKE_ORIGIN: origin, CAM_UI_USER_DATA_DIR: join(tmp, "cam-ui-dev-fake") };
  delete childEnv.CAM_UI_DEMO;
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return { env: childEnv, userDataDir: childEnv.CAM_UI_USER_DATA_DIR };
}

/** Starts the fake Wyze and resolves with its origin and process. */
function startFake(root) {
  return new Promise((resolveFake, reject) => {
    const fake = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", join(root, "test", "fake-wyze", "server.ts"), "--port", "0", "--parent-pid", String(process.pid)], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let buffer = "";
    const onData = (chunk) => {
      buffer += String(chunk);
      const line = buffer.split("\n")[0];
      if (!buffer.includes("\n")) return;
      fake.stdout.off("data", onData);
      try {
        const ready = JSON.parse(line);
        if (ready.event === "ready" && typeof ready.origin === "string") return resolveFake({ origin: ready.origin, fake });
      } catch {}
      fake.kill();
      reject(new Error("the fake Wyze did not start"));
    };
    fake.stdout.on("data", onData);
    fake.on("error", reject);
    fake.on("exit", (code) => reject(new Error(`the fake Wyze exited (${code})`)));
  });
}

async function fakeDev(args) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { origin, fake } = await startFake(root);
  const plan = fakePlan({ origin, env: process.env, tmp: tmpdir() });
  mkdirSync(plan.userDataDir, { recursive: true });
  process.stderr.write(
    `dev:fake: fake Wyze at ${origin}; sign in from Settings, Camera accounts with plain@example.com ` +
      "(password, Key ID and API Key in test/fake-wyze/fixtures.ts; totp@example.com asks for 123456)\n",
  );
  const [command, ...rest] = args.length ? args : [join(root, "node_modules", ".bin", process.platform === "win32" ? "electron-vite.cmd" : "electron-vite"), "dev"];
  const child = spawn(command, rest, { stdio: "inherit", env: plan.env, shell: process.platform === "win32" });
  const stop = () => fake.kill();
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => {
    stop();
    process.exit(signal === "SIGINT" ? 130 : (code ?? 1));
  });
}

function launch() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const main = join(root, "out/main/index.js");
  if (!existsSync(main)) {
    process.stderr.write("No build found at out/main/index.js. Run pnpm build first.\n");
    process.exit(2);
  }

  // Without the --cli hand-off, main would open the normal window (with the
  // normal config dir and session), so refuse instead of launching it.
  if (!readFileSync(main, "utf8").includes("runCli")) {
    process.stderr.write("This build has no --cli hand-off in src/main yet. Rebuild once it lands.\n");
    process.exit(2);
  }

  const electron = createRequire(import.meta.url)("electron");
  const plan = launchPlan({ main, args: process.argv.slice(2), env: process.env, platform: process.platform, tmp: tmpdir() });
  if (plan.userDataDir) mkdirSync(plan.userDataDir, { recursive: true });
  const child = spawn(electron, plan.argv, { stdio: "inherit", env: plan.env });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => process.exit(signal === "SIGINT" ? 130 : (code ?? 1)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === "--ensure-streamd") {
    ensureStreamd({ root: resolve(dirname(fileURLToPath(import.meta.url)), ".."), platform: process.platform });
  } else if (process.argv[2] === "--fake") {
    fakeDev(process.argv.slice(3)).catch((err) => {
      process.stderr.write(`dev:fake: ${err.message}\n`);
      process.exit(1);
    });
  } else launch();
}
