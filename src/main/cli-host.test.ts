import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLI_CRASH_EXIT, cliExitDelay, crashLine, guardCliHost, WIN_EXIT_SETTLE_MS } from "./cli-host";

/** A guarded fake process: an EventEmitter, a stubbed dialog, captured stderr and exit. */
function guarded() {
  const proc = new EventEmitter();
  const nativeBox = vi.fn();
  const dialog = { showErrorBox: nativeBox };
  let stderr = "";
  const exit = vi.fn();
  guardCliHost({ dialog, process: proc, stderr: (t) => void (stderr += t), exit });
  return { proc, dialog, nativeBox, exit, stderr: () => stderr };
}

describe("guardCliHost", () => {
  it("prints an uncaught exception to stderr and exits non-zero, with no dialog", () => {
    const g = guarded();
    g.proc.emit("uncaughtException", new Error("boom in the cli host\n    at secret stack"));
    expect(g.nativeBox).not.toHaveBeenCalled();
    expect(g.exit).toHaveBeenCalledWith(CLI_CRASH_EXIT);
    expect(CLI_CRASH_EXIT).not.toBe(0);
    expect(g.stderr()).toBe("cam-ui: internal error: boom in the cli host\n");
  });

  it("handles an unhandled rejection the same way", () => {
    const g = guarded();
    g.proc.emit("unhandledRejection", "plain reason");
    expect(g.nativeBox).not.toHaveBeenCalled();
    expect(g.exit).toHaveBeenCalledWith(CLI_CRASH_EXIT);
    expect(g.stderr()).toContain("plain reason");
  });

  it("exits once when errors pile up", () => {
    const g = guarded();
    g.proc.emit("uncaughtException", new Error("first"));
    g.proc.emit("unhandledRejection", new Error("second"));
    expect(g.exit).toHaveBeenCalledTimes(1);
    expect(g.stderr()).not.toContain("second");
  });

  it("turns showErrorBox into a stderr line instead of a native box", () => {
    const g = guarded();
    g.dialog.showErrorBox("A JavaScript error occurred", "Error: bad\nstack line");
    expect(g.nativeBox).not.toHaveBeenCalled();
    expect(g.stderr()).toBe("cam-ui: A JavaScript error occurred: Error: bad\n");
    expect(g.exit).not.toHaveBeenCalled();
  });

  it("prints only the first message line, capped, never the error's other fields", () => {
    const err = Object.assign(new Error("short"), { token: "s=secret-token" });
    expect(crashLine(err)).toBe("short");
    expect(crashLine({ token: "x" })).toBe("unexpected error");
    expect(crashLine(new Error(""))).toBe("unexpected error");
    expect(crashLine("x".repeat(500))).toHaveLength(303);
  });
});

type Plan = { argv: string[]; env: Record<string, string | undefined>; userDataDir: string | null };
type LaunchPlan = (o: { main: string; args: string[]; env: Record<string, string>; platform: string; tmp: string }) => Plan;

async function launchPlan(): Promise<LaunchPlan> {
  const path = "../../scripts/cam-ui-dev.mjs";
  return ((await import(/* @vite-ignore */ path)) as { launchPlan: LaunchPlan }).launchPlan;
}

