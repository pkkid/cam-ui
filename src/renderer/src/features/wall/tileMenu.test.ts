import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../core/demo";
import { cameraStatus, isWaiting, trackWrite, WAITING_AFTER_MS, WAITING_LABEL, withMissingDetails } from "~/components/ui/status";
import type { CameraView, StreamStatus } from "../../../../core/model";
import { allCommands } from "../../../../core/registry";
import { type Notify, performRun, type RunAsk } from "../palette/search";
import { MISSING_DETAILS, tileLook } from "./cameraState";
import { lightWrite, restartRequest, tileActions } from "./TileMenu";

const every = (id: string) => allCommands().some((c) => c.id === id);
const none = () => false;

const notify = (): Notify & { log: string[] } => {
  const log: string[] = [];
  let n = 0;
  const add = (kind: string) => (title: string) => (log.push(`${kind}: ${title}`), ++n);
  return { log, success: add("success"), progress: add("progress"), error: add("error"), update: (_id, kind, input) => (log.push(`${kind}: ${input.title}`), n) };
};

async function cameras(engine = demoEngine()) {
  const list = await runOk<CameraView[]>("camera.list", {}, engine);
  const by = (id: string) => list.find((c) => c.id === id) as CameraView;
  return { engine, by };
}

describe("tileActions on the demo cameras", () => {
  it("offers Snapshot, Spotlight and Restart on a live camera that has them", async () => {
    const { by } = await cameras();
    const a = tileActions(by(DEMO_IDS.driveway), every);
    expect(a.snapshot).toEqual({ shown: true, blocked: null });
    expect(a.light).toEqual({ shown: true, blocked: null, kind: "spotlight", label: "Spotlight", on: false });
    expect(a.restart).toEqual({ shown: true, blocked: null });
    expect(a.turnOn).toEqual({ shown: true, blocked: null });
  });

  it("hides each one on a camera without the capability", async () => {
    const { by } = await cameras();
    const shed = tileActions(by(DEMO_IDS.shed), every);
    for (const item of [shed.snapshot, shed.light, shed.restart]) expect(item.shown).toBe(false);
    // Camera off always shows Turn on; without power it is disabled with why.
    expect(shed.turnOn).toEqual({ shown: false, blocked: "Shed cannot be turned on from Cam UI" });
    // Front door has neither light.
    expect(tileActions(by(DEMO_IDS.frontDoor), every).light.shown).toBe(false);
  });

  it("disables Spotlight and Restart while the camera is offline or off, but not Snapshot (cloud thumbnail)", async () => {
    const { by } = await cameras();
    const garage = by(DEMO_IDS.garage);
    expect(garage.online).toBe(false);
    const off = tileActions(garage, every);
    expect(off.restart.blocked).toBe("Garage is offline");
    expect(off.snapshot.blocked).toBeNull();
    const living = tileActions(by(DEMO_IDS.livingRoom), every);
    expect(living.restart.blocked).toBe("Living room is off");
    expect(living.turnOn).toEqual({ shown: true, blocked: null });
  });

  it("disables with why when the command is missing, never with a later-milestone note", async () => {
    const { by } = await cameras();
    const a = tileActions(by(DEMO_IDS.driveway), none);
    expect(a.snapshot).toEqual({ shown: true, blocked: "Snapshot is not available" });
    expect(a.light.blocked).toBe("Spotlight is not available");
    expect(a.restart.blocked).toBe("Restart is not available");
    expect(a.turnOn.blocked).toBe("Turn on is not available");
  });

  it("reads the spotlight's state", async () => {
    const { engine, by } = await cameras();
    await runOk("camera.spotlight.set", { camera: DEMO_IDS.driveway, on: true }, engine);
    const { by: after } = await cameras(engine);
    expect(by(DEMO_IDS.driveway).settings.spotlight).toBe(false);
    expect(tileActions(after(DEMO_IDS.driveway), every).light.on).toBe(true);
  });

  it("offers Floodlight on a floodlight camera, and hides it where the camera has no floodlight", async () => {
    const { by } = await cameras();
    const backyard = by(DEMO_IDS.backyard);
    expect(backyard.capabilities).toContain("floodlight");
    expect(tileActions(backyard, every).light).toEqual({ shown: true, blocked: null, kind: "floodlight", label: "Floodlight", on: false });
    // Without the command, disabled with why; without the capability, hidden.
    expect(tileActions(backyard, none).light).toMatchObject({ shown: true, blocked: "Floodlight is not available" });
    const noFlood = { ...backyard, capabilities: backyard.capabilities.filter((c) => c !== "floodlight") };
    expect(tileActions(noFlood, every).light.shown).toBe(false);
    // Offline or off: shown, disabled with why.
    expect(tileActions({ ...backyard, online: false }, every).light.blocked).toBe("Backyard is offline");
    // A camera with both lights shows the spotlight.
    expect(tileActions({ ...backyard, capabilities: [...backyard.capabilities, "spotlight"] }, every).light.kind).toBe("spotlight");
  });
});

