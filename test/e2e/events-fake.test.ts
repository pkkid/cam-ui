/**
 * Events end to end on the fake Wyze (docs/testing.md#events-on-the-fake):
 * runs scripts/e2e-smoke.mjs `--fake --events`, which signs in as
 * signin-fake.test.ts does (with Events last seen a day ago), then checks
 * the topbar counts the fake's events unseen, opens Events from it and sees
 * every event under its own day (Today and Yesterday) with decoded thumbnails and the count
 * cleared, filters to one camera, selects an event and sees its clip play
 * (decoded frames and time moving), saves the clip into a temp folder (the
 * fake's MP4, mode 600), then opens the camera and follows a today strip
 * thumbnail back to its event.
 *
 * It must fail when the list, the player or Save clip breaks: the fake
 * refuses every event list; the fake's clip is not decodable; the clip
 * folder is a file. The list run is its own (nothing after the list can
 * run without it).
 *
 * Slow and needs Go and a built app, so it runs only as `pnpm test:e2e`.
 * Linux only, as streamd-smoke.test.ts.
 */

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/e2e-smoke.mjs");
const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";
/** Media and the clip wait on the Wyze client's budget (about 30 requests a minute). */
const RUN_MS = 300_000;

type Events = {
  listed?: number;
  unseenBefore?: number;
  unseenAfter?: number;
  rows?: number;
  groups?: string[];
  allInTheirDay?: boolean;
  thumbnails?: number;
  filter?: { camera: string; rows: number | null };
  selected?: boolean;
  player?: { src: boolean; width: number; frames: number; time: number; later?: number | null; error: string | null } | null;
  save?: { toast: { kind: string; title: string; detail: string } | null; files: number; sameBytes: boolean; mode: string | null; inFolder: boolean };
  today?: { event: boolean; hash: boolean; onlyCamera: boolean };
};

type Result = { ok: boolean; signedIn?: boolean; signedOut?: boolean; frames?: number; events?: Events; problems: string[] };

function smoke(args: string[]): Promise<{ code: number | null; result: Result; output: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--json", "--fake", "--events", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", reject);
    // "close", not "exit": the result line may still be in the pipe when the process exits.
    child.on("close", (code) => {
      const line = output.trim().split("\n").reverse().find((l) => l.startsWith("{"));
      if (!line) return reject(new Error(`No result from the smoke script:\n${output}`));
      done({ code, result: JSON.parse(line) as Result, output });
    });
  });
}

describe.skipIf(!enabled || process.platform !== "linux")("Events end to end on the fake Wyze", () => {
  it("counts unseen, lists by day, filters, plays a clip, saves it and follows the today strip", { timeout: RUN_MS }, async () => {
    // Builds out/ and the binary when they are stale.
    const { code, result, output } = await smoke([]);
    expect(result.problems, output).toEqual([]);
    expect(code).toBe(0);
    expect(result.signedIn).toBe(true);
    const ev = result.events;
    // Unseen before, none once Events opened.
    expect(ev?.unseenBefore).toBeGreaterThan(0);
    expect(ev?.unseenAfter).toBe(0);
    // Every event the engine lists is a row under its own day, its thumbnail decoded.
    expect(ev?.listed).toBeGreaterThan(0);
    expect(ev?.rows).toBe(ev?.listed);
    expect(ev?.allInTheirDay).toBe(true);
    // The app's midnight falls between each camera's events (a time zone for the run), so both days show.
    expect(ev?.groups).toEqual(["Today", "Yesterday"]);
    expect(ev?.thumbnails).toBe(ev?.rows);
    // One camera's three events.
    expect(ev?.filter?.rows).toBe(3);
    // Decoded frames: a picture size, frames counted, time moving.
    expect(ev?.selected).toBe(true);
    expect(ev?.player?.width).toBeGreaterThan(0);
    expect(ev?.player?.frames).toBeGreaterThanOrEqual(5);
    expect(ev?.player?.time).toBeGreaterThan(0.5);
    expect(ev?.player?.src).toBe(true);
    expect(ev?.player?.later).toBeGreaterThan(ev?.player?.time ?? Number.POSITIVE_INFINITY);
    // The fake's MP4, alone in the temp folder where the toast says, readable only by you.
    expect(ev?.save).toMatchObject({ toast: { kind: "success", title: "Saved clip" }, files: 1, sameBytes: true, mode: "600", inFolder: true });
    expect(ev?.today).toEqual({ event: true, hash: true, onlyCamera: true });
    expect(result.signedOut).toBe(true);
  });

  it("fails when the player and Save clip break", { timeout: RUN_MS }, async () => {
    const { code, result } = await smoke(["--no-build", "--break-player", "--break-save"]);
    expect(code).toBe(1);
    const problems = result.problems.join("\n");
    expect(problems).toMatch(/player: the clip decoded no frames/);
    expect(problems).toMatch(/save: no clip was saved; the page says "Couldn't save the clip/);
    // Each break shows only in its own check.
    expect(result.problems.filter((p) => !/^(player|save): /.test(p))).toEqual([]);
    expect(result.events?.today).toEqual({ event: true, hash: true, onlyCamera: true });
  });

  it("fails when the list breaks", { timeout: RUN_MS }, async () => {
    const { code, result } = await smoke(["--no-build", "--break-list"]);
    expect(code).toBe(1);
    expect(result.problems.join("\n")).toMatch(/list: Events listed no event/);
    // With no list there is nothing to count, filter, select or save: only those two fail.
    expect(result.problems.filter((p) => !/^(unseen|list): /.test(p))).toEqual([]);
  });
});