describe("dev launcher (scripts/cam-ui-dev.mjs)", () => {
  const env = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", ELECTRON_RUN_AS_NODE: "1", DBUS_SESSION_BUS_ADDRESS: "unix:path=/bus" };

  it("on Linux strips the display and runs ozone headless, keeping the session bus for the keychain", async () => {
    const plan = (await launchPlan())({ main: "out/main/index.js", args: ["--demo", "run", "camera.list"], env, platform: "linux", tmp: "/tmp" });
    expect(plan.env.DISPLAY).toBeUndefined();
    expect(plan.env.WAYLAND_DISPLAY).toBeUndefined();
    expect(plan.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(plan.env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/bus");
    expect(plan.argv.slice(0, 2)).toEqual(["out/main/index.js", "--cli"]);
    expect(plan.argv).toContain("--ozone-platform=headless");
    expect(plan.argv).toContain("--disable-gpu");
    expect(plan.argv.slice(-3)).toEqual(["--demo", "run", "camera.list"]);
  });

  it("uses a scratch user data dir unless one is given", async () => {
    const plan = (await launchPlan())({ main: "m", args: [], env: {}, platform: "linux", tmp: "/scratch" });
    expect(plan.argv).toContain(`--user-data-dir=${join("/scratch", "cam-ui-dev-cli")}`);
    const given = (await launchPlan())({ main: "m", args: ["--user-data-dir=/x"], env: {}, platform: "linux", tmp: "/scratch" });
    expect(given.userDataDir).toBeNull();
  });

  it("adds no Linux switches on other platforms", async () => {
    const plan = (await launchPlan())({ main: "m", args: [], env: {}, platform: "darwin", tmp: "/t" });
    expect(plan.argv).not.toContain("--ozone-platform=headless");
  });
});


describe("cliExitDelay", () => {
  it("waits out the settle time after ready on Windows", () => {
    expect(cliExitDelay("win32", 1_000, 1_000)).toBe(WIN_EXIT_SETTLE_MS);
    expect(cliExitDelay("win32", 1_000, 1_200)).toBe(WIN_EXIT_SETTLE_MS - 200);
  });

  it("does not wait once the settle time has passed", () => {
    expect(cliExitDelay("win32", 1_000, 1_000 + WIN_EXIT_SETTLE_MS)).toBe(0);
    expect(cliExitDelay("win32", 1_000, 60_000)).toBe(0);
  });

  it("never waits on macOS or Linux, or before ready", () => {
    expect(cliExitDelay("darwin", 1_000, 1_000)).toBe(0);
    expect(cliExitDelay("linux", 1_000, 1_000)).toBe(0);
    expect(cliExitDelay("win32", null, 1_000)).toBe(0);
  });
});

type Ensure = (opts: {
  root: string;
  platform: NodeJS.Platform;
  exists?: (file: string) => boolean;
  run?: (cmd: string, args: string[], opts: unknown) => { status: number | null; error?: Error };
  log?: (line: string) => void;
}) => "present" | "built" | "no-go" | "failed";

async function ensureStreamd(): Promise<Ensure> {
  const path = "../../scripts/cam-ui-dev.mjs";
  return ((await import(/* @vite-ignore */ path)) as { ensureStreamd: Ensure }).ensureStreamd;
}

describe("pnpm dev builds streamd if it is missing (cam-ui-dev.mjs --ensure-streamd)", () => {
  it("rebuilds a stale development binary for source changes but skips test-only changes", async () => {
    const root = mkdtempSync(join(tmpdir(), "cam-ui-dev-build-"));
    const run = vi.fn(() => ({ status: 0 }));
    const ensure = await ensureStreamd();
    try {
      const dir = join(root, "streamd");
      const binary = join(root, "resources", "bin", "cam-ui-streamd");
      mkdirSync(dir);
      mkdirSync(join(root, "resources", "bin"), { recursive: true });
      writeFileSync(binary, "");
      utimesSync(binary, 1, 1);
      const options = { root, platform: "linux" as const, run, log: () => {} };
      writeFileSync(join(dir, "sound_test.go"), "");
      expect(ensure(options)).toBe("present");
      const nested = join(dir, "internal", "camera");
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, "transport_test.go"), "");
      expect(ensure(options)).toBe("present");
      writeFileSync(join(nested, "transport.go"), "");
      expect(ensure(options)).toBe("built");
      utimesSync(join(nested, "transport.go"), 1, 1);
      writeFileSync(join(dir, "sound.go"), "");
      expect(ensure(options)).toBe("built");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does nothing when the binary is there", async () => {
    const run = vi.fn();
    expect((await ensureStreamd())({ root: "/src", platform: "linux", exists: () => true, run, log: () => {} })).toBe("present");
    expect(run).not.toHaveBeenCalled();
  });

  it("builds it with pnpm streamd's script when Go is there", async () => {
    const run = vi.fn(() => ({ status: 0 }));
    const exists = vi.fn(() => false);
    expect((await ensureStreamd())({ root: "/src", platform: "win32", exists, run, log: () => {} })).toBe("built");
    expect(exists).toHaveBeenCalledWith(join("/src", "resources", "bin", "cam-ui-streamd.exe"));
    expect(run).toHaveBeenLastCalledWith(process.execPath, [join("/src", "scripts", "streamd.mjs"), "build"], expect.anything());
  });

  it("says so and carries on without Go or when the build fails", async () => {
    const log = vi.fn();
    const noGo = vi.fn(() => ({ status: null, error: new Error("ENOENT") }));
    expect((await ensureStreamd())({ root: "/src", platform: "linux", exists: () => false, run: noGo, log })).toBe("no-go");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("simulated"));
    const failing = vi.fn((cmd: string) => ({ status: cmd === "go" ? 0 : 1 }));
    expect((await ensureStreamd())({ root: "/src", platform: "linux", exists: () => false, run: failing, log })).toBe("failed");
  });
});