describe("the tile's commands on demo", () => {
  it("Turn on turns a Camera off tile back on", async () => {
    const { engine, by } = await cameras();
    expect(by(DEMO_IDS.livingRoom).state).toBe("off");
    await runOk("camera.on", { camera: DEMO_IDS.livingRoom }, engine);
    const { by: after } = await cameras(engine);
    expect(after(DEMO_IDS.livingRoom).on).toBe(true);
  });

  it("Snapshot is hidden exactly where camera.snapshot answers not_supported (saving is covered in core/commands/snapshot.test.ts)", async () => {
    const { engine, by } = await cameras();
    const res = await engine.execute("camera.snapshot", { camera: DEMO_IDS.shed });
    expect(res.ok ? null : res.error.code).toBe("not_supported");
    expect(tileActions(by(DEMO_IDS.shed), every).snapshot.shown).toBe(false);
  });

  it("Spotlight flips the light the tile shows", async () => {
    const { engine } = await cameras();
    await runOk("camera.spotlight.set", { camera: DEMO_IDS.driveway, on: true }, engine);
    await runOk("camera.spotlight.set", { camera: DEMO_IDS.driveway, on: false }, engine);
    const { by } = await cameras(engine);
    expect(tileActions(by(DEMO_IDS.driveway), every).light.on).toBe(false);
  });

  it("Floodlight's write switches the light the tile shows", async () => {
    const { engine, by } = await cameras();
    const before = by(DEMO_IDS.backyard);
    const w = lightWrite(before, tileActions(before, every).light);
    expect(w).toEqual({ id: "camera.floodlight.set", params: { camera: DEMO_IDS.backyard, on: true }, failure: "Could not change the floodlight on Backyard" });
    await runOk(w.id, w.params, engine);
    const { by: after } = await cameras(engine);
    expect(tileActions(after(DEMO_IDS.backyard), every).light.on).toBe(true);
  });

  it("Restart camera… asks first with the engine's words, and does nothing on Cancel", async () => {
    const { engine, by } = await cameras();
    const asks: RunAsk[] = [];
    const n = notify();
    const res = await performRun(restartRequest(by(DEMO_IDS.driveway)), {
      execute: (id, params) => engine.execute(id, params),
      ask: async (a) => (asks.push(a), false),
      notify: n,
    });
    expect(res).toBeNull();
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ effect: "disruptive", title: "Restart Driveway?", confirmLabel: "Restart camera" });
    expect(asks[0]?.message).toMatch(/^Restarts Driveway\./);
    expect(n.log).toEqual([]);
    const { by: after } = await cameras(engine);
    expect(after(DEMO_IDS.driveway).state).toBe("live");
  });

  it("Restart camera… restarts after the confirm", async () => {
    const { engine, by } = await cameras();
    const n = notify();
    const res = await performRun(restartRequest(by(DEMO_IDS.driveway)), {
      execute: (id, params) => engine.execute(id, params),
      ask: async () => true,
      notify: n,
    });
    expect(res?.ok).toBe(true);
    expect(n.log).toEqual(["progress: Restarting Driveway", "success: Restarting Driveway"]);
    const { by: after } = await cameras(engine);
    expect(after(DEMO_IDS.driveway).state).toBe("connecting");
  });
});

describe("the wall's tooltips", () => {
  it("say nothing about a later milestone", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".tsx"))
      .filter((f) => /later milestone/i.test(readFileSync(join(dir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("the status chip on a camera missing connection details", () => {
  it("says what the tile says, not Not supported", () => {
    const camera = { displayName: "Nursery", modelName: "Cam Pan v3", missingDetails: true, state: "unsupported" } as CameraView;
    const look = tileLook(camera, undefined, 0);
    expect(look.watermark?.title).toBe(MISSING_DETAILS);
    const chip = withMissingDetails(look);
    expect(chip.look).toBe("missing_details");
    expect(cameraStatus(chip.look).label).toBe(MISSING_DETAILS);
    // The rest of the look is the tile's.
    expect({ ...chip, look: look.look }).toEqual(look);
  });

  it("leaves a camera the stream server calls unsupported as Not supported", () => {
    const camera = { displayName: "Gate", modelName: "Doorbell", missingDetails: true, state: "unsupported" } as CameraView;
    const look = withMissingDetails(tileLook(camera, { camera: "x", state: "unsupported" } as StreamStatus, 0));
    expect(cameraStatus(look.look).label).toBe("Not supported");
    const live = withMissingDetails(tileLook({ ...camera, missingDetails: false, state: "live" } as unknown as CameraView, undefined, 0));
    expect(live.look).toBe("live");
  });
});

describe("Waiting for Wyze…", () => {
  afterEach(() => vi.useRealTimers());

  it("shows while a write has not answered after a few seconds, and goes when it answers", async () => {
    vi.useFakeTimers();
    let answer: (v: string) => void = () => {};
    const run = trackWrite(new Promise<string>((r) => (answer = r)));
    expect(isWaiting()).toBe(false);
    await vi.advanceTimersByTimeAsync(WAITING_AFTER_MS - 1);
    expect(isWaiting()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(isWaiting()).toBe(true);
    expect(WAITING_LABEL).toBe("Waiting for Wyze…");
    answer("done");
    expect(await run).toBe("done");
    expect(isWaiting()).toBe(false);
  });

  it("never shows for a write that answers in time, nor stays after one that fails", async () => {
    vi.useFakeTimers();
    expect(await trackWrite(Promise.resolve(1))).toBe(1);
    await vi.advanceTimersByTimeAsync(WAITING_AFTER_MS * 2);
    expect(isWaiting()).toBe(false);
    let fail: (e: Error) => void = () => {};
    const run = trackWrite(new Promise<void>((_, r) => (fail = r)));
    await vi.advanceTimersByTimeAsync(WAITING_AFTER_MS);
    expect(isWaiting()).toBe(true);
    fail(new Error("rate limited"));
    await expect(run).rejects.toThrow("rate limited");
    expect(isWaiting()).toBe(false);
  });

  it("wraps the Camera view's writes and the tile's light", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    expect(readFileSync(join(dir, "CameraTile.tsx"), "utf8")).toMatch(/trackWrite\(execute\(/);
    expect(readFileSync(join(dir, "../camera/CameraView.tsx"), "utf8")).toMatch(/trackWrite\(execute\(/);
    expect(readFileSync(join(dir, "../shell/TopBar.tsx"), "utf8")).toMatch(/<WaitingHint \/>/);
  });
});
