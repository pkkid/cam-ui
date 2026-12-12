/**
 * The palette's pure logic (search.ts), ported from Mesh UI's tests and run
 * against the demo engine through `engine.execute`. Test-only specs stand in
 * for the switch and preset commands the app does not have yet.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { toolName as mcpToolName } from "../../../../cli/mcp";
import { demoEngine } from "../../../../core/commands/testkit";
import type { CameraView } from "../../../../core/model";
import { allCommands, type CommandInfo } from "../../../../core/registry";
import { type AnyCommand, cameraParam, defineCommand } from "../../../../core/spec";
import { toast } from "../../components/ui/toast";
import {
  availability,
  cameraItems,
  chosenParams,
  cliLine,
  commandItems,
  defaultParams,
  highlightParts,
  matchText,
  mcpCall,
  missingRequired,
  pageItems,
  paramFields,
  performRun,
  type RunAsk,
  runRequest,
  type Sources,
  search,
  toolName,
  validateParams,
} from "./search";

/** Commands the app does not have yet: a simple confirmWhen write and a preset. */
const EXTRA: AnyCommand[] = [
  defineCommand({
    id: "camera.motion.set",
    label: "Motion detection",
    params: z.object({ camera: cameraParam, on: z.boolean() }),
    effect: "write",
    needs: "motion_detection",
    confirmWhen: async (ctx, p) => (p.on ? null : `${ctx.camera?.name} stops recording motion events.`),
    run: async (_ctx, p) => ({ on: p.on }),
  }),
  defineCommand({
    id: "camera.ptz.preset",
    label: "Go to preset",
    params: z.object({ camera: cameraParam, preset: z.enum(["door", "yard"]), speed: z.number().int().min(1).max(5).default(3) }),
    effect: "write",
    needs: "ptz",
    run: async (_ctx, p) => ({ preset: p.preset }),
  }),
];

const ROUTES = [
  { id: "wall", path: "/", title: "Cameras", keywords: "Wall Home" },
  { id: "camera", path: "/camera/:id", title: "Camera" },
  { id: "events", path: "/events", title: "Events", keywords: "Motion Clips" },
  { id: "settings", path: "/settings", title: "Settings", keywords: "Preferences" },
];

async function demo(extra: AnyCommand[] = []) {
  const engine = demoEngine({ commands: [...allCommands(), ...extra] });
  const res = await engine.execute<CameraView[]>("camera.list", {});
  if (!res.ok) throw new Error(res.error.message);
  return { engine, commands: engine.commands(), cameras: res.result };
}

async function sources(extra: AnyCommand[] = []): Promise<Sources & { commandsInfo: CommandInfo[]; cameraList: CameraView[] }> {
  const d = await demo(extra);
  return {
    commandsInfo: d.commands,
    cameraList: d.cameras,
    commands: commandItems(d.commands, { signedIn: true, cameras: d.cameras }),
    cameras: cameraItems(d.cameras),
    pages: pageItems(ROUTES),
  };
}

const info = (cmds: CommandInfo[], id: string) => {
  const c = cmds.find((x) => x.id === id);
  if (!c) throw new Error(`no ${id}`);
  return c;
};

const ids = (r: ReturnType<typeof search>) => r.flat.map((h) => (h.item.kind === "command" ? h.item.info.id : h.item.label));

describe("matchText", () => {
  it("ranks exact over prefix over word start over substring over fuzzy", () => {
    const score = (q: string, t: string) => matchText(q, t)?.score ?? -1;
    expect(score("cameras", "Cameras")).toBeGreaterThan(score("cam", "Cameras"));
    expect(score("cam", "Cameras")).toBeGreaterThan(score("cam", "List cameras"));
    expect(score("cam", "List cameras")).toBeGreaterThan(score("ame", "Cameras"));
    expect(score("ame", "Cameras")).toBeGreaterThan(score("cms", "Cameras"));
    expect(score("cms", "Cameras")).toBeGreaterThan(0);
    expect(matchText("zz", "Cameras")).toBeNull();
  });

  it("needs every token and returns merged highlight ranges", () => {
    const m = matchText("list cam", "List cameras");
    expect(m?.ranges).toEqual([
      [0, 4],
      [5, 8],
    ]);
    expect(matchText("list zebra", "List cameras")).toBeNull();
    expect(highlightParts("Cameras", [[0, 3]])).toEqual([
      { text: "Cam", hit: true },
      { text: "eras", hit: false },
    ]);
  });

  it("does not fuzzy match a single letter", () => {
    expect(matchText("x", "Cameras")).toBeNull();
    expect(matchText("c", "Cameras")?.score).toBeGreaterThan(0);
  });
});

