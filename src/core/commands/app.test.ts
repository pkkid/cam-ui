import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditList } from "../audit";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createEngine, DEFAULT_SETTINGS, memorySettings } from "../engine";
import type { AppInfo, AppSettings, CameraView, EventView, HostEvent } from "../model";
import type { ScenarioResult } from "./demo";
import { demoEngine, run, runErr, runOk } from "./testkit";

describe("app.settings.get", () => {
  it("returns the defaults", async () => {
    expect(await runOk<AppSettings>("app.settings.get")).toEqual(DEFAULT_SETTINGS);
  });

  it("answers bad_params for any param", async () => {
    expect((await runErr("app.settings.get", { x: 1 })).code).toBe("bad_params");
  });
});

describe("app.info", () => {
  it("returns the version, platform and demo flag, and no path", async () => {
    const info = await runOk<AppInfo>("app.info");
    expect(info).toMatchObject({ demo: true, os: process.platform, arch: process.arch });
    expect(typeof info.version).toBe("string");
    expect(Object.keys(info).sort()).toEqual(["arch", "demo", "electron", "install", "os", "update", "version"]);
  });

  it("answers bad_params for any param", async () => {
    expect((await runErr("app.info", { x: 1 })).code).toBe("bad_params");
  });
});

describe("app.cameras.order", () => {
  it("swaps positions in one update and rejects the whole batch on an invalid camera or duplicate", async () => {
    const engine = demoEngine();
    const list = () => runOk<CameraView[]>("camera.list", {}, engine);
    const positions = (await list()).reverse().map(({ id }, order) => ({ camera: id, order }));
    const expected = positions.map(p => p.camera);
    await runOk("app.cameras.order", { positions }, engine);
    for (const bad of [[], [positions[0], positions[0]], [{ camera: expected[0], order: 4 }, { camera: "absent", order: 2 }]]) {
      expect((await runErr("app.cameras.order", { positions: bad }, engine)).code).toBe("bad_params");
    }
    expect((await list()).map(c => c.id)).toEqual(expected);
  });
});

describe("app.cameras.set", () => {
  it("preserves playback, group, visibility and order through local name and group edits", async () => {
    const camera = DEMO_IDS.driveway;
    const wall = { hidden: true, order: 0, group: "Outside" };
    const engine = demoEngine({ settings: { groups: ["Outside"], cameras: { [camera]: wall } } });
    await runOk("stream.quality.set", { camera, quality: "sd" }, engine);
    await runOk("stream.path.set", { camera, path: "tutk" }, engine);
    const prefs = async () => (await runOk<AppSettings>("app.settings.get", {}, engine)).cameras[camera];
    const saved = { ...wall, quality: "sd", path: "tutk" };
    await runOk("app.cameras.set", { camera, name: "Gate" }, engine);
    expect(await prefs()).toEqual({ ...saved, name: "Gate" });
    await runOk("app.cameras.set", { camera, name: null }, engine);
    expect(await prefs()).toEqual(saved);
    await runOk("app.groups.set", { groups: ["outside"] }, engine);
    expect(await prefs()).toEqual({ ...saved, group: "outside" });
  });

  it("hides, groups, orders and names a camera locally", async () => {
    const engine = demoEngine({ settings: { groups: ["Inside"] } });
    const view = await runOk<CameraView>("app.cameras.set", { camera: "Nursery", hidden: true, group: "inside", order: 2, name: " Baby " }, engine);
    expect(view).toMatchObject({ id: DEMO_IDS.nursery, name: "Nursery", displayName: "Baby", localName: "Baby", hidden: true, group: "Inside", order: 2 });
    const settings = await runOk<AppSettings>("app.settings.get", {}, engine);
    expect(settings.cameras[DEMO_IDS.nursery]).toEqual({ hidden: true, group: "Inside", order: 2, name: "Baby" });
    // The local name resolves as a Ref, and camera.list sees the change at once.
    expect((await runOk<CameraView>("camera.get", { camera: "baby" }, engine)).id).toBe(DEMO_IDS.nursery);
    const list = await runOk<CameraView[]>("camera.list", {}, engine);
    expect(list.find((c) => c.id === DEMO_IDS.nursery)).toMatchObject({ hidden: true, displayName: "Baby" });
  });

  it("shows a local name on the next event.list, not after the events cache expires", async () => {
    const engine = demoEngine();
    const names = async () =>
      new Set((await runOk<EventView[]>("event.list", {}, engine)).filter((e) => e.camera === DEMO_IDS.backyard).map((e) => e.name));
    expect(await names()).toEqual(new Set(["Backyard"]));
    await runOk("app.cameras.set", { camera: "Backyard", name: "Garden" }, engine);
    expect(await names()).toEqual(new Set(["Garden"]));
  });

  it("clears prefs with null, false and an empty name", async () => {
    const engine = demoEngine({ settings: { groups: ["Inside"], cameras: { [DEMO_IDS.nursery]: { hidden: true, group: "Inside", order: 1, name: "Baby" } } } });
    const view = await runOk<CameraView>("app.cameras.set", { camera: "Baby", hidden: false, group: null, order: null, name: "" }, engine);
    expect(view).toMatchObject({ displayName: "Nursery", localName: null, hidden: false, group: null, order: null });
    expect((await runOk<AppSettings>("app.settings.get", {}, engine)).cameras).toEqual({});
  });

  it("works on the video-only camera", async () => {
    expect(await runOk<CameraView>("app.cameras.set", { camera: "Shed", order: 0 })).toMatchObject({ id: DEMO_IDS.shed, order: 0 });
  });

  it("answers bad_params for an unknown camera", async () => {
    const err = await runErr("app.cameras.set", { camera: "Attic", hidden: true });
    expect(err.code).toBe("bad_params");
    expect(err.message).toMatch(/Attic/);
  });

  it("answers bad_params for missing fields, an unknown group or bad values", async () => {
    expect((await runErr("app.cameras.set", { camera: "Shed" })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { hidden: true })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { camera: "Shed", group: "Outside" })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { camera: "Shed", order: -1 })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { camera: "Shed", order: 1.5 })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { camera: "Shed", name: "x".repeat(65) })).code).toBe("bad_params");
    expect((await runErr("app.cameras.set", { camera: "Shed", hidden: "yes" })).code).toBe("bad_params");
  });
});

