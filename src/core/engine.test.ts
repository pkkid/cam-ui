import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Backend } from "./backend";
import { createEngine, type ExecutedRecord, memorySettings } from "./engine";
import { demoEngine, runErr, runOk } from "./commands/testkit";
import { createDemoBackend, DEMO_IDS } from "./demo";
import { BackendError } from "./errors";
import type { Camera, Capability, HostEvent } from "./model";
import { createRegistry } from "./registry";
import { type AnyCommand, cameraParam, defineCommand } from "./spec";

const camera = (id: string, name: string, capabilities: Capability[]): Camera => ({
  id,
  brand: id.split(":")[0] ?? "test",
  name,
  model: "TEST_CAM",
  modelName: "Test Cam",
  firmware: null,
  online: true,
  on: true,
  lanIp: null,
  signalDbm: null,
  capabilities,
  settings: { motionDetection: true, notifications: null, nightVision: null, statusLight: null, flipped: null },
  path: { preferred: null, override: null },
  thumbnailAt: null,
});

function setup(opts: { signedIn?: boolean; specs?: AnyCommand[]; now?: () => number; surface?: "ui" | "cli" | "mcp" } = {}) {
  const calls = { cameras: 0, ran: [] as string[] };
  let failWith: unknown = null;
  const backend: Backend = {
    brand: "test",
    label: "Test",
    setup: { kind: "account", fields: [], secondFactor: false },
    capabilities: ["siren", "sd_card", "motion_detection"],
    login: async () => ({ state: "signed_in" }),
    logout: async () => {},
    status: async () => ({ brand: "test", signedIn: opts.signedIn ?? true, pending: false, account: null, keyIdLast4: null, since: null, storage: "memory" }),
    cameras: async () => {
      calls.cameras++;
      if (failWith) throw failWith;
      return [
        camera("test:FRONT", "Front door", ["siren", "sd_card", "motion_detection"]),
        camera("test:SHED", "Shed", []),
        camera("test:GARAGE1", "Garage", []),
        camera("test:GARAGE2", "garage", []),
      ];
    },
    sources: async () => [],
    setProperty: async () => {},
    runAction: async () => {},
  };

  const specs: AnyCommand[] = opts.specs ?? [
    defineCommand({
      id: "test.list",
      label: "List cameras",
      params: z.object({}),
      effect: "query",
      needs: null,
      topic: "cameras",
      run: async (ctx) => (await ctx.cameras()).map((c) => c.name),
    }),
    defineCommand({
      id: "test.get",
      label: "Get camera",
      params: z.object({ camera: cameraParam }),
      effect: "query",
      needs: null,
      run: async (ctx, p) => ({ id: p.camera, name: ctx.camera?.name, backend: (await ctx.backendFor(p.camera)).brand }),
    }),
    defineCommand({
      id: "test.siren.start",
      label: "Sound siren",
      params: z.object({ camera: cameraParam }),
      effect: "disruptive",
      needs: "siren",
      confirmMessage: (ctx) => `Sounds the siren on ${ctx.camera?.name}.`,
      run: async (_ctx, p) => {
        calls.ran.push(`siren ${p.camera}`);
        return { sounding: true };
      },
    }),
    defineCommand({
      id: "test.sd.format",
      label: "Format SD card",
      params: z.object({ camera: cameraParam }),
      effect: "destructive",
      needs: "sd_card",
      run: async (_ctx, p) => {
        calls.ran.push(`format ${p.camera}`);
        return { formatted: true };
      },
    }),
    defineCommand({
      id: "test.motion.set",
      label: "Motion detection",
      params: z.object({ camera: cameraParam, enabled: z.boolean() }),
      effect: "write",
      needs: "motion_detection",
      invalidates: ["cameras"],
      confirmWhen: async (ctx, p) => (p.enabled ? null : `Stops ${ctx.camera?.name} detecting motion.`),
      run: async (_ctx, p) => {
        calls.ran.push(`motion ${p.camera} ${p.enabled}`);
        return { enabled: p.enabled };
      },
    }),
    defineCommand({
      id: "test.connect",
      label: "Connect",
      params: z.object({ camera: cameraParam }),
      effect: "query",
      needs: null,
      surfaces: ["ui"],
      run: async () => "answer",
    }),
    defineCommand({
      id: "test.app.ping",
      label: "Ping",
      params: z.object({}),
      effect: "query",
      scope: "app",
      run: async () => "pong",
    }),
  ];

  const settings = memorySettings();
  const executed: ExecutedRecord[] = [];
  const engine = createEngine({
    backends: [backend],
    commands: specs,
    settings,
    clock: opts.now,
    surface: opts.surface,
    onExecuted: async (r) => {
      executed.push(r);
    },
  });
  const events: HostEvent[] = [];
  engine.onEvent((e) => events.push(e));
  return {
    engine,
    calls,
    events,
    settings,
    executed,
    fail: (err: unknown) => {
      failWith = err;
    },
  };
}

