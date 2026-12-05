import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ACCESS_LEVELS, accessControl, allows, denial, FULL_GRANT, grantFrom, isImage, isSecret } from "./access";
import { createDemoBackend, createDemoStreams } from "./demo";
import { createEngine, memorySettings } from "./engine";
import type { AccessLevel, AppSettings } from "./model";
import { type AnyCommand, defineCommand, type SettingsStore, type Surface } from "./spec";

/** Test commands, one per effect and switch (no M1 command is sensitive yet). */
const specs: AnyCommand[] = [
  defineCommand({ id: "thing.list", label: "List things", params: z.object({}), effect: "query", scope: "account", run: async () => ["a"] }),
  defineCommand({ id: "thing.rename", label: "Rename thing", params: z.object({ name: z.string() }), effect: "write", scope: "account", run: async (_c, p) => p }),
  defineCommand({ id: "thing.restart", label: "Restart thing", params: z.object({}), effect: "disruptive", scope: "account", run: async () => ({ restarted: true }) }),
  defineCommand({ id: "thing.format", label: "Format thing", params: z.object({}), effect: "destructive", scope: "account", run: async () => ({ formatted: true }) }),
  defineCommand({ id: "thing.key.get", label: "Thing key", params: z.object({}), effect: "query", scope: "account", sensitive: "secret", run: async () => ({ key: "fixture-only" }) }),
  defineCommand({ id: "thing.snapshot", label: "Snapshot", params: z.object({}), effect: "query", scope: "account", sensitive: "image", run: async () => ({ data: "AAAA", mimeType: "image/jpeg" }) }),
  defineCommand({ id: "app.info", label: "App info", params: z.object({}), effect: "query", scope: "app", run: async () => ({ v: 1 }) }),
];

function engineFor(surface: Surface, initial: Partial<AppSettings> | SettingsStore) {
  const settings = "get" in initial && typeof initial.get === "function" ? (initial as SettingsStore) : memorySettings(initial as Partial<AppSettings>);
  const access = accessControl(settings, surface);
  const engine = createEngine({ backends: [createDemoBackend()], streams: createDemoStreams(), commands: specs, surface, settings, authorize: access.authorize, host: { demo: true } });
  return { engine, access, settings };
}

/** The error code for a call, or "ran" when the access check let it through (it may still fail later). */
async function outcome(engine: ReturnType<typeof engineFor>["engine"], id: string, params: unknown = {}): Promise<string> {
  const res = await engine.execute(id, params);
  return !res.ok && res.error.code === "access_denied" ? "access_denied" : "ran";
}

describe("allows", () => {
  const q = { effect: "query" } as const;
  const secret = { effect: "query", sensitive: "secret" } as const;
  const image = { effect: "query", sensitive: "image" } as const;

  it("maps each level to the effects it lets through", () => {
    const table: Record<AccessLevel, boolean[]> = {
      // query, write, disruptive, destructive
      off: [false, false, false, false],
      read: [true, false, false, false],
      changes: [true, true, true, false],
      full: [true, true, true, true],
    };
    for (const [level, want] of Object.entries(table) as [AccessLevel, boolean[]][]) {
      const g = { level, secrets: true, images: true };
      expect([allows(g, q), allows(g, { effect: "write" }), allows(g, { effect: "disruptive" }), allows(g, { effect: "destructive" })], level).toEqual(want);
    }
  });

  it("refuses secrets while Reveal secrets is off and images while Allow camera images is off, at every level", () => {
    for (const level of ACCESS_LEVELS) {
      expect(allows({ level, secrets: false, images: true }, secret)).toBe(false);
      expect(allows({ level, secrets: true, images: false }, image)).toBe(false);
      expect(allows({ level, secrets: false, images: false }, q)).toBe(level !== "off");
      expect(allows({ level, secrets: true, images: true }, image)).toBe(level !== "off");
    }
    // An image write (saving a clip) needs both the level and the switch.
    expect(allows({ level: "read", secrets: false, images: true }, { effect: "write", sensitive: "image" })).toBe(false);
    expect(allows({ level: "changes", secrets: false, images: true }, { effect: "write", sensitive: "image" })).toBe(true);
    expect(isSecret(secret) && isImage(image) && !isImage(secret)).toBe(true);
  });

  it("lets access: full through only at Full access", () => {
    const fullOnly = { effect: "write", access: "full" } as const;
    expect(ACCESS_LEVELS.filter((level) => allows({ level, secrets: false, images: false }, fullOnly))).toEqual(["full"]);
  });

  it("says why and where to change it", () => {
    const where = "Change it in Cam UI, Settings, Command line and agents.";
    const none = { secrets: false, images: false };
    expect(denial("cli", { level: "off", ...none }, { id: "camera.list", effect: "query" })).toBe(`The command line is turned off. ${where}`);
    expect(denial("mcp", { level: "changes", ...none }, { id: "camera.sd.format", effect: "destructive" })).toBe(
      `camera.sd.format cannot be undone, and the MCP server is set to Changes. ${where}`,
    );
    expect(denial("mcp", { level: "read", ...none }, { id: "camera.restart", effect: "disruptive" })).toBe(
      `camera.restart stops a camera watching or disturbs people near it, and the MCP server is set to Read only. ${where}`,
    );
    expect(denial("mcp", { level: "read", ...none }, { id: "camera.rename", effect: "write" })).toBe(
      `camera.rename changes a camera or a setting, and the MCP server is set to Read only. ${where}`,
    );
    expect(denial("mcp", { level: "full", ...none }, { id: "camera.snapshot", effect: "query", sensitive: "image" })).toBe(
      `camera.snapshot shows a picture from a camera, and Allow camera images is off for the command line and agents. ${where}`,
    );
    expect(denial("cli", { level: "full", ...none }, { id: "thing.key.get", effect: "query", sensitive: "secret" })).toMatch(/shows a secret, and Reveal secrets is off/);
    expect(denial("mcp", FULL_GRANT, { id: "camera.sd.format", effect: "destructive" })).toBeNull();
  });

  it("reads a grant from settings, with the defaults for anything unknown", () => {
    expect(grantFrom({}, "cli")).toEqual({ level: "full", secrets: false, images: false });
    expect(grantFrom({}, "mcp")).toEqual({ level: "changes", secrets: false, images: false });
    expect(grantFrom({ mcpAccess: "everything" as AccessLevel, allowImages: true }, "mcp")).toEqual({ level: "changes", secrets: false, images: true });
  });
});