describe("app.groups.set", () => {
  it("sets group names in order and drops memberships of removed groups", async () => {
    const engine = demoEngine({
      settings: { groups: ["Outside", "Inside"], cameras: { [DEMO_IDS.shed]: { group: "Outside" }, [DEMO_IDS.nursery]: { group: "Inside", hidden: true } } },
    });
    const next = await runOk<AppSettings>("app.groups.set", { groups: ["inside", " Garden "] }, engine);
    expect(next.groups).toEqual(["inside", "Garden"]);
    // Shed lost its group (nothing left, so no entry); Nursery kept it under the new case.
    expect(next.cameras).toEqual({ [DEMO_IDS.nursery]: { group: "inside", hidden: true } });
    expect(await runOk<CameraView[]>("camera.list", { group: "INSIDE" }, engine)).toHaveLength(1);
    expect((await runOk<AppSettings>("app.groups.set", { groups: [] }, engine)).groups).toEqual([]);
  });

  it("answers bad_params for duplicates, empty names, too many groups or no list", async () => {
    expect((await runErr("app.groups.set", { groups: ["A", "a"] })).code).toBe("bad_params");
    expect((await runErr("app.groups.set", { groups: [" "] })).code).toBe("bad_params");
    expect((await runErr("app.groups.set", { groups: Array.from({ length: 21 }, (_, i) => `G${i}`) })).code).toBe("bad_params");
    expect((await runErr("app.groups.set", {})).code).toBe("bad_params");
  });
});

describe("app.access.set", () => {
  it("sets the levels and switches in the window", async () => {
    const engine = demoEngine();
    const next = await runOk<AppSettings>("app.access.set", { cli: "read", mcp: "off", secrets: true, images: true }, engine);
    expect(next).toMatchObject({ cliAccess: "read", mcpAccess: "off", revealSecrets: true, allowImages: true });
    expect(await runOk<AppSettings>("app.settings.get", {}, engine)).toMatchObject({ cliAccess: "read", allowImages: true });
  });

  it("is window only: the CLI and MCP cannot change their own access", async () => {
    for (const surface of ["cli", "mcp"] as const) {
      const settings = memorySettings();
      const err = await runErr("app.access.set", { cli: "full", mcp: "full" }, demoEngine({ surface, settings }));
      expect(err.code).toBe("bad_params");
      expect((await settings.get()).mcpAccess).toBe("changes");
    }
  });

  it("answers bad_params for no fields or an unknown level", async () => {
    expect((await runErr("app.access.set", {})).code).toBe("bad_params");
    expect((await runErr("app.access.set", { cli: "admin" })).code).toBe("bad_params");
  });
});