describe("search", () => {
  it("groups cameras first, then commands and places, with scope counts", async () => {
    const s = await sources();
    const r = search("front", s);
    expect(r.mode).toBe("text");
    expect(r.groups.map((g) => g.kind)).toEqual(["camera", "command"]);
    expect(r.groups[0]?.hits[0]?.item.label).toBe("Front door");
    expect(r.groups[0]?.hits[0]?.ranges).toEqual([[0, 5]]);
    expect(r.total).toBe(r.counts.command + r.counts.camera + r.counts.page);
  });

  it("offers a matched camera's own commands with the camera filled in", async () => {
    const s = await sources(EXTRA);
    const r = search("front", s);
    const cmds = r.groups.find((g) => g.kind === "command")?.hits ?? [];
    const byId = new Map(cmds.map((h) => [h.item.kind === "command" ? h.item.info.id : "", h]));
    expect(byId.get("camera.get")?.item).toMatchObject({ label: "Camera details: Front door", params: { camera: "Front door" } });
    expect(byId.get("camera.get")?.ranges).toEqual([["Camera details: ".length, "Camera details: ".length + 5]]);
    expect(byId.get("camera.restart")?.item).toMatchObject({ params: { camera: "Front door" } });
    expect(byId.has("stream.status")).toBe(true);
    // The doorbell has no pan and tilt, so it is not offered a preset.
    expect(byId.has("camera.ptz.preset")).toBe(false);
    // Commands without a camera param are not offered per camera.
    expect(byId.has("camera.list")).toBe(false);
  });

  it("offers the video-only camera only what it can do", async () => {
    const s = await sources(EXTRA);
    const shed = search("shed", s).flat.filter((h) => h.item.kind === "command").map((h) => (h.item.kind === "command" ? h.item.info.id : ""));
    expect(shed).toContain("camera.get");
    expect(shed).not.toContain("camera.restart");
    expect(shed).not.toContain("camera.sd.format");
  });

  it("finds a camera by its model, below a name match", async () => {
    const s = await sources();
    const front = s.cameraList.find((c) => c.displayName === "Front door");
    const r = search(front?.modelName ?? "", s, "camera");
    expect(r.flat.map((h) => h.item.label)).toContain("Front door");
    expect(r.flat[0]?.ranges).toEqual([]);
  });

  it("finds a view by its keywords", async () => {
    const s = await sources();
    const pages = (q: string) => search(q, s, "page").flat.map((h) => h.item.label);
    expect(pages("wall")).toEqual(["Cameras"]);
    expect(pages("preferences")).toEqual(["Settings"]);
    expect(pages("clips")).toEqual(["Events"]);
  });

  it("counts every kind but lists only the chosen scope", async () => {
    const s = await sources();
    const all = search("door", s);
    expect(all.counts.camera).toBeGreaterThan(0);
    const only = search("door", s, "camera");
    expect(only.groups.map((g) => g.kind)).toEqual(["camera"]);
    expect(only.counts).toEqual(all.counts);
    expect(only.total).toBe(all.counts.camera);
  });

  it("limits cameras under All but not in their own scope", async () => {
    const s = await sources();
    const all = search("e", s);
    expect(all.groups.find((g) => g.kind === "camera")?.hits.length).toBeLessThanOrEqual(5);
    expect(search("e", s, "camera").flat.length).toBe(all.counts.camera);
  });

  it("> mode lists only commands, matched by id, with id highlights", async () => {
    const s = await sources();
    const r = search(">camera.", s);
    expect(r.mode).toBe("id");
    expect(r.groups.map((g) => g.kind)).toEqual(["command"]);
    expect(r.counts.camera + r.counts.page).toBe(0);
    const cameraIds = s.commandsInfo.map((c) => c.id).filter((id) => id.startsWith("camera."));
    expect(ids(r).sort()).toEqual(cameraIds.sort());
    expect(ids(r)).toEqual(expect.arrayContaining(["camera.get", "camera.import", "camera.list", "camera.restart"]));
    expect(r.flat[0]?.idRanges[0]).toEqual([0, 7]);
    // No fuzzy matches in id mode.
    expect(ids(search(">cmra", s))).toEqual([]);
    // A camera or place scope falls back to All.
    expect(search(">camera.", s, "camera").flat).toHaveLength(cameraIds.length);
  });

  it("shows recent commands first and views on an empty query, no cameras", async () => {
    const s = await sources();
    const r = search("", { ...s, recent: ["command:stream.status"] });
    expect(ids(r)[0]).toBe("stream.status");
    expect(r.counts.camera).toBe(0);
    expect(r.counts.page).toBe(3);
  });

  it("lists every command of an effect when the query names it", async () => {
    const s = await sources(EXTRA);
    for (const effect of ["query", "write", "disruptive", "destructive"] as const) {
      const want = s.commands.filter((c) => c.info.effect === effect).length;
      const cmds = search(` ${effect.toUpperCase()} `, s).flat.filter((h) => h.item.kind === "command");
      expect(want).toBeGreaterThan(0);
      expect(cmds).toHaveLength(want);
      expect(cmds.every((h) => h.item.kind === "command" && h.item.info.effect === effect)).toBe(true);
    }
  });
});