describe("engine access levels", () => {
  it("off refuses every command, even app ones", async () => {
    const { engine } = engineFor("cli", { cliAccess: "off" });
    expect(await engine.execute("app.info")).toMatchObject({ ok: false, error: { code: "access_denied" } });
    expect(await outcome(engine, "thing.list")).toBe("access_denied");
  });

  it("read only allows queries but not writes", async () => {
    const { engine } = engineFor("mcp", { mcpAccess: "read" });
    expect(await engine.execute("thing.list")).toMatchObject({ ok: true });
    expect(await outcome(engine, "thing.rename", { name: "x" })).toBe("access_denied");
    expect(await outcome(engine, "thing.restart", { confirm: true })).toBe("access_denied");
  });

  it("changes allows writes and disruptive commands but never destructive ones, and confirm still applies", async () => {
    const { engine } = engineFor("mcp", { mcpAccess: "changes" });
    expect(await engine.execute("thing.rename", { name: "x" })).toMatchObject({ ok: true });
    expect(await engine.execute("thing.restart")).toMatchObject({ ok: false, error: { code: "needs_confirm" } });
    expect(await engine.execute("thing.restart", { confirm: true })).toMatchObject({ ok: true });
    expect(await outcome(engine, "thing.format", { confirm: true })).toBe("access_denied");
  });

  it("refuses image commands while Allow camera images is off, the default, and runs them when on", async () => {
    for (const surface of ["cli", "mcp"] as const) {
      const { engine } = engineFor(surface, { cliAccess: "full", mcpAccess: "full" });
      expect(await engine.execute("thing.snapshot")).toMatchObject({ ok: false, error: { code: "access_denied", message: expect.stringContaining("Allow camera images is off") } });
      expect(await outcome(engine, "thing.key.get")).toBe("access_denied");
      expect(await engine.execute("thing.list")).toMatchObject({ ok: true });
    }
    const { engine } = engineFor("mcp", { mcpAccess: "read", allowImages: true });
    expect(await engine.execute("thing.snapshot")).toMatchObject({ ok: true });
  });

  it("uses the defaults: full for the CLI, changes for MCP", async () => {
    expect(await outcome(engineFor("cli", {}).engine, "thing.format", { confirm: true })).toBe("ran");
    expect(await outcome(engineFor("mcp", {}).engine, "thing.format", { confirm: true })).toBe("access_denied");
  });

  it("never limits the window", async () => {
    const { engine, access } = engineFor("ui", { cliAccess: "off", mcpAccess: "off" });
    expect(await access.grant()).toEqual(FULL_GRANT);
    expect(await engine.execute("thing.snapshot")).toMatchObject({ ok: true });
    expect(await accessControl(memorySettings({ mcpAccess: "off" }), null).grant()).toEqual(FULL_GRANT);
  });

  it("sees a level the window changed while it runs, through reload", async () => {
    let stored: Partial<AppSettings> = { mcpAccess: "full" };
    const base = memorySettings();
    const store: SettingsStore = { ...base, get: async () => ({ ...(await base.get()), mcpAccess: "read" }), reload: async () => ({ ...(await base.get()), ...stored }) };
    const { engine, access } = engineFor("mcp", store);
    expect(await engine.execute("thing.rename", { name: "x" })).toMatchObject({ ok: true });
    stored = { mcpAccess: "off" };
    expect(await access.grant()).toMatchObject({ level: "off" });
    expect(await engine.execute("thing.list")).toMatchObject({ ok: false, error: { code: "access_denied" } });
  });
});