describe("app.audit.list", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cam-ui-app-audit-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const NOW = Date.parse("2026-12-04T16:42:07Z");
  const engineAt = (configDir: string | null) =>
    createEngine({ backends: [createDemoBackend()], surface: "ui", clock: () => NOW, host: { configDir, demo: true } });

  it("is empty without a config dir or an audit file", async () => {
    for (const engine of [engineAt(null), engineAt(dir)]) {
      const res = await runOk<AuditList>("app.audit.list", {}, engine);
      expect(res).toMatchObject({ entries: [], weekTotal: 0, needsConfirm: 0, mcpLastAt: null });
      expect(res.week).toHaveLength(7);
    }
  });

  it("lists this week's commands newest first, since a time and up to a limit", async () => {
    const line = (time: string, surface: string, id: string, code?: string) =>
      JSON.stringify({ time, surface, id, effect: "query", ok: !code, ...(code ? { code } : {}), params: {} });
    await writeFile(
      join(dir, "audit.jsonl"),
      `${[
        line("2026-12-03T10:00:00Z", "cli", "camera.list"),
        line("2026-12-04T09:00:00Z", "mcp", "camera.get"),
        line("2026-12-04T10:00:00Z", "cli", "camera.restart", "needs_confirm"),
      ].join("\n")}\n`,
    );
    const engine = engineAt(dir);
    const all = await runOk<AuditList>("app.audit.list", {}, engine);
    expect(all.entries.map((e) => e.id)).toEqual(["camera.restart", "camera.get", "camera.list"]);
    expect(all).toMatchObject({ weekTotal: 3, needsConfirm: 1, mcpLastAt: "2026-12-04T09:00:00.000Z" });
    const since = await runOk<AuditList>("app.audit.list", { since: "2026-12-04T00:00:00Z" }, engine);
    expect(since.entries.map((e) => e.id)).toEqual(["camera.restart", "camera.get"]);
    expect((await runOk<AuditList>("app.audit.list", { limit: 1 }, engine)).entries).toHaveLength(1);
  });

  it("answers bad_params for a bad since or limit", async () => {
    expect((await runErr("app.audit.list", { since: "yesterday" })).code).toBe("bad_params");
    expect((await runErr("app.audit.list", { limit: 0 })).code).toBe("bad_params");
  });
});

describe("demo.scenario.set", () => {
  it("switches the demo fixtures and tells the window when sign-in changes", async () => {
    const engine = demoEngine();
    const events: HostEvent[] = [];
    engine.onEvent((e) => events.push(e));
    expect(await runOk<CameraView[]>("camera.list", {}, engine)).toHaveLength(7);
    const res = await runOk<ScenarioResult>("demo.scenario.set", { scenario: "empty" }, engine);
    expect(res).toMatchObject({ scenario: "empty", signedIn: true });
    // The cached camera list is dropped.
    expect(await runOk("camera.list", {}, engine)).toEqual([]);
    expect(events).toEqual([]);
    await runOk("demo.scenario.set", { scenario: "signed_out" }, engine);
    expect(events).toEqual([{ type: "session.changed", brand: "demo", state: "signed_out", storage: "memory" }]);
    expect((await runOk<ScenarioResult>("demo.scenario.set", { scenario: "default" }, engine)).signedIn).toBe(true);
    expect(await runOk("camera.list", {}, engine)).toHaveLength(7);
  });

  it("answers bad_params for an unknown scenario", async () => {
    expect((await runErr("demo.scenario.set", { scenario: "haunted" })).code).toBe("bad_params");
    expect((await runErr("demo.scenario.set", {})).code).toBe("bad_params");
  });

  it("is registered only in demo mode", async () => {
    const live = createEngine({ backends: [], surface: "ui" });
    expect(live.commands().some((c) => c.id === "demo.scenario.set")).toBe(false);
    expect((await run("demo.scenario.set", { scenario: "empty" }, live)).ok).toBe(false);
  });
});

describe("desktop updates", () => {
  it("persists the two preferences independently and rejects unrelated settings", async () => {
    const engine = demoEngine();
    const set = (p: object) => runOk<AppSettings>("app.settings.set", p, engine);
    expect(await set({ autoUpdate: false })).toMatchObject({ autoUpdate: false, updateChannel: "latest" });
    expect(await set({ updateChannel: "beta" })).toMatchObject({ autoUpdate: false, updateChannel: "beta" });
    expect((await runOk<AppInfo>("app.info", {}, engine)).update).toMatchObject({ channel: "beta", state: "unsupported" });
    for (const p of [{}, { updateChannel: "next" }, { autoUpdate: true, allowImages: true }]) {
      expect((await runErr("app.settings.set", p, engine)).code).toBe("bad_params");
    }
  });

  it.each(["app.update.check", "app.update.install"])("%s requires the window and takes no arguments", async (id) => {
    expect((await runErr(id, { extra: true })).code).toBe("bad_params");
    expect((await runErr(id, {}, demoEngine({ surface: "cli" }))).message).toBe("Only in the Cam UI window.");
    expect(demoEngine({ surface: "mcp" }).commands().some(c => c.id === id)).toBe(false);
  });
});
