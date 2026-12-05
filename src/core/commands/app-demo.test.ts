import { describe, expect, it } from "vitest";

import { createDemoBackend } from "../demo";
import { createEngine } from "../engine";
import type { HostActions, Surface } from "../spec";
import { demoEngine, runErr, runOk } from "./testkit";

function relaunching(demo: boolean, surface: Surface = "ui") {
  const calls: string[] = [];
  const actions: HostActions = { relaunch: { demo: async (enabled) => void calls.push(`demo:${enabled}`) } };
  const engine = createEngine({ backends: demo ? [createDemoBackend()] : [], surface, host: { demo, actions } });
  return { engine, calls };
}

describe("app.demo.set", () => {
  it("restarts in demo mode from a live window with no brand signed in", async () => {
    const { engine, calls } = relaunching(false);
    expect(await runOk("app.demo.set", { enabled: true }, engine)).toEqual({ demo: true, restarting: true });
    expect(calls).toEqual(["demo:true"]);
  });

  it("relaunches only when the mode changes", async () => {
    const { engine, calls } = relaunching(true);
    expect(await runOk("app.demo.set", { enabled: true }, engine)).toEqual({ demo: true, restarting: false });
    expect(await runOk("app.demo.set", { enabled: false }, engine)).toEqual({ demo: false, restarting: true });
    expect(calls).toEqual(["demo:false"]);
  });

  it("answers bad_params for missing or wrong params", async () => {
    const { engine, calls } = relaunching(false);
    for (const params of [{}, { enabled: "yes" }, { enabled: true, extra: 1 }]) expect((await runErr("app.demo.set", params, engine)).code).toBe("bad_params");
    expect(calls).toEqual([]);
  });

  it("is window only: bad_params without the host action (the CLI), and no MCP tool", async () => {
    const cli = demoEngine({ surface: "cli" });
    expect(await runErr("app.demo.set", { enabled: false }, cli)).toEqual({ code: "bad_params", message: "Only in the Cam UI window." });
    expect(demoEngine({ surface: "mcp" }).commands().some((c) => c.id === "app.demo.set")).toBe(false);
  });
});
