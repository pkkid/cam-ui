/**
 * The "main and streamd together" layer (docs/testing.md#layers): runs
 * scripts/e2e-smoke.mjs against the real app and `cam-ui-streamd`, then
 * twice more against staged copies of the app that must fail it: one with
 * no stream server binary, and one whose stream server is live but sends no
 * pictures (clips cut down to their SPS and PPS).
 *
 * Slow (three app starts) and needs Go and a built app, so it runs only as
 * `pnpm test:e2e`, never in `pnpm test` or `pnpm check`.
 * Linux only: on macOS closing the window does not quit the app.
 */

import { spawn } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/e2e-smoke.mjs");
const CLIPS = join(ROOT, "test/fixtures/demo");
const STREAMD = join(ROOT, "resources/bin/cam-ui-streamd");
/** Only under `pnpm test:e2e` (or CAM_UI_E2E=1); plain `pnpm test` skips this file. */
const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";

type Result = { ok: boolean; frames?: number; via?: string; connected?: boolean; streamd?: number[]; streamdExited?: boolean | null; problems: string[] };

/** Runs the smoke script and returns its JSON result line and exit code. */
function smoke(args: string[]): Promise<{ code: number | null; result: Result; output: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [SCRIPT, "--json", ...args], { stdio: ["ignore", "pipe", "pipe"] });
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

/**
 * A copy of the built app with its own resources/bin: Electron resolves the
 * main script's real path, and main looks for the binary two folders up.
 */
function stageApp(dir: string): string {
  const root = join(dir, "app");
  mkdirSync(join(root, "resources/bin"), { recursive: true });
  cpSync(join(ROOT, "out"), join(root, "out"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(root, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"), "dir");
  return root;
}

/**
 * The first access unit's parameter sets (AUD, SPS, PPS) and nothing else:
 * streamd accepts it as a clip and goes live, but no picture is ever sent.
 */
function parameterSetsOnly(clip: Buffer): Buffer {
  for (let i = 0; i + 3 < clip.length; i++) {
    if (clip[i] === 0 && clip[i + 1] === 0 && clip[i + 2] === 1) {
      const type = (clip[i + 3] ?? 0) & 0x1f;
      if (type === 1 || type === 5) return clip.subarray(0, i > 0 && clip[i - 1] === 0 ? i - 1 : i);
      i += 2;
    }
  }
  throw new Error("clip has no slice");
}

describe.skipIf(!enabled || process.platform !== "linux")("app and streamd together", () => {
  let scratch: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), "cam-ui-M2.9-e2e-test-"));
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("plays decoded frames on the wall and stops streamd on quit", async () => {
    // Builds out/ and the binary when they are stale.
    const { code, result, output } = await smoke([]);
    expect(result.problems, output).toEqual([]);
    expect(code).toBe(0);
    expect(result.frames).toBeGreaterThanOrEqual(10);
    expect(result.streamd?.length).toBeGreaterThan(0);
    expect(result.streamdExited).toBe(true);
  });

  it("fails when streamd is missing", async () => {
    const root = stageApp(join(scratch, "missing"));
    const { code, result } = await smoke(["--root", root, "--timeout", "5000"]);
    expect(code).toBe(1);
    expect(result.frames ?? 0).toBe(0);
    expect(result.problems.join("\n")).toMatch(/no cam-ui-streamd process/);
  });

  it("fails when streamd sends no frames", async () => {
    const dir = join(scratch, "frameless");
    const root = stageApp(dir);
    const clips = join(dir, "clips");
    mkdirSync(clips);
    for (const name of readdirSync(CLIPS).filter((f) => f.endsWith(".h264"))) {
      writeFileSync(join(clips, name), parameterSetsOnly(readFileSync(join(CLIPS, name))));
    }
    // The real binary, told to play the cut-down clips.
    const bin = join(root, "resources/bin/cam-ui-streamd");
    writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(STREAMD)} "$@" --clips ${JSON.stringify(clips)}\n`);
    chmodSync(bin, 0o755);
    const { code, result } = await smoke(["--root", root, "--timeout", "5000"]);
    expect(code).toBe(1);
    // streamd ran, went live and the player connected, and still nothing decoded.
    expect(result.streamd?.length).toBeGreaterThan(0);
    expect(result.connected).toBe(true);
    expect(result.frames ?? 0).toBe(0);
    expect(result.problems.join("\n")).toMatch(/decoded 0 frame/);
    expect(result.problems.join("\n")).not.toMatch(/stream\.connect|no camera is live/);
  });
});
