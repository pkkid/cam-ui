import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createDemoBackend, DEMO_IDS } from "../demo";
import type { CameraView } from "../model";
import { cameraParam, defineCommand } from "../spec";
import { allCommands } from "../registry";
import { byWallOrder } from "./camera";
import { demoEngine, run, runErr, runOk } from "./testkit";

describe("camera.list", () => {
  it("lists the seven demo cameras with their states and capabilities", async () => {
    const cams = await runOk<CameraView[]>("camera.list");
    expect(cams).toHaveLength(7);
    expect(cams.map((c) => c.displayName)).toEqual(["Backyard", "Driveway", "Front door", "Garage", "Living room", "Nursery", "Shed"]);
    const byName = Object.fromEntries(cams.map((c) => [c.name, c]));
    expect(byName.Garage?.state).toBe("offline");
    expect(byName["Living room"]?.state).toBe("off");
    expect(byName["Front door"]?.state).toBe("live");
    expect(byName.Shed?.capabilities).toEqual([]);
    for (const c of cams) {
      expect(c.hidden).toBe(false);
      expect(c.group).toBeNull();
      expect(c.localName).toBeNull();
      expect(c).not.toHaveProperty("url");
    }
  });

  it("follows the wall order, local names and hidden flags from settings", async () => {
    const engine = demoEngine({
      settings: {
        groups: ["Outside", "Inside"],
        cameras: {
          [DEMO_IDS.shed]: { order: 0, group: "Outside" },
          [DEMO_IDS.nursery]: { order: 1, name: "Baby", hidden: true, group: "Inside" },
          [DEMO_IDS.driveway]: { group: "Gone" },
        },
      },
    });
    const cams = await runOk<CameraView[]>("camera.list", {}, engine);
    expect(cams.slice(0, 2).map((c) => c.displayName)).toEqual(["Shed", "Baby"]);
    const baby = cams[1];
    expect(baby).toMatchObject({ name: "Nursery", localName: "Baby", hidden: true, group: "Inside", order: 1 });
    // A group that is not in the group list is no group.
    expect(cams.find((c) => c.id === DEMO_IDS.driveway)?.group).toBeNull();

    const outside = await runOk<CameraView[]>("camera.list", { group: "outside" }, engine);
    expect(outside.map((c) => c.id)).toEqual([DEMO_IDS.shed]);
  });

  it("answers bad_params for an unknown group or a bad param", async () => {
    expect((await runErr("camera.list", { group: "Nope" })).code).toBe("bad_params");
    expect((await runErr("camera.list", { group: 3 })).code).toBe("bad_params");
    expect((await runErr("camera.list", { extra: true })).code).toBe("bad_params");
  });

  it("is empty when the account has no cameras or nobody is signed in", async () => {
    expect(await runOk("camera.list", {}, demoEngine({ backend: createDemoBackend({ scenario: "empty" }) }))).toEqual([]);
    expect(await runOk("camera.list", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }))).toEqual([]);
  });

  it("sorts ordered cameras first, then by name", () => {
    const v = (displayName: string, order: number | null) => ({ displayName, order, id: displayName }) as CameraView;
    expect([v("b", null), v("a", null), v("z", 2), v("y", 1)].sort(byWallOrder).map((c) => c.displayName)).toEqual(["y", "z", "a", "b"]);
  });
});

describe("camera.get", () => {
  it("finds a camera by id, brand name or local name", async () => {
    const engine = demoEngine({ settings: { cameras: { [DEMO_IDS.frontDoor]: { name: "Porch" } } } });
    const byId = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.frontDoor }, engine);
    expect(byId).toMatchObject({ id: DEMO_IDS.frontDoor, name: "Front door", displayName: "Porch", state: "live" });
    expect(byId.firmware).not.toBeNull();
    expect((await runOk<CameraView>("camera.get", { camera: "front DOOR" }, engine)).id).toBe(DEMO_IDS.frontDoor);
    expect((await runOk<CameraView>("camera.get", { camera: "porch" }, engine)).id).toBe(DEMO_IDS.frontDoor);
  });

  it("works on the video-only camera", async () => {
    const shed = await runOk<CameraView>("camera.get", { camera: "Shed" });
    expect(shed).toMatchObject({ id: DEMO_IDS.shed, capabilities: [] });
  });

  it("answers bad_params without a camera or for an unknown one", async () => {
    expect((await runErr("camera.get", {})).code).toBe("bad_params");
    expect((await runErr("camera.get", { camera: "" })).code).toBe("bad_params");
    expect((await runErr("camera.get", { camera: "Attic" })).code).toBe("bad_params");
  });
});

describe("needs", () => {
  it("answers not_supported on the video-only camera for a command that needs a capability it lacks", async () => {
    // A test-only command that needs quality, so the check is the engine's, not stream.quality.set's.
    let ran = false;
    const quality = defineCommand({
      id: "test.quality.set",
      label: "Stream quality",
      params: z.object({ camera: cameraParam, quality: z.enum(["hd", "sd"]) }),
      effect: "write",
      needs: "quality",
      run: async () => {
        ran = true;
        return null;
      },
    });
    const engine = demoEngine({ commands: [...allCommands(), quality] });
    const res = await run("test.quality.set", { camera: "Shed", quality: "sd" }, engine);
    expect(res).toMatchObject({ ok: false, error: { code: "not_supported", detail: { capability: "quality" } } });
    expect(ran).toBe(false);
    expect(await run("test.quality.set", { camera: "Front door", quality: "sd" }, engine)).toEqual({ ok: true, result: null });
  });
});