describe("engine.execute", () => {
  it("returns unknown_command for an id that is not registered", async () => {
    const { engine } = setup();
    expect(await engine.execute("nope.list")).toEqual({ ok: false, error: { code: "unknown_command", message: 'Unknown command "nope.list".' } });
  });

  it("returns unknown_command for a command not offered on this surface", async () => {
    const ui = setup();
    expect(await ui.engine.execute("test.connect", { camera: "Shed" })).toEqual({ ok: true, result: "answer" });
    const cli = setup({ surface: "cli" });
    const res = await cli.engine.execute("test.connect", { camera: "Shed" });
    expect(!res.ok && res.error.code).toBe("unknown_command");
    expect(cli.engine.commands().map((c) => c.id)).not.toContain("test.connect");
  });

  it("returns bad_params for a missing, wrong or unknown param", async () => {
    const { engine, calls } = setup();
    const missing = await engine.execute("test.siren.start", {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("bad_params");
      expect(missing.error.detail?.issues?.[0]?.path).toBe("camera");
    }
    const wrong = await engine.execute("test.siren.start", { camera: 42 });
    expect(!wrong.ok && wrong.error.code).toBe("bad_params");
    const extra = await engine.execute("test.siren.start", { camera: "Front door", typo: true });
    expect(!extra.ok && extra.error.code).toBe("bad_params");
    const notObject = await engine.execute("test.siren.start", "Front door");
    expect(!notObject.ok && notObject.error.code).toBe("bad_params");
    expect(calls.ran).toEqual([]);
  });

  it("resolves a camera by id or case-insensitive name, and passes the id to run", async () => {
    const { engine } = setup();
    for (const ref of ["test:FRONT", "TEST:front", "front door", "  Front door "]) {
      expect(await engine.execute("test.get", { camera: ref })).toEqual({ ok: true, result: { id: "test:FRONT", name: "Front door", backend: "test" } });
    }
  });

  it("resolves a camera by its local name from settings", async () => {
    const { engine, settings } = setup();
    await settings.update({ cameras: { "test:SHED": { name: "Tool shed" } } });
    const res = await engine.execute<{ id: string }>("test.get", { camera: "tool shed" });
    expect(res.ok && res.result.id).toBe("test:SHED");
  });

  it("fails bad_params with the matches for an ambiguous name, and for no match", async () => {
    const { engine } = setup();
    const res = await engine.execute("test.get", { camera: "GARAGE" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("bad_params");
      expect(res.error.message).toContain("matches 2 cameras");
      expect(res.error.detail?.matches?.map((m) => m.id)).toEqual(["test:GARAGE1", "test:GARAGE2"]);
    }
    expect(await engine.execute("test.get", { camera: "Attic" })).toEqual({ ok: false, error: { code: "bad_params", message: 'No camera matches "Attic".' } });
  });

  it("answers not_supported for a camera without the capability, before needs_confirm", async () => {
    const { engine, calls } = setup();
    const res = await engine.execute("test.siren.start", { camera: "Shed" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("not_supported");
      expect(res.error.detail?.capability).toBe("siren");
      expect(res.error.message).toContain("Shed");
    }
    // Even with confirm the camera still cannot.
    const confirmed = await engine.execute("test.siren.start", { camera: "Shed", confirm: true });
    expect(!confirmed.ok && confirmed.error.code).toBe("not_supported");
    expect(calls.ran).toEqual([]);
  });

  it("needs confirm for disruptive commands, then runs with confirm: true", async () => {
    const { engine, calls } = setup();
    expect(await engine.execute("test.siren.start", { camera: "Front door" })).toEqual({
      ok: false,
      error: { code: "needs_confirm", message: "Sounds the siren on Front door." },
    });
    const notTrue = await engine.execute("test.siren.start", { camera: "Front door", confirm: false });
    expect(!notTrue.ok && notTrue.error.code).toBe("needs_confirm");
    expect(calls.ran).toEqual([]);
    expect(await engine.execute("test.siren.start", { camera: "Front door", confirm: true })).toEqual({ ok: true, result: { sounding: true } });
    expect(calls.ran).toEqual(["siren test:FRONT"]);
  });

  it("needs confirm for destructive commands, then runs with confirm: true", async () => {
    const { engine, calls } = setup();
    const first = await engine.execute("test.sd.format", { camera: "Front door" });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.code).toBe("needs_confirm");
      expect(first.error.message).toContain("cannot be undone");
    }
    expect(calls.ran).toEqual([]);
    expect(await engine.execute("test.sd.format", { camera: "Front door", confirm: true })).toEqual({ ok: true, result: { formatted: true } });
  });

  it("asks a confirmWhen write to confirm only when the run reduces monitoring", async () => {
    const { engine, calls } = setup();
    expect(await engine.execute("test.motion.set", { camera: "Front door", enabled: true })).toEqual({ ok: true, result: { enabled: true } });
    expect(await engine.execute("test.motion.set", { camera: "Front door", enabled: false })).toEqual({
      ok: false,
      error: { code: "needs_confirm", message: "Stops Front door detecting motion." },
    });
    expect(await engine.execute("test.motion.set", { camera: "Front door", enabled: false, confirm: true })).toEqual({ ok: true, result: { enabled: false } });
    expect(calls.ran).toEqual(["motion test:FRONT true", "motion test:FRONT false"]);
  });

  it("runs a query and returns its result", async () => {
    const { engine } = setup();
    expect(await engine.execute("test.list")).toEqual({ ok: true, result: ["Front door", "Shed", "Garage", "garage"] });
    expect(await engine.execute("test.app.ping")).toEqual({ ok: true, result: "pong" });
  });

  it("lists no cameras from a backend that is not signed in", async () => {
    const { engine, calls } = setup({ signedIn: false });
    expect(await engine.execute("test.list")).toEqual({ ok: true, result: [] });
    expect(calls.cameras).toBe(0);
  });

  it("maps a thrown BackendError to its code with its detail", async () => {
    const { engine, fail } = setup();
    fail(new BackendError("brand_error", "Wyze could not do that.", { brand: "test", brandCode: "2001", status: 400 }));
    expect(await engine.execute("test.list")).toEqual({
      ok: false,
      error: { code: "brand_error", message: "Wyze could not do that.", detail: { brand: "test", brandCode: "2001", status: 400 } },
    });
  });

  it("maps any other thrown error to brand_error without leaking its message", async () => {
    const { engine, fail } = setup();
    fail(new Error("access_token=secret-token"));
    const res = await engine.execute("test.list");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("brand_error");
      expect(res.error.message).not.toContain("secret");
      expect(JSON.stringify(res)).not.toContain("secret");
    }
  });

  it("never throws, even when params are hostile", async () => {
    const { engine } = setup();
    const hostile = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(hostile, "camera", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    const res = await engine.execute("test.get", hostile);
    expect(res.ok).toBe(false);
  });

  it("emits session.changed and drops the cache when a backend finds its session dead", async () => {
    const { engine, events, fail, calls } = setup();
    await engine.execute("test.list");
    fail(new BackendError("not_signed_in", "Your Wyze session expired.", { brand: "test" }));
    await engine.execute("test.motion.set", { camera: "Front door", enabled: true });
    const res = await engine.execute("test.list");
    expect(!res.ok && res.error.code).toBe("not_signed_in");
    expect(calls.cameras).toBe(2);
    expect(events).toContainEqual({ type: "session.changed", brand: "test", state: "signed_out", storage: "memory" });
  });

  it.each([
    ["camera.sd_recording.set", "setSdRecording", "storage", DEMO_IDS.driveway],
    ["camera.ptz_speed.set", "setPan", "pan", DEMO_IDS.nursery],
    ["camera.motion_sensitivity.set", "setDetection", "detection", DEMO_IDS.driveway],
  ] as const)("rechecks the host grant after %s waits in the camera queue", async (id, setter, group, camera) => {
    const backend = createDemoBackend();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const action = vi.spyOn(backend, "runAction").mockReturnValueOnce(gate);
    const write = vi.spyOn(backend, setter);
    const grants: string[] = [];
    let revoked = false;
    const engine = demoEngine({ backend, surface: "cli", authorize: async cmd => {
      grants.push(cmd.spec.id);
      return revoked ? "Changes revoked." : null;
    } });
    const first = engine.execute("camera.restart", { camera, confirm: true });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(action).toHaveBeenCalledOnce();
    const snapshot = await runOk<{ revision?: string }>("camera.settings.get", { camera, group }, engine);
    const edits = {
      storage: { enabled: false, mode: "continuous", confirm: true, expected: { cardRevision: 1, enabled: true, mode: "continuous" } },
      pan: { speed: 7, expected: snapshot.revision },
      detection: { value: 70, expected: 64 },
    };
    const params = { camera, ...edits[group] };
    const queued = engine.execute(id, params);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(grants).toEqual(["camera.restart", "camera.settings.get", id]);
    revoked = true;
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await queued).toMatchObject({ ok: false, error: { code: "access_denied", message: "Changes revoked." } });
    expect(grants.slice(3)).toEqual([id]);
    expect(write).not.toHaveBeenCalled();
    revoked = false;
    await runOk(id, params, engine);
    expect(write).toHaveBeenCalledOnce();
  });

  it("answers access_denied when the host's authorize hook refuses", async () => {
    const engine = createEngine({
      backends: [],
      commands: [defineCommand({ id: "test.app.ping", label: "Ping", params: z.object({}), effect: "query", scope: "app", run: async () => "pong" })],
      surface: "mcp",
      authorize: async (cmd, surface) => (surface === "mcp" ? `MCP access is off (${cmd.spec.id}).` : null),
    });
    expect(await engine.execute("test.app.ping")).toEqual({ ok: false, error: { code: "access_denied", message: "MCP access is off (test.app.ping)." } });
  });

  it("reports every call to onExecuted with its outcome", async () => {
    const { engine, executed } = setup();
    await engine.execute("test.app.ping");
    await engine.execute("nope.list");
    expect(executed.map((r) => [r.id, r.effect, r.outcome.ok])).toEqual([
      ["test.app.ping", "query", true],
      ["nope.list", null, false],
    ]);
  });
});

