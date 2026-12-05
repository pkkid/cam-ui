import { describe, expect, it } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { CAMERA_STATES, type StreamStatus } from "../model";
import { noStreams } from "../streams";
import { demoEngine, runErr, runOk } from "./testkit";

describe("stream.status", () => {
  it("reports every demo camera's stream", async () => {
    const list = await runOk<StreamStatus[]>("stream.status");
    expect(list).toHaveLength(7);
    for (const s of list) expect(CAMERA_STATES).toContain(s.state);
    const by = Object.fromEntries(list.map((s) => [s.camera, s]));
    expect(by[DEMO_IDS.garage]?.state).toBe("offline");
    expect(by[DEMO_IDS.livingRoom]?.state).toBe("off");
    expect(by[DEMO_IDS.frontDoor]).toMatchObject({ state: "live", route: expect.any(String), fps: expect.any(Number) });
    for (const s of list) expect(JSON.stringify(s)).not.toMatch(/demo:\/\/|wyze:\/\/|rtsp:\/\//);
  });

  it("reports one camera by id or name, the video-only one included", async () => {
    const one = await runOk<StreamStatus[]>("stream.status", { camera: "driveway" });
    expect(one.map((s) => s.camera)).toEqual([DEMO_IDS.driveway]);
    const shed = await runOk<StreamStatus[]>("stream.status", { camera: DEMO_IDS.shed });
    expect(shed.map((s) => s.camera)).toEqual([DEMO_IDS.shed]);
  });

  it("follows the demo scenario", async () => {
    const list = await runOk<StreamStatus[]>("stream.status", {}, demoEngine({ backend: createDemoBackend({ scenario: "reconnecting" }) }));
    expect(list.find((s) => s.camera === DEMO_IDS.driveway)?.state).toBe("reconnecting");
    expect(await runOk("stream.status", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }))).toEqual([]);
  });

  it("lists nothing before the stream server exists", async () => {
    expect(await runOk("stream.status", {}, demoEngine({ streams: noStreams }))).toEqual([]);
  });

  it("answers bad_params for an unknown camera or a bad param", async () => {
    expect((await runErr("stream.status", { camera: "Attic" })).code).toBe("bad_params");
    expect((await runErr("stream.status", { camera: 7 })).code).toBe("bad_params");
    expect((await runErr("stream.status", { path: "tutk" })).code).toBe("bad_params");
  });
});
