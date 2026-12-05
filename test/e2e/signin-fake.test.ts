/**
 * Sign-in end to end on the fake Wyze (docs/testing.md#sign-in-on-the-fake):
 * runs scripts/e2e-smoke.mjs `--fake`, which starts the fake Wyze and the
 * built app headless in live mode against it, signs in from Settings,
 * Camera accounts with an account that asks for a code, waits for Cameras
 * found, checks a wall tile decodes frames, signs out and checks the stream
 * server process exited (and none starts on the signed-out wall) and the
 * brand's secrets section is gone, then quits.
 *
 * Twice more it must fail: with the fake answering 500 to every sign-in,
 * and with a staged copy of the app that has no stream server binary.
 *
 * Slow and needs Go and a built app, so it runs only as `pnpm test:e2e`.
 * Linux only, as streamd-smoke.test.ts.
 */

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/e2e-smoke.mjs");
const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";

type Result = {
  ok: boolean;
  mode?: string;
  found?: number;
  signedIn?: boolean;
  signedOut?: boolean;
  storage?: "keychain" | "memory" | null;
  brand?: string | null;
  frames?: number;
  sectionsSignedIn?: string[] | null;
  sectionsSignedOut?: string[] | null;
  streamdCamerasSignedIn?: number | null;
  streamdExitedOnSignOut?: boolean;
  streamdAfterSignOut?: number[];
  videosAfterSignOut?: number;
  streamd?: number[];
  streamdExited?: boolean | null;
  problems: string[];
};

function smoke(args: string[]): Promise<{ code: number | null; result: Result; output: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--json", "--fake", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", reject);
    child.on("exit", (code) => {
      const line = output.trim().split("\n").reverse().find((l) => l.startsWith("{"));
      if (!line) return reject(new Error(`No result from the smoke script:\n${output}`));
      done({ code, result: JSON.parse(line) as Result, output });
    });
  });
}

/** A copy of the built app with an empty resources/bin (as streamd-smoke.test.ts). */
function stageApp(dir: string): string {
  const root = join(dir, "app");
  mkdirSync(join(root, "resources/bin"), { recursive: true });
  cpSync(join(ROOT, "out"), join(root, "out"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(root, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"), "dir");
  return root;
}

describe.skipIf(!enabled || process.platform !== "linux")("sign-in end to end on the fake Wyze", () => {
  let scratch: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), "cam-ui-M3.12-e2e-test-"));
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("signs in with a code, plays the wall, signs out and stops serving", async () => {
    // Builds out/ and the binary when they are stale.
    const { code, result, output } = await smoke([]);
    expect(result.problems, output).toEqual([]);
    expect(code).toBe(0);
    expect(result.mode).toBe("fake");
    expect(result.signedIn).toBe(true);
    expect(result.found).toBeGreaterThan(0);
    expect(result.frames).toBeGreaterThanOrEqual(10);
    expect(result.signedOut).toBe(true);
    // streamd's own camera count (its log), not stream.status, which hides cameras the account dropped.
    expect(result.streamdCamerasSignedIn).toBeGreaterThan(0);
    // The last account signed out: the process is gone, and the signed-out wall starts none.
    expect(result.streamdExitedOnSignOut).toBe(true);
    expect(result.streamdAfterSignOut).toEqual([]);
    expect(result.videosAfterSignOut).toBe(0);
    // With a keychain the section exists while signed in; without one nothing is written.
    if (result.storage === "keychain") expect(result.sectionsSignedIn).toContain(result.brand);
    else expect(result.sectionsSignedIn).toBeNull();
    expect(result.sectionsSignedOut ?? []).not.toContain(result.brand);
    expect(result.streamd?.length).toBeGreaterThan(0);
    expect(result.streamdExited).toBe(true);
  });

  it("fails when sign-in breaks", async () => {
    const { code, result } = await smoke(["--no-build", "--break-signin", "--timeout", "5000"]);
    expect(code).toBe(1);
    expect(result.signedIn).toBeUndefined();
    expect(result.frames ?? 0).toBe(0);
    expect(result.problems.join("\n")).toMatch(/sign-in failed/);
  });

  it("fails when streaming breaks (no stream server)", async () => {
    const root = stageApp(join(scratch, "missing"));
    const { code, result } = await smoke(["--root", root, "--timeout", "5000"]);
    expect(code).toBe(1);
    // Sign-in itself worked; only the video did not.
    expect(result.signedIn).toBe(true);
    expect(result.frames ?? 0).toBe(0);
    expect(result.problems.join("\n")).toMatch(/decoded 0 frame/);
  });
});