describe("listing commands", () => {
  const keyed = (items: ReturnType<typeof commandItems>) => new Map(items.map((c) => [c.info.id, c]));

  it("lists a command only when the command line or MCP level allows it, and says which", async () => {
    const { commands } = await demo(EXTRA);
    const read = keyed(commandItems(commands, { signedIn: true, access: { cli: "read", mcp: "off", secrets: false, images: false } }));
    expect(read.get("camera.list")).toMatchObject({ cli: true, mcp: false });
    expect(read.has("camera.restart")).toBe(false);

    const changes = keyed(commandItems(commands, { signedIn: true, access: { cli: "off", mcp: "changes", secrets: false, images: false } }));
    expect(changes.get("camera.restart")).toMatchObject({ cli: false, mcp: true });
    expect(changes.has("camera.sd.format")).toBe(false);
    // auth.status is not an MCP tool, and the CLI is off.
    expect(changes.has("auth.status")).toBe(false);

    const full = keyed(commandItems(commands, { signedIn: true, access: { cli: "full", mcp: "read", secrets: false, images: false } }));
    expect(full.get("camera.sd.format")).toMatchObject({ cli: true, mcp: false });
  });

  it("lists no commands with both levels off but window-only ones, which run in the window", async () => {
    const windowOnly = defineCommand({
      id: "app.window.test",
      label: "Window only",
      params: z.object({}),
      effect: "write",
      scope: "app",
      surfaces: ["ui"],
      run: async () => null,
    });
    const { commands } = await demo([windowOnly]);
    const off = commandItems(commands, { signedIn: true, access: { cli: "off", mcp: "off", secrets: false, images: false } });
    expect(off.map((c) => c.info.id)).toEqual(["app.window.test"]);
    expect(off[0]).toMatchObject({ windowOnly: true, cli: false, mcp: false });
    const all = commandItems(commands, { signedIn: true });
    expect(all.filter((c) => !c.windowOnly).every((c) => c.cli && (c.mcp || !c.info.surfaces.includes("mcp")))).toBe(true);
  });

  it("hides camera and account commands before sign-in", async () => {
    const { commands } = await demo();
    expect(availability(info(commands, "camera.list"), { signedIn: false })).toBe(false);
    expect(availability(info(commands, "account.get"), { signedIn: false })).toBe(false);
    expect(availability(info(commands, "app.settings.get"), { signedIn: false })).toBeNull();
  });

  it("dims a command no camera can run", async () => {
    const { commands, cameras } = await demo(EXTRA);
    const shedOnly = cameras.filter((c) => c.displayName === "Shed");
    expect(availability(info(commands, "camera.restart"), { signedIn: true, cameras: shedOnly })).toBe("No camera can do this");
    expect(availability(info(commands, "camera.restart"), { signedIn: true, cameras })).toBeNull();
    // Unknown while the cameras load.
    expect(availability(info(commands, "camera.restart"), { signedIn: true, cameras: null })).toBeNull();
  });
});