describe("cache", () => {
  it("serves a query from cache until its TTL, and a write invalidates its topics", async () => {
    let t = 1_000_000;
    const { engine, calls } = setup({ now: () => t });
    await engine.execute("test.list");
    await engine.execute("test.list");
    expect(calls.cameras).toBe(1);
    t += 60_000;
    await engine.execute("test.list");
    expect(calls.cameras).toBe(2);
    await engine.execute("test.motion.set", { camera: "Front door", enabled: true });
    await engine.execute("test.list");
    expect(calls.cameras).toBe(3);
  });

  it("reads again with fresh: true", async () => {
    const { engine, calls } = setup();
    await engine.execute("test.list");
    await engine.execute("test.list", {}, { fresh: true });
    expect(calls.cameras).toBe(2);
  });

  it("shares one backend call between concurrent identical queries", async () => {
    const { engine, calls } = setup();
    await Promise.all([engine.execute("test.list"), engine.execute("test.list"), engine.execute("test.list")]);
    expect(calls.cameras).toBe(1);
  });
});

describe("testkit", () => {
  it("runs a command through engine.execute on a fresh demo engine", async () => {
    const ping = defineCommand({ id: "test.ping", label: "Ping", params: z.object({ n: z.number() }), effect: "query", scope: "app", run: async (ctx, p) => ({ n: p.n, demo: ctx.host.demo }) });
    const engine = demoEngine({ commands: [ping] });
    expect(engine.backends.map((b) => b.brand)).toEqual(["demo"]);
    expect(await runOk("test.ping", { n: 1 }, engine)).toEqual({ n: 1, demo: true });
    expect((await runErr("test.ping", {}, engine)).code).toBe("bad_params");
    await expect(runOk("test.ping", {}, engine)).rejects.toThrow(/bad_params/);
    await expect(runErr("test.ping", { n: 2 }, engine)).rejects.toThrow(/expected/);
  });
});

