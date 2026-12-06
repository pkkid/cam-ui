/**
 * The Camera view end to end on the fake Wyze (docs/testing.md#camera-view-on-the-fake):
 * runs scripts/e2e-smoke.mjs `--fake --camera`, which signs in as
 * signin-fake.test.ts does, then opens Den from the wall, turns its motion
 * detection on and checks the fake's properties changed, takes a snapshot
 * into a temp folder, restarts it through the confirm and checks the fake
 * took the restart and the tile plays again, and pans the Pan camera
 * (Nursery): Pan right lights while held and no step fails, and a goto
 * answers ok, since its demo
 * clip keeps ptz=true and the stream server moves its demo position.
 *
 * Once more it must fail, with the control, the confirm and the snapshot
 * each broken: the fake refuses every write, the confirm is answered
 * Cancel, and the snapshot folder is a file.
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
/** Two Wyze writes can wait for the client's budget (about a minute) after sign-in. */
const RUN_MS = 300_000;

type Camera = {
  opened?: boolean;
  control?: { was: string; before: Record<string, string>; after: Record<string, string>; shownOn: boolean };
  snapshot?: { toast: { kind: string; title: string; detail: string } | null; files: number; picture: boolean; inFolder: boolean };
  restart?: { confirmTitle?: string; beforeConfirm?: number; took?: boolean };
  tileBack?: boolean;
  ptz?: { camera: string | null; click?: string | null; answer?: string | null; goto?: string };
};

type Result = { ok: boolean; signedIn?: boolean; signedOut?: boolean; frames?: number; camera?: Camera; problems: string[] };

function smoke(args: string[]): Promise<{ code: number | null; result: Result; output: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--json", "--fake", "--camera", ...args], { stdio: ["ignore", "pipe", "pipe"] });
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

describe.skipIf(!enabled || process.platform !== "linux")("the Camera view end to end on the fake Wyze", () => {
  it("opens a camera, changes a control, snapshots, restarts through the confirm and pans", { timeout: RUN_MS }, async () => {
    // Builds out/ and the binary when they are stale.
    const { code, result, output } = await smoke([]);
    expect(result.problems, output).toEqual([]);
    expect(code).toBe(0);
    expect(result.signedIn).toBe(true);
    const cam = result.camera;
    expect(cam?.opened).toBe(true);
    // Motion detection was off on the fake, and both of its ids are on now; the switch shows it.
    expect(cam?.control).toMatchObject({ was: "false", before: { P1047: "0", P1001: "0" }, after: { P1047: "1", P1001: "1" }, shownOn: true });
    // One picture in the temp folder, where the toast says.
    expect(cam?.snapshot).toMatchObject({ toast: { kind: "success", title: "Saved snapshot" }, files: 1, picture: true, inFolder: true });
    // The confirm named the camera, nothing restarted before it was answered, then the fake took it.
    expect(cam?.restart).toEqual({ confirmTitle: "Restart Den?", beforeConfirm: 0, took: true });
    expect(cam?.tileBack).toBe(true);
    // The stream server panned the Pan camera's demo position: no failure, and a goto answered ok.
    expect(cam?.ptz).toEqual({ camera: "Nursery", click: "held", answer: null, goto: "ok" });
    expect(result.signedOut).toBe(true);
  });

  it("fails when the control, the confirm and the snapshot break", { timeout: RUN_MS }, async () => {
    const { code, result } = await smoke(["--no-build", "--break-control", "--break-confirm", "--break-snapshot"]);
    expect(code).toBe(1);
    const problems = result.problems.join("\n");
    expect(problems).toMatch(/control: the fake's motion detection on Den did not change/);
    expect(problems).toMatch(/restart: the fake never took a restart for Den/);
    expect(problems).toMatch(/snapshot: no snapshot was saved; the page says "Couldn't take a snapshot of Den/);
    // Each break shows only in its own check.
    expect(result.problems.filter((p) => !/^(control|restart|snapshot): /.test(p))).toEqual([]);
    expect(result.camera?.restart?.beforeConfirm).toBe(0);
    expect(result.camera?.tileBack).toBe(true);
    expect(result.camera?.ptz).toMatchObject({ click: "held", answer: null, goto: "ok" });
  });
});
