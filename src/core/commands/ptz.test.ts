import { describe, expect, it } from "vitest";
import { sourceUrl } from "../brands/wyze/sources";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createDemoStreams, type RealStreamServer } from "../demo/streams";
import type { StreamCamera } from "../streams";
import { noStreams, type PtzAction } from "../streams";
import type { PtzResult } from "./ptz";
import { demoEngine, runErr, runOk } from "./testkit";

/** A demo engine with its backend, to read the world's pan and tilt position. */
function world() {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  return { engine, ptz: () => backend.extras(DEMO_IDS.nursery).ptz };
}

describe("camera.ptz.move", () => {
  it("moves a Pan camera one step, or several", async () => {
    const w = world();
    const res = await runOk<PtzResult>("camera.ptz.move", { camera: "Nursery", direction: "right" }, w.engine);
    expect(res).toEqual({ camera: DEMO_IDS.nursery, message: "Requested that Nursery move right." });
    expect(w.ptz()).toEqual({ pan: 10, tilt: 0 });
    await runOk("camera.ptz.move", { camera: DEMO_IDS.nursery, direction: "down", steps: 3 }, w.engine);
    expect(w.ptz()).toEqual({ pan: 10, tilt: -15 });
  });

  it("answers bad_params for a bad direction or step count", async () => {
    for (const params of [{ camera: "Nursery", direction: "north" }, { camera: "Nursery", direction: "up", steps: 0 }, { camera: "Nursery", direction: "up", steps: 6 }, { camera: "Nursery", direction: "up", steps: 1.5 }, { direction: "up" }, { camera: "Attic", direction: "up" }]) {
      expect((await runErr("camera.ptz.move", params)).code, JSON.stringify(params)).toBe("bad_params");
    }
  });

  it("answers not_supported for a camera that cannot pan", async () => {
    const err = await runErr("camera.ptz.move", { camera: "Front door", direction: "left" });
    expect(err.code).toBe("not_supported");
  });

  it("answers camera_offline for a Pan camera that is off", async () => {
    const w = world();
    await runOk("camera.off", { camera: "Nursery", confirm: true }, w.engine);
    expect((await runErr("camera.ptz.move", { camera: "Nursery", direction: "left" }, w.engine)).code).toBe("camera_offline");
    expect(w.ptz()).toEqual({ pan: 0, tilt: 0 });
  });

  it("answers not_supported when the stream server cannot pan", async () => {
    expect((await runErr("camera.ptz.move", { camera: "Nursery", direction: "left" }, demoEngine({ streams: noStreams }))).code).toBe("not_supported");
  });
});

describe("camera.ptz.goto", () => {
  it("points a Pan camera at a position", async () => {
    const w = world();
    const res = await runOk<PtzResult>("camera.ptz.goto", { camera: "Nursery", pan: -90, tilt: 20 }, w.engine);
    expect(res.message).toBe("Requested pan -90°, tilt 20° for Nursery.");
    expect(w.ptz()).toEqual({ pan: -90, tilt: 20 });
  });

  it("answers bad_params out of range or for a fraction", async () => {
    for (const params of [{ pan: 181, tilt: 0 }, { pan: 0, tilt: -91 }, { pan: 1.5, tilt: 0 }, { pan: 0 }]) {
      expect((await runErr("camera.ptz.goto", { camera: "Nursery", ...params })).code, JSON.stringify(params)).toBe("bad_params");
    }
  });

  it("answers not_supported and camera_offline", async () => {
    expect((await runErr("camera.ptz.goto", { camera: "Driveway", pan: 0, tilt: 0 })).code).toBe("not_supported");
    const engine = demoEngine();
    await runOk("camera.off", { camera: "Nursery", confirm: true }, engine);
    expect((await runErr("camera.ptz.goto", { camera: "Nursery", pan: 10, tilt: 0 }, engine)).code).toBe("camera_offline");
  });
});

describe("camera.ptz.home", () => {
  it("turns a Pan camera home", async () => {
    const w = world();
    await runOk("camera.ptz.goto", { camera: "Nursery", pan: 45, tilt: 10 }, w.engine);
    const res = await runOk<PtzResult>("camera.ptz.home", { camera: "Nursery" }, w.engine);
    expect(res.message).toBe("Requested that Nursery return to Home.");
    expect(w.ptz()).toEqual({ pan: 0, tilt: 0 });
  });

  it("answers bad_params, not_supported and camera_offline", async () => {
    expect((await runErr("camera.ptz.home", {})).code).toBe("bad_params");
    expect((await runErr("camera.ptz.home", { camera: "Front door" })).code).toBe("not_supported");
    const engine = demoEngine();
    await runOk("camera.off", { camera: "Nursery", confirm: true }, engine);
    expect((await runErr("camera.ptz.home", { camera: "Nursery" }, engine)).code).toBe("camera_offline");
  });
});

describe("pan and tilt through a real stream server", () => {
  it("marks Pan sources ptz=true and forwards each action", async () => {
    const backend = createDemoBackend();
    let cameras: StreamCamera[] = [];
    const sent: [string, PtzAction][] = [];
    const server: RealStreamServer = {
      ...noStreams,
      setCameras: async (list) => void (cameras = list),
      status: async () => cameras.map((c) => ({ camera: c.id, state: "live", path: "demo", route: null, codec: null, width: null, height: null, fps: null, kbps: null, viewers: 0, since: null, lastError: null })),
      ptz: async (camera, action) => void sent.push([camera, action]),
    };
    const engine = demoEngine({ backend, streams: createDemoStreams(backend, { server }) });
    await runOk("camera.ptz.move", { camera: "Nursery", direction: "up", steps: 2 }, engine);
    await runOk("camera.ptz.goto", { camera: "Nursery", pan: 5, tilt: 5 }, engine);
    await runOk("camera.ptz.home", { camera: "Nursery" }, engine);
    expect(sent).toEqual([
      [DEMO_IDS.nursery, { kind: "ptz_move", direction: "up", steps: 2 }],
      [DEMO_IDS.nursery, { kind: "ptz_goto", pan: 5, tilt: 5 }],
      [DEMO_IDS.nursery, { kind: "ptz_home" }],
    ]);
    const source = (id: string) => cameras.find((c) => c.id === id)?.source;
    expect(source(DEMO_IDS.nursery)).toMatch(/\?ptz=true$/);
    expect(source(DEMO_IDS.frontDoor)).not.toMatch(/ptz/);
  });

  it("leaves ptz off Wyze sources whose model cannot pan", () => {
    const url = sourceUrl({ ip: "192.0.2.10", p2pId: "P2P", enr: "ENR", mac: "AABBCCDDEEFF", model: "HL_CAM4", dtls: true } as Parameters<typeof sourceUrl>[0]);
    expect(url).not.toMatch(/ptz/);
  });
});
