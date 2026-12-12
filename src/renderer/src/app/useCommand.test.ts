/**
 * The renderer's data path (useCommand.ts), ported from Mesh UI's
 * useCommand and refresh tests: `execute` never throws, a write makes its
 * related reads stale, and the topbar Refresh (`refreshAll`) refetches every
 * mounted query once, past the engine cache. Runs over a real engine on the
 * demo backend, behind a stubbed `window.cam`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { demoEngine } from "../../../core/commands/testkit";
import type { ExecuteOptions } from "../../../core/engine";
import { defineCommand } from "../../../core/spec";
import { affectedBy, engineConnected, execute, followHostEvents, isRefreshing, isUpdating, mountQuery, refreshAll, resetRegistry } from "./useCommand";

function setup() {
  const runs: Record<string, number> = {};
  const count = (id: string) => (runs[id] = (runs[id] ?? 0) + 1);
  let release: (() => void) | null = null;
  let hold = false;
  const read = (id: string) => async () => {
    if (hold) await new Promise<void>((r) => (release = r));
    return { id, n: count(id) };
  };
  const engine = demoEngine({
    commands: [
      defineCommand({ id: "rf.cameras", label: "Cameras", params: z.object({}), effect: "query", scope: "app", topic: "cameras", run: read("rf.cameras") }),
      defineCommand({ id: "rf.events", label: "Events", params: z.object({ q: z.string().optional() }), effect: "query", scope: "app", topic: "events", run: read("rf.events") }),
      defineCommand({ id: "rf.hidden", label: "Hidden", params: z.object({}), effect: "query", scope: "app", topic: "account", run: read("rf.hidden") }),
    ],
  });
  const sent: { id: string; options?: ExecuteOptions }[] = [];
  vi.stubGlobal("window", {
    cam: {
      execute: (id: string, params?: unknown, options?: ExecuteOptions) => {
        sent.push({ id, options });
        return engine.execute(id, params, options);
      },
      commands: async () => engine.commands(),
    },
  });
  resetRegistry();
  return {
    engine,
    runs,
    sent,
    holdReads: () => (hold = true),
    releaseRead: () => {
      hold = false;
      release?.();
    },
  };
}

const offs: Array<() => void> = [];
afterEach(() => {
  offs.splice(0).forEach((off) => off());
  vi.unstubAllGlobals();
});

describe("execute", () => {
  it("answers network_error from the stub when there is no bridge", async () => {
    vi.stubGlobal("window", {});
    expect(engineConnected()).toBe(false);
    expect(await execute("camera.list")).toMatchObject({ ok: false, error: { code: "network_error" } });
  });

  it("never throws when the bridge does", async () => {
    vi.stubGlobal("window", { cam: { execute: () => Promise.reject(new Error("IPC closed")), commands: async () => [] } });
    expect(await execute("camera.list")).toEqual({ ok: false, error: { code: "network_error", message: "IPC closed" } });
  });

  it("passes the engine's errors through as they are", async () => {
    setup();
    expect(engineConnected()).toBe(true);
    expect(await execute("nope.nothing")).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  });
});

describe("affectedBy", () => {
  it("refreshes a camera write's stream status and events", () => {
    expect(affectedBy("camera.night_vision.set")).toEqual(["camera.", "stream.", "event."]);
  });

  it("refreshes the camera list after a local app change (names, groups, order)", () => {
    expect(affectedBy("app.cameras.set")).toEqual(["app.", "camera.", "event."]);
    expect(affectedBy("stream.quality.set")).toEqual(["stream.", "camera."]);
  });

  it("refreshes everything after a sign-in or sign-out", () => {
    expect(affectedBy("auth.logout")).toBeUndefined();
  });
});

describe("session changes", () => {
  it("replaces a blocked account request at sign-out and ignores its late reply", async () => {
    let changed!: () => void;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const read = vi.fn().mockImplementationOnce(async () => {
      await pending;
      return { ok: true, result: [{ signedIn: true }] };
    }).mockResolvedValue({ ok: true, result: [{ signedIn: false }] });
    vi.stubGlobal("window", { cam: {
      commands: async () => [],
      execute: read,
      on(listener: (event: unknown) => void) {
        changed = () => listener({ type: "session.changed", state: "signed_out", brand: "demo", storage: "memory" });
        return () => {};
      },
    } });
    offs.push(followHostEvents(), mountQuery("account.get", undefined));
    const first = refreshAll();
    try {
      expect(read).toHaveBeenCalledTimes(1);
      changed();
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await first;
    }
    expect(isUpdating()).toBe(false);
  });
});

describe("refreshAll", () => {
  it("refetches each mounted query once with fresh: true, past the engine cache", async () => {
    const t = setup();
    // Two readers of the same query (the view and the topbar) and one other query are mounted.
    offs.push(mountQuery("rf.cameras", undefined), mountQuery("rf.cameras", {}), mountQuery("rf.events", { q: "a" }));
    // Warm the engine cache the way view loads do; rf.hidden is cached but no longer on screen.
    await t.engine.execute("rf.cameras");
    await t.engine.execute("rf.events", { q: "a" });
    await t.engine.execute("rf.hidden");
    // A plain read now would be the cached answer.
    await t.engine.execute("rf.cameras");
    expect(t.runs).toEqual({ "rf.cameras": 1, "rf.events": 1, "rf.hidden": 1 });

    await refreshAll();
    expect(t.runs).toEqual({ "rf.cameras": 2, "rf.events": 2, "rf.hidden": 1 });
    expect(t.sent.map((s) => s.id).sort()).toEqual(["rf.cameras", "rf.events"]);
    expect(t.sent.every((s) => s.options?.fresh === true)).toBe(true);
    expect(isRefreshing()).toBe(false);
  });

  it("skips queries whose only readers are disabled, and unmounted ones", async () => {
    const t = setup();
    const off = mountQuery("rf.events", {});
    off();
    offs.push(mountQuery("rf.cameras", undefined));
    await refreshAll();
    expect(t.sent.map((s) => s.id)).toEqual(["rf.cameras"]);
  });

  it("ignores calls while a refresh runs: same promise, no extra requests", async () => {
    const t = setup();
    offs.push(mountQuery("rf.cameras", undefined));
    t.holdReads();
    const first = refreshAll();
    expect(isRefreshing()).toBe(true);
    const second = refreshAll();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    t.releaseRead();
    await first;
    expect(t.runs["rf.cameras"]).toBe(1);
    expect(t.sent).toHaveLength(1);
    expect(isRefreshing()).toBe(false);
    await refreshAll();
    expect(t.runs["rf.cameras"]).toBe(2);
  });

  it("keeps errors on each query (the view's own error states) and finishes", async () => {
    const t = setup();
    offs.push(mountQuery("rf.unknown", undefined));
    await refreshAll();
    expect(t.sent).toEqual([{ id: "rf.unknown", options: { fresh: true } }]);
    expect(isRefreshing()).toBe(false);
  });
});

describe("isUpdating (the topbar's background refresh cue)", () => {
  it("stays off for a first load and is on while a query refetches with data on screen", async () => {
    const t = setup();
    offs.push(mountQuery("rf.events", { q: "upd" }));
    t.holdReads();
    const first = refreshAll();
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    expect(isUpdating()).toBe(false);
    t.releaseRead();
    await first;
    t.holdReads();
    const second = refreshAll();
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    expect(isUpdating()).toBe(true);
    t.releaseRead();
    await second;
    expect(isUpdating()).toBe(false);
  });
});
