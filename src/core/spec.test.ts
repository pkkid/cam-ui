import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CAPABILITIES } from "./model";
import { allCommands, createRegistry } from "./registry";
import { type AnyCommand, cameraParam, specProblems } from "./spec";

const base: AnyCommand = { id: "camera.restart", label: "Restart camera", params: z.object({ camera: cameraParam }), effect: "disruptive", run: async () => null };

describe("every registered command", () => {
  it("has no spec problems (camera-scoped commands declare needs)", () => {
    const problems = allCommands().flatMap(specProblems);
    expect(problems).toEqual([]);
  });

  it("names only known capabilities", () => {
    const unknown = allCommands().filter((c) => c.needs && !(CAPABILITIES as readonly string[]).includes(c.needs));
    expect(unknown.map((c) => c.id)).toEqual([]);
  });

  it("has unique ids", () => {
    const ids = allCommands().map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("specProblems", () => {
  it("fails a camera-scoped command without needs", () => {
    expect(specProblems(base)).toEqual(["Command camera.restart is camera-scoped and must declare needs (null when every camera can)"]);
    expect(specProblems({ ...base, scope: "camera" })).toHaveLength(1);
    expect(() => createRegistry([base])).toThrow(/must declare needs/);
  });

  it("accepts needs: null when every camera can, and a capability", () => {
    expect(specProblems({ ...base, effect: "query", needs: null })).toEqual([]);
    expect(specProblems({ ...base, needs: "restart" })).toEqual([]);
  });

  it("does not ask app and account commands for needs, and refuses one there", () => {
    expect(specProblems({ ...base, id: "app.settings.get", effect: "query", scope: "app", params: z.object({}) })).toEqual([]);
    expect(specProblems({ ...base, id: "account.get", effect: "query", scope: "account", needs: "events" })).toEqual(["Command account.get: needs is for camera-scoped commands"]);
  });

  it("refuses confirmWhen on a non-write and a declared confirm param", () => {
    expect(specProblems({ ...base, needs: "restart", confirmWhen: async () => null })).toEqual([
      "Command camera.restart: confirmWhen is for writes; disruptive commands always confirm",
    ]);
    expect(specProblems({ ...base, needs: "restart", params: z.object({ camera: cameraParam, confirm: z.boolean() }) })).toEqual([
      'Command camera.restart must not declare "confirm"; the registry adds it',
    ]);
  });

  it("refuses bad ids, a missing label and non-object params", () => {
    expect(specProblems({ ...base, needs: null, id: "Camera.Restart" })).toEqual(['Bad command id "Camera.Restart"']);
    expect(specProblems({ ...base, needs: null, id: "a.b.c.d" })).toEqual(['Bad command id "a.b.c.d"']);
    expect(specProblems({ ...base, needs: null, label: "" })).toEqual(["Command camera.restart has no label"]);
    expect(specProblems({ ...base, needs: null, params: z.string() as never })).toEqual(["Command camera.restart params must be a z.object"]);
  });
});
