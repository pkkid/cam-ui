import { createElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoEngine, runOk } from "../../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../../core/demo";
import type { CameraView, StreamStatus } from "../../../../../core/model";
import { pathChoices } from "../../settings/logic";
import { detailRows } from "../DetailsSection";
import { AppGuidance, Device } from "./Device";
import { Playback, playbackOptions } from "./Playback";
import { cameraCategories, searchCategories } from "./search";

vi.mock(import("~/app/useCommand"), async original => ({
  ...await original(),
  useQuery: vi.fn().mockReturnValue({ loading: true }),
}));

const get = (camera: string) => runOk<CameraView>("camera.get", { camera }, demoEngine());
const hits = (camera: CameraView, query: string) => searchCategories(cameraCategories(camera, false), query).map(c => c.id);

describe("Device & access", () => {
  it("labels last known network data and drops stale video figures and routes offline", async () => {
    const camera = await get(DEMO_IDS.garage);
    const [status] = await runOk<StreamStatus[]>("stream.status", { camera: camera.id });
    const stream = { ...status!, route: "relay" as const, width: 1280, height: 720, kbps: 900 };
    const rows = Object.fromEntries(detailRows(camera, stream).map(r => [r.label, r.value]));
    expect(rows).toMatchObject({ Model: camera.modelName, Firmware: camera.firmware, "IP address": camera.lanIp,
      "Stream path": "LAN", Resolution: "-", Bitrate: "-" });
    const page = html(createElement(Device, { camera, stream, overlay: null, link: () => undefined }));
    expect(page).toContain("Offline");
    expect(page).toContain("last reported");
    expect(page).toContain('value="Garage"');
    expect(page).not.toContain("relay");
  });

  it("keeps local names available without a rename command and omits unrelated guidance", async () => {
    const camera = await get(DEMO_IDS.shed);
    expect(hits(camera, "local name")).toEqual(["device"]);
    expect(hits(camera, "sharing")).toEqual([]);
    expect(hits(camera, "RTSP")).toEqual([]);
    expect(html(createElement(AppGuidance, { camera, page: "device" }))).toBe("");
  });

  it("indexes read-only instructions only on their destination and never renders a link or control", async () => {
    const v4 = await get(DEMO_IDS.driveway);
    const v3 = await get(DEMO_IDS.backyard);
    expect(hits(v4, "access history")).toEqual(["device"]);
    expect(hits(v3, "access history")).toEqual([]);
    expect(hits(v3, "RTSP")).toEqual(["advanced"]);
    const device = html(createElement(AppGuidance, { camera: v4, page: "device" }));
    for (const title of ["Wyze app", "Firmware updates", "Sharing", "Device Access History", "Reset Services"]) expect(device).toContain(title);
    const advanced = html(createElement(AppGuidance, { camera: v3, page: "advanced" }));
    expect(advanced).toContain("RTSP");
    expect(device + advanced).not.toMatch(/<a |<button|<input|:\/\/|@/);
  });
});

describe("Advanced", () => {
  it("offers mobile clock instructions only on the intended profiles and page", async () => {
    for (const id of [DEMO_IDS.backyard, DEMO_IDS.driveway]) {
      const camera = await get(id);
      expect(hits(camera, "sync time")).toEqual(["advanced"]);
      expect(hits(camera, "clock")).toEqual(["advanced"]);
      expect(html(createElement(AppGuidance, { camera, page: "device" }))).not.toContain("Sync time");
      const page = html(createElement(AppGuidance, { camera, page: "advanced" }));
      expect(page).toContain("Sync time");
      expect(page).toContain("phone or tablet");
      expect(page.includes("RTSP")).toBe(id === DEMO_IDS.backyard);
      expect(page).not.toMatch(/<a |<button|<input|role="switch"/);
    }
    for (const id of [DEMO_IDS.nursery, DEMO_IDS.frontDoor, DEMO_IDS.shed]) {
      const camera = await get(id);
      expect(hits(camera, "sync time")).toEqual([]);
      expect(hits(camera, "clock")).toEqual([]);
      expect(html(createElement(AppGuidance, { camera, page: "advanced" }))).not.toContain("Sync time");
    }
  });

  it("explains automatic decoding only alongside playback options, without a status or switch", async () => {
    const camera = await get(DEMO_IDS.driveway);
    expect(hits(camera, "hardware decoder")).toEqual(["advanced"]);
    const page = html(createElement(Playback, { camera }));
    expect(page).toContain("Hardware decoding");
    expect(page).toContain("automatically");
    expect(page).not.toMatch(/role="switch"|data-slot="switch"|>On<|>Off</);
    const limited = await get(DEMO_IDS.shed);
    expect(hits(limited, "decoder")).toEqual([]);
    expect(html(createElement(Playback, { camera: limited }))).toBe("");
  });

  it("uses Settings paths, HD and SD, and removes missing choices from search", async () => {
    const camera = await get(DEMO_IDS.frontDoor);
    const { paths, quality } = playbackOptions(camera);
    expect(paths).toEqual(pathChoices(camera));
    expect(quality?.map(q => q.value)).toEqual(["hd", "sd"]);
    expect(hits(camera, "playback sd")).toEqual(["advanced"]);
    camera.path.offered = ["tutk"];
    expect(hits(camera, "cloud")).toEqual([]);
    expect(hits(camera, "path lan")).toEqual(["advanced"]);
    camera.capabilities = ["quality"];
    expect(playbackOptions(camera).paths).toBeNull();
    camera.capabilities = ["stream_path"];
    expect(hits(camera, "quality")).toEqual([]);
    camera.path.offered = [];
    expect(hits(camera, "advanced")).toEqual([]);
  });
});