describe("params from JSON Schema", () => {
  it("reads fields with the camera picker first, skipping confirm", async () => {
    const { commands } = await demo(EXTRA);
    expect(paramFields(info(commands, "camera.get").params)).toEqual([
      expect.objectContaining({ name: "camera", kind: "ref", refKind: "camera", required: true }),
    ]);
    const preset = paramFields(info(commands, "camera.ptz.preset").params);
    expect(preset.map((f) => f.name)).toEqual(["camera", "preset", "speed"]);
    expect(preset[1]).toMatchObject({ kind: "enum", options: ["door", "yard"], segmented: true });
    expect(preset[2]).toMatchObject({ kind: "integer", min: 1, max: 5, default: 3 });
    expect(paramFields(info(commands, "camera.restart").params).map((f) => f.name)).toEqual(["camera"]);
    expect(paramFields(info(commands, "camera.list").params)).toEqual([expect.objectContaining({ name: "group", kind: "string", required: false })]);
  });

  it("starts the form from schema defaults with preset params on top, and shows only chosen params", async () => {
    const { commands } = await demo(EXTRA);
    const schema = info(commands, "camera.ptz.preset").params;
    expect(defaultParams(schema)).toEqual({ speed: 3 });
    expect(defaultParams(schema, { camera: "Garage" })).toEqual({ speed: 3, camera: "Garage" });
    expect(chosenParams(schema, { speed: 3, camera: "Garage" })).toEqual({ camera: "Garage" });
  });

  it("validates with zod messages keyed by field", async () => {
    const { commands } = await demo(EXTRA);
    const get = info(commands, "camera.get").params;
    expect(validateParams(get, { camera: "x" })).toEqual({});
    expect(Object.keys(validateParams(get, {}))).toEqual(["camera"]);
    expect(validateParams(info(commands, "camera.ptz.preset").params, { camera: "x", preset: "door", speed: 9 }).speed).toMatch(/<=\s*5|too big/i);
    expect(missingRequired(get, {})).toEqual(["camera"]);
    expect(missingRequired(get, { camera: "x" })).toEqual([]);
  });
});

