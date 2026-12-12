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
 * server into resources/bin/ when it is missing or stale. Without Go it
 * says so and exits 0: the app then shows simulated demo stream status.
 *
 * `--fake [command...]` (`pnpm dev:fake`) starts the fake Wyze
 * (test/fake-wyze/server.ts) on a random 127.0.0.1 port, then runs the
 * command (default `electron-vite dev`) with `CAM_UI_FAKE_ORIGIN` set to it
 * and a scratch user data dir, so the app signs in to the fake and plays
 * its cameras as demo clips. It never reaches a real Wyze host or the real
 * config dir. The fake stops with the command. With Go installed it also
 * builds and starts the fake KVS peer (streamd/cmd/fake-kvs, into the temp
 * folder, never resources/bin/) on a random 127.0.0.1 port and starts the
 * fake with `--signaling-origin` pointing at it, so a camera on the WebRTC
 * path plays its clip; and always with `--unreachable`, so Kitchen fails
 * every TUTK try and moves to WebRTC on the fifth Retry
 * (docs/testing.md#paths-on-the-fake).
 *
 * Every `--fake` flow needs the fake's origin (M5's near miss: an ad hoc CLI
 * call with the fake's account but no `CAM_UI_FAKE_ORIGIN` would have sent
 * the fake's credentials to real Wyze). `--fake` refuses to start the command
 * unless the fake answered with a loopback origin, and a CLI run that names
 * the fake (`--fake` anywhere, a fake account email, password, Key ID or API
 * Key in its arguments or `@file` params), and any `login` (it asks on the
 * terminal, out of sight; a person's real sign-in sets `CAM_UI_REAL_WYZE=1`)
 * refuses without a loopback `CAM_UI_FAKE_ORIGIN`, unless it is a `--demo` run. Both exit before Electron
 * or any request starts.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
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
 * Builds the stream server when it is missing or stale. Returns what it did:
 * "present", "built", "no-go" or "failed". Never throws.
 */
export function ensureStreamd({ root, platform, exists = existsSync, run = spawnSync, log = (l) => process.stderr.write(`${l}\n`) }) {
  const binary = streamdBinary(root, platform);
  if (exists(binary)) {
    const dir = join(root, "streamd");
    const built = statSync(binary, { throwIfNoEntry: false })?.mtimeMs;
    if (!built || !existsSync(dir) || !readdirSync(dir, { recursive: true }).some(name =>
      /^(go\.(mod|sum)|.+\.go)$/.test(name) && !name.endsWith("_test.go") && statSync(join(dir, name)).mtimeMs > built
    )) return "present";
  }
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

/** Whether `origin` is the fake's: plain http on a loopback host with a port, nothing after it. */
export function isFakeOrigin(origin) {
  if (typeof origin !== "string" || !origin) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  // The text itself must be the origin: URL parsing normalises away paths like `/x/..`.
  if (origin !== url.origin && origin !== `${url.origin}/`) return false;
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.port !== "";
}

/** CLI flags that take a value (src/cli/args.ts VALUE_FLAGS). */
const VALUE_FLAGS = new Set(["--format", "--params", "--user-data-dir", "--out"]);

/**
 * The CLI's own reading of its arguments (src/cli/args.ts parseArgs):
 * whether `--demo` is a flag (not another flag's value) and the subcommand,
 * the first positional. A value flag takes the next argument, `--` ends the
 * flags and a lone `-` is a positional.
 */
export function cliArgs(args) {
  let demo = false;
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a === "-" || !a.startsWith("-")) positionals.push(a);
    else if (a === "--demo") demo = true;
    else if (VALUE_FLAGS.has(a)) i++;
  }
  return { demo, subcommand: positionals[0] ?? null };
}

/** The fake's accounts (test/fake-wyze/fixtures.ts): reserved example domains and `fake-...` secrets. */
const FAKE_MARKER = /@example\.(?:com|org|net)\b|\bfake-(?:password|keyid|apikey)-/i;

/**
 * Why a CLI run must not start, or null. It refuses a run that names the
 * fake (`--fake` anywhere, or a fake account in an argument or an `@file`
 * or `.json`/`.jsonl` file it names) or runs `login` without a loopback
 * `CAM_UI_FAKE_ORIGIN`, and any `CAM_UI_FAKE_ORIGIN` that is not loopback. `--demo` runs never
 * reach Wyze, so they may name the fake. Pure apart from `readText`.
 */
export function fakeRefusal({ args, env, readText = (path) => readFileSync(path, "utf8") }) {
  const origin = env.CAM_UI_FAKE_ORIGIN;
  // Never echo the rejected value: it may hold a user, password or token.
  if (origin && !isFakeOrigin(origin)) return "CAM_UI_FAKE_ORIGIN is set but is not the fake's loopback origin (http://127.0.0.1:<port>); refusing to run.";
  if (origin) return null;
  const cli = cliArgs(args);
  if (cli.demo || env.CAM_UI_DEMO === "1") return null;
  // `login` asks for the account on the terminal, where no scan can see it is the fake's.
  // A person signing in to their real account says so with CAM_UI_REAL_WYZE=1 (never an agent).
  if (cli.subcommand === "login" && env.CAM_UI_REAL_WYZE !== "1") {
    return "The dev launcher runs `login` only against the fake: `node scripts/cam-ui-dev.mjs --fake node scripts/cam-ui-dev.mjs login wyze`. To sign in to your real Wyze account, set CAM_UI_REAL_WYZE=1.";
  }
  const texts = [];
  for (const [i, arg] of args.entries()) {
    texts.push(arg);
    const value = arg.startsWith("--params=") ? arg.slice("--params=".length) : arg;
    const file = value.startsWith("@") ? value.slice(1) : /\.jsonl?$/i.test(value) && args[i - 1] !== "--out" ? value : null;
    if (file) {
      try {
        texts.push(readText(file));
      } catch {}
    }
  }
  const named = texts.some((t) => t === "--fake" || t.startsWith("--fake=") || FAKE_MARKER.test(t));
  if (!named) return null;
  return "This run names the fake Wyze but CAM_UI_FAKE_ORIGIN is not set, so it would reach real Wyze. Run it as `node scripts/cam-ui-dev.mjs --fake <command...>` (or `pnpm dev:fake`), which starts the fake and sets the origin.";
}

/**
 * The child env for `--fake`: the fake's origin, a scratch config dir that
 * is never the real one, and no demo flag. Pure, for tests. Throws when the
 * origin is not the fake's loopback one, so nothing starts without it.
 */
export function fakePlan({ origin, env, tmp }) {
  if (!isFakeOrigin(origin)) throw new Error("the fake Wyze gave no loopback origin (http://127.0.0.1:<port>); refusing to start the command");
  const childEnv = { ...env, CAM_UI_FAKE_ORIGIN: origin, CAM_UI_USER_DATA_DIR: join(tmp, "cam-ui-dev-fake") };
  delete childEnv.CAM_UI_DEMO;
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return { env: childEnv, userDataDir: childEnv.CAM_UI_USER_DATA_DIR };
}

/**
 * Builds and starts the fake KVS peer; resolves with its loopback `ws://`
 * origin and a `stop` that ends it and removes its build, or null without
 * Go or when it does not start. It also exits when its stdin closes (this
 * launcher went away). Built into a private temp folder per launch.
 */
function startFakeKvs(root, tmp) {
  const dir = mkdtempSync(join(tmp, "cam-ui-dev-fake-kvs-"));
  // Best effort: on Windows the binary can stay locked for a moment after the kill; a temp folder may be left then.
  const clean = () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  const bin = join(dir, process.platform === "win32" ? "fake-kvs.exe" : "fake-kvs");
  const built = spawnSync("go", ["build", "-o", bin, "./cmd/fake-kvs"], { cwd: join(root, "streamd"), stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, CGO_ENABLED: "0" } });
  if (built.error || built.status !== 0) {
    clean();
    process.stderr.write("dev:fake: no fake KVS peer (needs Go), so cameras on the WebRTC path will not play\n");
    return Promise.resolve(null);
  }
  return new Promise((done) => {
    const kvs = spawn(bin, ["--clips", join(root, "test", "fixtures", "demo")], { stdio: ["pipe", "pipe", "inherit"] });
    const stop = () => {
      kvs.kill();
      clean();
    };
    let buffer = "";
    kvs.on("error", () => (clean(), done(null)));
    kvs.on("exit", () => (clean(), done(null)));
    kvs.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      if (!buffer.includes("\n")) return;
      try {
        const ready = JSON.parse(buffer.split("\n")[0]);
        if (ready.event === "ready" && /^ws:\/\/127\.0\.0\.1:\d+$/.test(ready.origin)) return done({ origin: ready.origin, stop });
      } catch {}
      stop();
      done(null);
    });
  });
}

