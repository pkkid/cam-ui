import { EventEmitter } from "node:events";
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