describe("running from the palette", () => {
  beforeEach(() => toast.clear());

  async function setup(answers: boolean[] = []) {
    const { engine, commands } = await demo(EXTRA);
    const asks: RunAsk[] = [];
    const executed: { id: string; params: Record<string, unknown> }[] = [];
    const deps = {
      execute: (id: string, params: Record<string, unknown>) => {
        executed.push({ id, params });
        return engine.execute(id, params);
      },
      ask: async (a: RunAsk) => {
        asks.push(a);
        return answers.shift() ?? false;
      },
      notify: toast,
    };
    return { commands, asks, executed, deps };
  }

  it("runs camera.list and returns its result, with no toast or confirm", async () => {
    const t = await setup();
    const list = info(t.commands, "camera.list");
    const res = await performRun(runRequest(list, {}), t.deps);
    expect(res?.ok && (res.result as CameraView[]).map((c) => c.displayName)).toHaveLength(7);
    expect(t.asks).toEqual([]);
    expect(toast.list()).toEqual([]);
  });

  it("runs a write with a success toast and no confirm", async () => {
    const t = await setup();
    const preset = info(t.commands, "camera.ptz.preset");
    const res = await performRun(runRequest(preset, { camera: "Nursery", preset: "door" }), t.deps);
    expect(res).toMatchObject({ ok: true, result: { preset: "door" } });
    expect(t.asks).toEqual([]);
    expect(toast.list()).toMatchObject([{ kind: "success", title: "Done: Go to preset, Nursery" }]);
  });

  it("asks before a disruptive command with the engine's message, then runs it with confirm", async () => {
    const t = await setup([true]);
    const restart = info(t.commands, "camera.restart");
    const req = runRequest(restart, { camera: "Driveway" });
    expect(req.progress).toBe("Sending request for Driveway");
    const res = await performRun(req, t.deps);
    expect(res).toMatchObject({ ok: true, result: { name: "Driveway", setting: "restart" } });
    expect(t.asks).toEqual([
      {
        effect: "disruptive",
        title: "Restart camera: Driveway?",
        message: "Restarts Driveway. It stops streaming and recording for about a minute, then comes back on its own.",
        confirmLabel: "Restart camera",
        typeToConfirm: undefined,
        offline: undefined,
      },
    ]);
    expect(t.executed.map((e) => e.params)).toEqual([{ camera: "Driveway" }, { camera: "Driveway", confirm: true }]);
    expect(toast.list()).toMatchObject([{ kind: "success", title: "Requested restart of Driveway" }]);
  });

  it.each([
    ["camera.on", { camera: "Living room" }],
    ["camera.off", { camera: "Driveway" }],
    ["camera.siren.start", { camera: "Driveway" }],
    ["camera.siren.stop", { camera: "Driveway" }],
    ["camera.ptz.move", { camera: "Nursery", direction: "up" }],
    ["camera.ptz.goto", { camera: "Nursery", pan: 30, tilt: 5 }],
    ["camera.ptz.home", { camera: "Nursery" }],
  ] as const)("uses the engine acknowledgement for %s", async (id, params) => {
    const t = await setup([true]);
    const res = await performRun(runRequest(info(t.commands, id), params), t.deps);
    expect(toast.list()).toMatchObject([{ kind: "success", title: expect.stringMatching(/^Requested /) }]);
    expect(res).toMatchObject({ ok: true, result: { message: `${toast.list()[0]?.title}.` } });
  });

  it("runs nothing when the confirm is cancelled", async () => {
    const t = await setup([false]);
    const restart = info(t.commands, "camera.restart");
    expect(await performRun(runRequest(restart, { camera: "Driveway" }), t.deps)).toBeNull();
    expect(t.executed).toHaveLength(1);
    expect(toast.list()).toEqual([]);
  });

  it("asks to type the camera's name before a destructive command", async () => {
    const t = await setup([true]);
    const format = info(t.commands, "camera.sd.format");
    const res = await performRun(runRequest(format, { camera: "Driveway", cardRevision: 1 }), t.deps);
    expect(res).toMatchObject({ ok: true });
    expect(t.asks).toMatchObject([{ effect: "destructive", title: "Format card: Driveway?", typeToConfirm: "Driveway", confirmLabel: "Format card" }]);
  });

  it("asks before a confirmWhen write only when the run reduces monitoring", async () => {
    const t = await setup([true]);
    const motion = info(t.commands, "camera.motion.set");
    await performRun(runRequest(motion, { camera: "Driveway", on: true }), t.deps);
    expect(t.asks).toEqual([]);
    await performRun(runRequest(motion, { camera: "Driveway", on: false }), t.deps);
    expect(t.asks).toMatchObject([{ effect: "write", offline: true, message: "Driveway stops recording motion events." }]);
    expect(t.executed.at(-1)?.params).toEqual({ camera: "Driveway", on: false, confirm: true });
  });

  it("toasts the engine's error, such as not_supported on the video-only camera", async () => {
    const t = await setup([true]);
    const restart = info(t.commands, "camera.restart");
    const res = await performRun(runRequest(restart, { camera: "Shed" }), t.deps);
    expect(res).toMatchObject({ ok: false, error: { code: "not_supported" } });
    expect(t.asks).toEqual([]);
    expect(toast.list()).toMatchObject([{ kind: "error", title: "Couldn't run Restart camera" }]);
  });
});

describe("CLI and MCP text", () => {
  it("builds the CLI line, quoting single quotes and adding --confirm when needed", () => {
    expect(cliLine("camera.list", {}, "query")).toBe("cam-ui run camera.list");
    expect(cliLine("camera.get", { camera: "Front door" }, "query")).toBe(`cam-ui run camera.get --params '{"camera":"Front door"}'`);
    expect(cliLine("camera.get", { camera: "Mia's room" }, "query")).toBe(`cam-ui run camera.get --params '{"camera":"Mia'\\''s room"}'`);
    expect(cliLine("camera.restart", { camera: "Garage" }, "disruptive")).toBe(`cam-ui run camera.restart --params '{"camera":"Garage"}' --confirm`);
  });

  it("builds the MCP tools/call with the MCP server's tool name, adding confirm when needed", () => {
    for (const id of ["camera.list", "camera.night_vision.set", "app.audit.list"]) expect(toolName(id)).toBe(mcpToolName(id));
    expect(mcpCall("camera.get", { camera: "Front door" }, "query")).toEqual({ name: "camera_get", arguments: { camera: "Front door" } });
    expect(mcpCall("camera.restart", { camera: "x" }, "disruptive")).toEqual({ name: "camera_restart", arguments: { camera: "x", confirm: true } });
  });
});
