/**
 * Stream paths end to end on the fake Wyze (docs/testing.md#paths-on-the-fake):
 * runs scripts/e2e-smoke.mjs `--fake --paths`, which starts the fake KVS
 * peer (streamd/cmd/fake-kvs) and the fake Wyze with Kitchen unreachable
 * on TUTK, signs in as signin-fake.test.ts does, then:
 *
 * - pins Kitchen to TUTK and checks it stays there (reason override)
 *   through five failed tries;
 * - clears the pin and checks it stays on TUTK after one failed try and
 *   moves to WebRTC on the second, reason fallback (session.ts
 *   FALLBACK_AFTER);
 * - checks its wall tile decodes frames from the fake KVS peer (route lan),
 *   the tile badge says Cloud and the Camera view's Details show the path
 *   and why.
 *
 * Once more it must fail, with signaling broken (the fake KVS peer takes
 * the websocket and never answers): only the play check fails. Breaking the
 * fallback count or the reason was shown by hand (the PR for M6.12).
 *
 * Slow (the window backs off between retries) and needs Go and a
 * built app, so it runs only as `pnpm test:e2e`. Linux only, as
 * streamd-smoke.test.ts.
 */

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/e2e-smoke.mjs");
const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";
/** About three minutes a run; automatic retries include backoff. */
const RUN_MS = 480_000;

type Brief = { state: string; path: string | null; reason: string | null; route: string | null; error: string | null };

type Paths = {
  offered?: string[];
  first?: Partial<Brief> & { failed: boolean };
  pinned?: Partial<Brief> & { failures: number };
  fallback?: Partial<Brief> & { failures: number; movedAfter: number | null };
  play?: Partial<Brief> & { frames?: number; redials?: number; sameStream?: boolean; resumeMs?: number };
  restored?: Partial<Brief>;
  shown?: { badge?: string | null; path?: string | null; why?: string | null };
};

type Result = { ok: boolean; signedIn?: boolean; signedOut?: boolean; frames?: number; paths?: Paths; problems: string[] };

function smoke(args: string[]): Promise<{ code: number | null; result: Result; output: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--json", "--fake", "--paths", ...args], { stdio: ["ignore", "pipe", "pipe"] });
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

describe.skipIf(!enabled || process.platform !== "linux")("stream paths end to end on the fake Wyze", () => {
  it("keeps a pinned camera on TUTK, falls back on the second failure, and plays over the fake KVS peer", { timeout: RUN_MS }, async () => {
    // Builds out/ and the binary when they are stale.
    const { code, result, output } = await smoke([]);
    expect(result.problems, output).toEqual([]);
    expect(code).toBe(0);
    expect(result.signedIn).toBe(true);
    const p = result.paths;
    expect(p?.offered).toContain("webrtc");
    // The unreachable camera's first dial failed on TUTK, the engine's stale-IP check ran on it.
    expect(p?.first).toMatchObject({ failed: true, path: "tutk", reason: "model", error: "stale_ip" });
    // Pinned: five failures and still on TUTK.
    expect(p?.pinned).toMatchObject({ failures: 5, path: "tutk", reason: "override" });
    // Not pinned: moved on exactly the second failure, with the reason.
    expect(p?.fallback).toMatchObject({ movedAfter: 2, path: "webrtc", reason: "fallback" });
    // Played from the fake KVS peer.
    expect(p?.play).toMatchObject({ state: "live", path: "webrtc", reason: "fallback", route: "lan" });
    expect(p?.play?.frames).toBeGreaterThanOrEqual(10);
    expect(p?.play).toMatchObject({ sameStream: true, redials: 0 });
    expect(p?.play?.resumeMs).toBeLessThan(5000);
    expect(p?.restored).toMatchObject({ state: "live", path: "tutk", reason: "model" });
    // The window says so.
    expect(p?.shown?.badge).toMatch(/^(HD|SD) · Cloud$/);
    expect(p?.shown?.path).toBe("Wyze cloud, LAN");
    expect(p?.shown?.why).toMatch(/^Switched to Wyze cloud after 2 failed LAN tries/);
    expect(result.signedOut).toBe(true);
  });

  it("fails when signaling breaks", { timeout: RUN_MS }, async () => {
    const { code, result } = await smoke(["--no-build", "--break-signaling"]);
    expect(code).toBe(1);
    expect(result.problems.join("\n")).toMatch(/signaling: Kitchen's tile did not play on the WebRTC path/);
    // Only the play check fails: the pin and the fallback do not need signaling.
    expect(result.problems.filter((p) => !p.startsWith("signaling: "))).toEqual([]);
    expect(result.paths?.pinned).toMatchObject({ failures: 5, path: "tutk", reason: "override" });
    expect(result.paths?.fallback).toMatchObject({ movedAfter: 2, path: "webrtc", reason: "fallback" });
  });
});
