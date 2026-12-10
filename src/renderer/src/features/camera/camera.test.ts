/**
 * The Camera view (M4.5) over the demo backend: the route, the switcher,
 * Prev and Next, each state's look and subtitle, the control bar and the
 * Details section. Components render to static markup in node; data comes
 * from `engine.execute` on demo.
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DEMO_IDS } from "../../../../core/demo/fixtures";
import { createDemoBackend } from "../../../../core/demo";
import { stream as streamCommands } from "../../../../core/commands";
import { demoEngine, run, runOk } from "../../../../core/commands/testkit";
import type { Engine } from "../../../../core/engine";
import type { CameraView, StreamStatus } from "../../../../core/model";
import { tileLook } from "~/features/wall/cameraState";
import { withConnection } from "~/features/wall/useWebRtc";
import { ROUTES, PAGES } from "~/app/routes";
import { CameraSwitcher, stepCamera, stepList, SWITCHER_FILTER_THRESHOLD, switcherHits } from "./CameraSwitcher";
import { ControlBar, cameraSubtitle, tryPathTitle } from "./ControlBar";
import { DetailsSection, detailRows, signalBars, streamPathText } from "./DetailsSection";
import { needsHdSwitch, toggledSound, viewQuality } from "./VideoPane";

// CameraView pulls in the router and the topbar, which need a window; the view's own logic is all it is imported for.
vi.mock("~/app/router", () => ({ navigate: () => {}, pathFor: () => "", Link: () => null }));
vi.mock("~/features/shell/TopBar", () => ({ TopBarTitle: () => null, TopBarSubtitle: () => null, TopBarTools: () => null, useTopBarUpdated: () => {} }));
const { stepKey } = await import("./CameraView");

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const NOW = Date.now();

async function load(engine: Engine, id: string): Promise<{ camera: CameraView; stream: StreamStatus | undefined }> {
  const camera = await runOk<CameraView>("camera.get", { camera: id }, engine);
  const streams = await runOk<StreamStatus[]>("stream.status", { camera: id }, engine);
  return { camera, stream: streams.find((s) => s.camera === camera.id) };
}

const scenario = (name: "default" | "all_live" | "states") => demoEngine({ backend: createDemoBackend({ scenario: name }) });

describe("the route", () => {
  it("is #/camera/:id, full width under Cameras, with a built page in place of Coming soon", () => {
    const route = ROUTES.find((r) => r.id === "camera");
    expect(route).toMatchObject({ path: "/camera/:id", parent: "wall", fullWidth: true });
    expect(PAGES.camera).toBeDefined();
  });

  it("opens a camera by id or by name, and refuses an unknown one with a message the view shows", async () => {
    const engine = demoEngine();
    expect((await load(engine, DEMO_IDS.nursery)).camera.displayName).toBe("Nursery");
    expect((await load(engine, "Nursery")).camera.id).toBe(DEMO_IDS.nursery);
    const res = await run("camera.get", { camera: "no-such-camera" }, engine);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toMatch(/No camera matches/);
  });
});

describe("the switcher", () => {
  it("lists every camera in wall order with its model, and marks the open one", async () => {
    const cameras = await runOk<CameraView[]>("camera.list", {}, demoEngine());
    const nursery = cameras.find((c) => c.id === DEMO_IDS.nursery) as CameraView;
    expect(switcherHits("", cameras).map((h) => h.camera.id)).toEqual(cameras.map((c) => c.id));
    const out = html(createElement(CameraSwitcher, { camera: nursery, cameras, onPick: () => {} }));
    expect(out).toContain("Nursery: switch to another camera");
    expect(out).toContain(">Nursery<");
  });

  it("filters by name first, then by model, best match first", async () => {
    const cameras = await runOk<CameraView[]>("camera.list", {}, demoEngine());
    expect(switcherHits("nur", cameras).map((h) => h.camera.displayName)).toEqual(["Nursery"]);
    expect(switcherHits("doorbell", cameras).map((h) => h.camera.displayName)).toEqual(["Front door"]);
    expect(switcherHits("zzz", cameras)).toEqual([]);
    // The filter field shows past 10 cameras; the demo has 7.
    expect(cameras.length).toBeLessThanOrEqual(SWITCHER_FILTER_THRESHOLD);
  });
});

describe("Prev and Next", () => {
  it("step through the wall's cameras in wall order and wrap", async () => {
    const cameras = await runOk<CameraView[]>("camera.list", {}, demoEngine());
    const ids = cameras.map((c) => c.id);
    const first = ids[0] as string;
    const last = ids[ids.length - 1] as string;
    expect(stepCamera(cameras, first, 1)?.id).toBe(ids[1]);
    expect(stepCamera(cameras, first, -1)?.id).toBe(last);
    expect(stepCamera(cameras, last, 1)?.id).toBe(first);
  });

  it("skip hidden cameras, but keep the open one in place when it is hidden", async () => {
    const engine = demoEngine();
    await runOk("app.cameras.set", { camera: DEMO_IDS.garage, hidden: true }, engine);
    const cameras = await runOk<CameraView[]>("camera.list", {}, engine);
    const wall = cameras.filter((c) => !c.hidden).map((c) => c.id);
    expect(wall).not.toContain(DEMO_IDS.garage);
    for (const id of wall) expect(stepCamera(cameras, id, 1)?.id).not.toBe(DEMO_IDS.garage);
    expect(stepList(cameras, DEMO_IDS.garage).map((c) => c.id)).toContain(DEMO_IDS.garage);
    expect(stepCamera(cameras, DEMO_IDS.garage, 1)).not.toBeNull();
  });

  it("do nothing with one camera", async () => {
    const one = [await runOk<CameraView>("camera.get", { camera: DEMO_IDS.nursery }, demoEngine())];
    expect(stepCamera(one, DEMO_IDS.nursery, 1)).toBeNull();
    expect(stepCamera(one, DEMO_IDS.nursery, -1)).toBeNull();
  });

  it("are [ and ] without a modifier", () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => stepKey({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });
    expect(key("[")).toBe(-1);
    expect(key("]")).toBe(1);
    // Cmd+[ is Back on macOS.
    expect(key("[", { metaKey: true })).toBeNull();
    expect(key("]", { ctrlKey: true })).toBeNull();
    expect(key("n")).toBeNull();
  });
});

describe("states", () => {
  it("live: the picture plays and the subtitle says how", async () => {
    const { camera, stream } = await load(scenario("all_live"), DEMO_IDS.nursery);
    const look = tileLook(camera, stream, NOW);
    expect(look.picture).toBe("live");
    expect(cameraSubtitle(look, stream)).toMatch(/^Live · LAN · 720p, \d+ fps$/);
  });

  it("connecting while the window's connection comes up, whatever the server says", async () => {
    const { camera, stream } = await load(scenario("all_live"), DEMO_IDS.nursery);
    const look = withConnection(tileLook(camera, stream, NOW), "connecting", camera.displayName);
    expect(look.overlay).toBe("Connecting…");
    expect(cameraSubtitle(look, stream)).toBe("Connecting…");
  });

  it("Camera off: the watermark with Turn on, and the subtitle says Camera off", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.livingRoom);
    const look = tileLook(camera, stream, NOW);
    expect(look).toMatchObject({ picture: "none", action: "turn_on", watermark: { title: "Camera off" } });
    expect(cameraSubtitle(look, stream)).toBe("Camera off");
  });

  it("Not supported: the watermark names the model, no action", async () => {
    const { camera, stream } = await load(scenario("states"), DEMO_IDS.shed);
    const look = tileLook(camera, stream, NOW);
    expect(look).toMatchObject({ picture: "none", action: null, watermark: { title: "Not supported", detail: "Generic RTSP is not supported yet" } });
    expect(cameraSubtitle(look, stream)).toBe("Not supported");
  });

  it("Offline: the watermark with Retry", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.garage);
    const look = tileLook(camera, stream, NOW);
    expect(look).toMatchObject({ picture: "none", action: "retry" });
    expect(cameraSubtitle(look, stream)).toBe("Offline");
  });
});

describe("the control bar", () => {
  const bar = (over: Partial<Parameters<typeof ControlBar>[0]> = {}) => {
    const props: Parameters<typeof ControlBar>[0] = {
      look: { state: "live", look: "live", motion: false, picture: "live", overlay: null, watermark: null, action: null, label: "Nursery, live" },
      playing: true,
      muted: true,
      onToggleMute: () => {},
      volume: 1,
      onVolume: () => {},
      quality: "hd",
      onQuality: () => {},
      snapshot: { title: "Snapshot comes in a later milestone" },
      fullscreen: false,
      onFullscreen: () => {},
      ...over,
    };
    return html(createElement(ControlBar, props));
  };

  it("shows the state, Mute, volume, Quality, Snapshot (disabled until its command lands) and Full screen", () => {
    const out = bar();
    expect(out).toContain("Live");
    expect(out).toContain('aria-label="Unmute"');
    expect(out).toContain('aria-label="Volume"');
    expect(out).toContain('aria-label="Quality"');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*title="Snapshot comes in a later milestone"/);
    expect(out).toContain('aria-label="Full screen"');
  });

  it("an offline camera that offers the cloud path gets Try Wyze cloud", async () => {
    // The demo Garage is offline on LAN and offers both paths.
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.garage);
    expect(camera.path.offered).toContain("webrtc");
    const look = tileLook(camera, stream, NOW);
    expect(look.tryPath).toEqual({ camera: DEMO_IDS.garage, path: "webrtc" });
    const out = bar({ look, playing: false });
    expect(out).toContain("Try Wyze cloud");
    expect(out).toContain(`title="${tryPathTitle("webrtc")}"`);
    expect(tryPathTitle("webrtc")).toMatch(/goes through the internet/);
  });

  it("Try Wyze cloud is hidden where the camera does not offer the cloud path, once pinned, and on a live camera", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.garage);
    const lanOnly = tileLook({ ...camera, path: { ...camera.path, offered: ["tutk"] } }, stream, NOW);
    expect(lanOnly.action).toBe("retry");
    expect(lanOnly.tryPath).toBeNull();
    expect(bar({ look: lanOnly, playing: false })).not.toContain("Try ");
    const noPaths = tileLook({ ...camera, capabilities: camera.capabilities.filter((c) => c !== "stream_path") }, stream, NOW);
    expect(noPaths.tryPath).toBeNull();
    expect(bar()).not.toContain("Try ");
  });

  it("Try Wyze cloud pins the path with stream.path.set (a write), and then the button goes", async () => {
    const engine = demoEngine();
    expect(streamCommands.find((c) => c.id === "stream.path.set")?.effect).toBe("write");
    const res = await run("stream.path.set", { camera: DEMO_IDS.garage, path: "webrtc" }, engine);
    expect(res.ok).toBe(true);
    const after = await load(engine, DEMO_IDS.garage);
    expect(after.camera.path.override).toBe("webrtc");
    expect(tileLook(after.camera, after.stream, NOW).tryPath ?? null).toBeNull();
  });

  it("hides Quality and Snapshot for a camera without them, and disables sound with no picture", () => {
    const out = bar({ quality: null, snapshot: null, playing: false });
    expect(out).not.toContain('aria-label="Quality"');
    expect(out).not.toContain("Snapshot");
    expect(out).toMatch(/<button[^>]*aria-label="Unmute"[^>]*disabled=""/);
  });

  it("Mute and M share one toggle: unmuting at zero volume brings the sound back", () => {
    expect(toggledSound({ muted: true, volume: 0.5 })).toEqual({ muted: false, volume: 0.5 });
    expect(toggledSound({ muted: false, volume: 0.5 })).toEqual({ muted: true, volume: 0.5 });
    // The slider dragged to zero: unmuting (button or M) restores audible volume.
    expect(toggledSound({ muted: true, volume: 0 })).toEqual({ muted: false, volume: 1 });
    expect(toggledSound({ muted: false, volume: 0 })).toEqual({ muted: false, volume: 1 });
  });

  it("shows a saved quality: the dropdown reads app.settings.get, which the view refetches after the write", async () => {
    const engine = scenario("all_live");
    await runOk("stream.quality.set", { camera: DEMO_IDS.nursery, quality: "sd" }, engine);
    const settings = await runOk<{ cameras: Record<string, { quality?: "hd" | "sd" }> }>("app.settings.get", {}, engine);
    expect(viewQuality(settings.cameras[DEMO_IDS.nursery]?.quality)).toBe("sd");
    const view = readFileSync(new URL("./CameraView.tsx", import.meta.url), "utf8");
    expect(view).toContain('invalidate(["app.settings.get"])');
  });

  it("asks for HD unless a quality is saved, and switches a stream the wall left at SD", async () => {
    const engine = scenario("all_live");
    expect(viewQuality(undefined)).toBe("hd");
    expect(viewQuality("sd")).toBe("sd");
    await runOk("stream.quality.set", { camera: DEMO_IDS.nursery, quality: "sd", save: false }, engine);
    const { camera, stream } = await load(engine, DEMO_IDS.nursery);
    expect(stream?.height).toBe(360);
    expect(needsHdSwitch(camera, stream, undefined)).toBe(true);
    expect(needsHdSwitch(camera, stream, "sd")).toBe(false);
    await runOk("stream.quality.set", { camera: DEMO_IDS.nursery, quality: "hd", save: false }, engine);
    const after = await load(engine, DEMO_IDS.nursery);
    expect(needsHdSwitch(after.camera, after.stream, undefined)).toBe(false);
  });
});

describe("Details", () => {
  it("lists model, firmware, IP, Wi-Fi, stream path, resolution and bitrate from camera.get and stream.status", async () => {
    const { camera, stream } = await load(scenario("all_live"), DEMO_IDS.nursery);
    const rows = Object.fromEntries(detailRows(camera, stream).map((r) => [r.label, r]));
    expect(rows.Model?.value).toBe("Cam Pan v3");
    expect(rows.Firmware?.value).toBe(camera.firmware);
    expect(rows["IP address"]).toMatchObject({ value: "192.0.2.24", mono: true });
    expect(rows["Wi-Fi signal"]).toMatchObject({ value: "-51 dBm", bars: 4 });
    expect(rows["Stream path"]?.value).toBe("LAN");
    expect(rows.Why?.value).toBe("The usual path for Cam Pan v3");
    // The demo varies its frame rate a little, as a real stream does.
    expect(rows.Resolution?.value).toMatch(/^1280 x 720, \d+ fps$/);
    expect(rows.Bitrate?.value).toMatch(/kbps$/);
    const out = html(createElement(DetailsSection, { camera, stream }));
    for (const label of ["Model", "Firmware", "IP address", "Wi-Fi signal", "Stream path", "Resolution", "Bitrate"]) expect(out).toContain(`>${label}<`);
    expect(out).toContain('aria-label="Copy IP address"');
  });

  it("shows - for what a camera with no picture or no figure does not report", async () => {
    const { camera, stream } = await load(scenario("states"), DEMO_IDS.shed);
    const rows = Object.fromEntries(detailRows(camera, stream).map((r) => [r.label, r.value]));
    expect(rows.Firmware).toBe("-");
    expect(rows["Wi-Fi signal"]).toBe("-");
    // The path the server reports still shows, without a route.
    expect(rows["Stream path"]).toBe("RTSP");
    expect(rows.Resolution).toBe("-");
    expect(rows.Bitrate).toBe("-");
    const garage = await load(demoEngine(), DEMO_IDS.garage);
    expect(garage.stream?.state).toBe("offline");
    expect(streamPathText(garage.stream)).toBe("LAN");
    expect(streamPathText(undefined)).toBe("-");
  });

  it("shows the cloud path, its route and the fallback reason (Driveway moved after 5 failed LAN tries)", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.driveway);
    expect(stream).toMatchObject({ path: "webrtc", reason: "fallback" });
    const rows = Object.fromEntries(detailRows(camera, stream).map((r) => [r.label, r]));
    expect(rows["Stream path"]?.value).toBe("Wyze cloud, LAN");
    expect(rows.Why).toMatchObject({ value: "Switched to Wyze cloud after 5 failed LAN tries; LAN again after a restart", wrap: true });
    const out = html(createElement(DetailsSection, { camera, stream }));
    expect(out).toContain(">Why<");
    expect(out).toContain("Switched to Wyze cloud after 5 failed LAN tries");
    // Its badge and subtitle say Cloud.
    expect(cameraSubtitle(tileLook(camera, stream, NOW), stream)).toMatch(/^Live · Cloud · /);
  });

  it("names a route over the internet and a relay", () => {
    const base = { camera: "x", state: "live", path: "webrtc", reason: "model", route: "direct", codec: "h264", width: 1920, height: 1080, fps: 20, kbps: 900, viewers: 1, since: null, lastError: null } as const;
    expect(streamPathText(base)).toBe("Wyze cloud, direct");
    expect(streamPathText({ ...base, route: "relay" })).toBe("Wyze cloud, relay");
    expect(streamPathText({ ...base, path: "tutk", route: "relay" })).toBe("LAN, relay");
  });

  it("turns dBm into bars", () => {
    expect([-40, -55, -60, -70, -78, -90].map(signalBars)).toEqual([4, 4, 3, 2, 1, 0]);
    expect(signalBars(null)).toBe(0);
  });
});