/** Starts the fake KVS peer (when it can) and the fake Wyze; resolves with the fake's origin and a handle that stops both. */
async function startFake(root) {
  const peer = await startFakeKvs(root, tmpdir());
  const extra = [...(peer ? ["--signaling-origin", peer.origin] : []), "--unreachable"];
  return new Promise((resolveFake, reject) => {
    const proc = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", join(root, "test", "fake-wyze", "server.ts"), "--port", "0", "--parent-pid", String(process.pid), ...extra], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const fake = {
      kill: () => {
        proc.kill();
        peer?.stop();
      },
    };
    let buffer = "";
    const onData = (chunk) => {
      buffer += String(chunk);
      const line = buffer.split("\n")[0];
      if (!buffer.includes("\n")) return;
      proc.stdout.off("data", onData);
      try {
        const ready = JSON.parse(line);
        if (ready.event === "ready" && typeof ready.origin === "string") return resolveFake({ origin: ready.origin, fake });
      } catch {}
      fake.kill();
      reject(new Error("the fake Wyze did not start"));
    };
    proc.stdout.on("data", onData);
    proc.on("error", (err) => (fake.kill(), reject(err)));
    proc.on("exit", (code) => (peer?.stop(), reject(new Error(`the fake Wyze exited (${code})`))));
  });
}