describe("registry", () => {
  const base = { label: "X", params: z.object({}), effect: "query" as const, scope: "app" as const, run: async () => null };

  it("rejects duplicate and badly formed ids, and a declared confirm", () => {
    expect(() => createRegistry([{ ...base, id: "a.b" }, { ...base, id: "a.b" }])).toThrow(/Duplicate/);
    expect(() => createRegistry([{ ...base, id: "Camera.List" }])).toThrow(/Bad command id/);
    expect(() => createRegistry([{ ...base, id: "camera" }])).toThrow(/Bad command id/);
    expect(() => createRegistry([{ ...base, id: "a.b", params: z.object({ confirm: z.boolean() }), effect: "disruptive" }])).toThrow(/must not declare/);
  });

  it("adds confirm to the JSON Schema of disruptive, destructive and confirmWhen commands only", () => {
    const reg = createRegistry([
      { ...base, id: "camera.restart", scope: "camera", needs: "restart", params: z.object({ camera: cameraParam }), effect: "disruptive" },
      { ...base, id: "camera.motion_detection.set", scope: "camera", needs: "motion_detection", effect: "write", confirmWhen: async () => null },
      { ...base, id: "app.settings.get" },
    ]);
    const [restart, motion, settings] = reg.describe();
    expect(Object.keys((restart?.params.properties ?? {}) as object)).toEqual(["camera", "confirm"]);
    expect(restart?.params.additionalProperties).toBe(false);
    expect(restart).toMatchObject({ needs: "restart", scope: "camera", surfaces: ["ui", "cli", "mcp"] });
    expect(Object.keys((motion?.params.properties ?? {}) as object)).toEqual(["confirm"]);
    expect(motion?.confirmsWhen).toBe(true);
    expect(Object.keys((settings?.params.properties ?? {}) as object)).toEqual([]);
    expect(settings).toMatchObject({ id: "app.settings.get", effect: "query", scope: "app", needs: null, sensitive: null, poll: null });
  });

  it("registers demo-only commands only in demo mode", () => {
    const specs = [{ ...base, id: "demo.scenario.set", demoOnly: true as const }];
    expect(createRegistry(specs, { demo: true }).list()).toHaveLength(1);
    expect(createRegistry(specs).list()).toHaveLength(0);
  });

  it("lists commands per surface", () => {
    const reg = createRegistry([
      { ...base, id: "stream.connect", surfaces: ["ui"] },
      { ...base, id: "auth.status", surfaces: ["ui", "cli"] },
    ]);
    expect(reg.describe("mcp").map((c) => c.id)).toEqual([]);
    expect(reg.describe("cli").map((c) => c.id)).toEqual(["auth.status"]);
    expect(reg.describe().map((c) => c.id)).toEqual(["stream.connect", "auth.status"]);
  });

  it("builds from the command index without errors", () => {
    expect(() => createRegistry()).not.toThrow();
    expect(() => createRegistry(undefined, { demo: true })).not.toThrow();
  });
});
