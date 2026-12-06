/**
 * The fake's events are dated once, from its start time: its clock keeps
 * running, yet every list answers the same events, so the ids Cam UI builds
 * from them (which hold the event time) stay valid for the fake's life and a
 * clip from an earlier list can still be saved.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { BrandSecrets } from "../../src/core/backend";
import { createWyzeBackend } from "../../src/core/brands/wyze/backend";
import { hashPassword, WyzeClient } from "../../src/core/brands/wyze/client";
import { createEngine, memorySettings } from "../../src/core/engine";
import type * as M from "../../src/core/model";
import { FAKE_MEDIA, PLAIN } from "./fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "./server";

let wyze: FakeWyze | null = null;
let dir: string | null = null;
afterEach(async () => {
  await wyze?.close();
  wyze = null;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

describe("fake Wyze events", () => {
  it("keeps the same ids across lists while its clock runs, so an earlier list's clip saves", async () => {
    // One running clock for the fake, the client and the engine; each read moves it on a minute.
    let now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const clock = () => (now += 60_000);
    const fake = await startFakeWyze({ clock });
    wyze = fake;
    const r = await new WyzeClient({ hosts: fake.hosts, clock, retryBackoffMs: [0, 0] }).auth<{ access_token: string; refresh_token: string }>({
      path: PATHS.login,
      body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
      apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
    });
    let data: Record<string, unknown> | null = { idKey: "f".repeat(64), tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } };
    const secrets: BrandSecrets = {
      load: async () => data,
      save: async (d) => ((data = structuredClone(d)), "keychain"),
      clear: async () => void (data = null),
      storage: async () => "keychain",
    };
    const backend = createWyzeBackend({ secrets, hosts: fake.hosts, clock, retryBackoffMs: [0, 0] });
    dir = await mkdtemp(path.join(tmpdir(), "cam-ui-M5.11-fix-"));
    const engine = createEngine({ backends: [backend], settings: memorySettings({ snapshotDir: dir }), surface: "ui", clock });
    const run = async <R>(cmd: string, params?: unknown): Promise<R> => {
      const res = await engine.execute<R>(cmd, params);
      if (!res.ok) throw new Error(`${cmd}: ${res.error.code}: ${res.error.message}`);
      return res.result;
    };

    const first = await run<M.EventView[]>("event.list");
    expect(first.length).toBeGreaterThan(0);
    now += 10 * 60_000;
    const second = await run<M.EventView[]>("event.list");
    expect(second.map((e) => e.id)).toEqual(first.map((e) => e.id));

    now += 10 * 60_000;
    const withClip = first.find((e) => e.hasClip) as M.EventView;
    const saved = await run<M.SavedClip>("event.clip.save", { event: withClip.id });
    expect(saved.path.startsWith(dir)).toBe(true);
    expect([...(await readFile(saved.path))]).toEqual([...FAKE_MEDIA.mp4]);
  });
});