/**
 * `--fake [command...]`. The fake starts first; the command starts only once
 * `fakePlan` accepts the fake's origin, otherwise the fake stops and this
 * rejects before anything else runs. `start` and `run` are injectable for tests.
 */
export async function fakeDev(args, { root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), env = process.env, tmp = tmpdir(), start = startFake, run = spawn } = {}) {
  const { origin, fake } = await start(root);
  let plan;
  try {
    plan = fakePlan({ origin, env, tmp });
  } catch (err) {
    fake.kill();
    throw err;
  }
  mkdirSync(plan.userDataDir, { recursive: true });
  process.stderr.write(
    `dev:fake: fake Wyze at ${origin}; sign in from Settings, Camera accounts with plain@example.com ` +
      "(password, Key ID and API Key in test/fake-wyze/fixtures.ts; totp@example.com asks for 123456)\n",
  );
  const [command, ...rest] = args.length ? args : [join(root, "node_modules", ".bin", process.platform === "win32" ? "electron-vite.cmd" : "electron-vite"), "dev"];
  const child = run(command, rest, { stdio: "inherit", env: plan.env, shell: process.platform === "win32" });
  const stop = () => fake.kill();
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => {
    stop();
    process.exit(signal === "SIGINT" ? 130 : (code ?? 1));
  });
}

function launch() {
  const refusal = fakeRefusal({ args: process.argv.slice(2), env: process.env });
  if (refusal) {
    process.stderr.write(`cam-ui-dev: ${refusal}\n`);
    process.exit(2);
  }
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
