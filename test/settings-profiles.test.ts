import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { toCamera } from "../src/core/brands/wyze/cameras";
import { WYZE_MODELS } from "../src/core/brands/wyze/models";
import { cameraView } from "../src/core/commands/camera";
import { memorySettings } from "../src/core/engine";
import type { StreamStatus } from "../src/core/model";
import { actionRows } from "~/features/camera/ActionsSection";
import { controlRows } from "~/features/camera/ControlsSection";
import { VideoPane } from "~/features/camera/VideoPane";
import { cameraCategories, searchCategories } from "~/features/camera/settings/search";
import { tileLook } from "~/features/wall/cameraState";

// Check the production mapper through to the rendered destinations. A demo
// with the same model number has much broader grants than these cameras.
it("keeps the settings matrix, action rows and search in sync for every mapped model", async () => {
  const settings = await memorySettings().get();
  const supported = Object.entries(WYZE_MODELS).filter(([, model]) => model.path).map(([id]) => id);
  expect(supported.sort()).toEqual([
    "WYZEC1-JZ", "WYZE_CAKP2JFUS", "HL_CAM3P", "HL_CAM4", "WYZECP1_JEF", "HL_PAN2", "HL_PAN3",
    "HL_PANP", "HL_WCO2", "HL_CFL2", "WYZEDB3", "HL_DB2",
  ].sort());
  for (const model of [...Object.keys(WYZE_MODELS), "UNKNOWN"]) {
    const device = toCamera({ product_model: model, product_type: "Camera", mac: "02AA00000001", conn_state: 1 }, "fixture")!;
    const camera = cameraView(device, settings);
    const groups = cameraCategories(camera, camera.capabilities.includes("ptz"));
    const destinations = groups.map(group => group.id);
    const hits = (term: string) => searchCategories(groups, term).map(group => group.id);
    const actions = actionRows(camera).map(row => row.needs);
    const controls = controlRows(camera).map(row => row.key).sort();
    if (!supported.includes(model)) {
      expect({ destinations, actions, controls }, model).toEqual({ destinations: ["device"], actions: [], controls: [] });
      continue;
    }
    const motion = model !== "HL_WCO2";
    const door = ["WYZEDB3", "HL_DB2"].includes(model);
    const pan = model === "HL_PAN3";
    const v3or4 = ["WYZE_CAKP2JFUS", "HL_CAM4"].includes(model);
    expect(controls, model).toEqual(motion ? ["motionDetection", "notifications"] : ["notifications"]);
    expect(destinations, model).toEqual([
      ...(motion ? ["detection"] : []), "alerts", ...(pan ? ["pan"] : []), ...(door ? ["doorbell"] : []), "advanced", "device",
    ]);
    expect(actions, model).toEqual([
      ...(v3or4 ? ["siren"] : []),
      ...(v3or4 || ["WYZEC1-JZ", "WYZECP1_JEF", "WYZEDB3"].includes(model) ? ["restart"] : []),
      ...(!door ? ["power"] : []),
    ]);
    expect(hits("access history"), model).toEqual(model === "HL_CAM4" ? ["device"] : []);
    expect(hits("sync time"), model).toEqual(v3or4 ? ["advanced"] : []);
    expect(hits("rtsp"), model).toEqual(["WYZEC1-JZ", "WYZE_CAKP2JFUS", "WYZECP1_JEF", "HL_PAN3"].includes(model) ? ["advanced"] : []);
    expect(hits("phone calls"), model).toEqual(door ? ["doorbell"] : []);
    expect(hits("quick responses"), model).toEqual(model === "WYZEDB3" ? ["doorbell"] : []);
    for (const term of ["lamp", "zone", "sensitivity", "smoke", "record sound", "friendly faces", "format", "chime", "Pan Scan"]) {
      expect(hits(term), model + " / " + term).toEqual([]);
    }
  }
});

it("offers Retry without an invented picture or editable overlay when a supported camera has no frames", async ({ onTestFinished }) => {
  vi.stubGlobal("document", { hidden: false });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const device = toCamera({ product_model: "HL_CAM4", product_type: "Camera", mac: "02AA00000001", conn_state: 1 }, "fixture")!;
  const camera = cameraView(device, await memorySettings().get());
  const stream: StreamStatus = {
    camera: camera.id, state: "offline", path: "tutk", route: null, codec: null, width: null, height: null,
    fps: null, kbps: null, viewers: 0, since: null, lastError: { code: "timeout", message: "timeout", at: new Date().toISOString() },
  };
  const html = renderToStaticMarkup(createElement(VideoPane, {
    camera, stream, look: tileLook(camera, stream, Date.now()), savedQuality: undefined,
    onQuality: () => {}, onRetry: () => {}, retrying: false, snapshot: null,
  }));
  expect(html).toContain("No video");
  expect(html).toContain("Retry");
  expect(html).not.toMatch(/<img|<source|poster=|src=|url\(|data-video-overlay/);
  expect(html).toMatch(/<canvas[^>]*invisible/);
  expect(html).toMatch(/<video[^>]*invisible/);
});
