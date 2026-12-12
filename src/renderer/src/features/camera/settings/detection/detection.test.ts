import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView } from "../../../../../../core/model";
import { cameraCategories, searchCategories } from "../search";
import { runCameraWrite } from "../useCameraWrite";
import { onRangeCommit, request, Sensitivity, zoneLink } from ".";

const get = (camera: string) => runOk<CameraView>("camera.get", { camera });

it("indexes only supported controls and leaves the master with the shared control renderer", async () => {
  const camera = await get(DEMO_IDS.driveway);
  const categories = cameraCategories(camera, false);
  const detection = categories.find(c => c.id === "detection")!;
  expect(detection.controls?.map(c => c.key)).toEqual(["motionDetection"]);
  expect(detection.Page).toBeDefined();
  for (const term of ["sound sensitivity", "motion tagging", "warning sound", "voice"]) {
    expect(searchCategories(categories, term)).toEqual([detection]);
  }
  expect(searchCategories(cameraCategories(await get(DEMO_IDS.nursery), true), "warning")).toEqual([]);
  expect(searchCategories(cameraCategories(await get(DEMO_IDS.shed), false), "detection")).toEqual([]);
});

it("labels the slider with its reported bounds and current step", () => {
  const html = renderToStaticMarkup(createElement(Sensitivity, {
    title: "Motion sensitivity", field: { availability: "supported", value: 5, min: 1, max: 9, step: 2 },
    disabled: false, commit: vi.fn(),
  }));
  for (const attr of ['type="range"', 'aria-label="Motion sensitivity"', 'min="1"', 'max="9"', 'step="2"', 'value="5"']) {
    expect(html).toContain(attr);
  }
});

it("uses the engine prompt for cancellation, sends once on approval and selects silently", async () => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const camera = await get(DEMO_IDS.driveway);
  const write = vi.spyOn(backend, "setDetection");
  const action = vi.spyOn(backend, "runAction");
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const deps = { execute: engine.execute, confirm, failed: vi.fn() };
  const enable = request(camera, "motionWarning", false, true);
  expect(await runCameraWrite(deps, enable)).toBeNull();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: "Enable motion warning on Driveway?", effect: "disruptive", message: expect.stringContaining("audible"),
  }));
  expect(write).not.toHaveBeenCalled();
  await runCameraWrite(deps, enable);
  expect(write).toHaveBeenCalledExactlyOnceWith(camera.id, "motionWarning", true, false);
  await runCameraWrite(deps, request(camera, "warningSound", "voice", "tone"));
  expect(write).toHaveBeenLastCalledWith(camera.id, "warningSound", "tone", "voice");
  expect(write).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(action).not.toHaveBeenCalled();
});

it("links to the zone only when both the capability and destination are present", () => {
  const open = vi.fn();
  const link = vi.fn().mockReturnValue(open);
  expect(zoneLink(["motion_detection"], link)).toBeUndefined();
  expect(link).not.toHaveBeenCalled();
  expect(zoneLink(["detection_zone"], () => undefined)).toBeUndefined();
  expect(zoneLink(["detection_zone"], link)).toBe(open);
  expect(link).toHaveBeenCalledExactlyOnceWith("zone");
});

it("commits only the final native change, ignoring drag input, unchanged values and detached controls", () => {
  const slider = Object.assign(new EventTarget(), { valueAsNumber: 35, disabled: false });
  const commit = vi.fn();
  const detach = onRangeCommit(slider as HTMLInputElement, 35, commit);
  slider.dispatchEvent(new Event("change"));
  for (const value of [40, 45, 50]) {
    slider.valueAsNumber = value;
    slider.dispatchEvent(new Event("input"));
  }
  expect(commit).not.toHaveBeenCalled();
  slider.dispatchEvent(new Event("change"));
  detach();
  slider.dispatchEvent(new Event("change"));
  expect(commit).toHaveBeenCalledExactlyOnceWith(50);
});

it("keeps search destinations distinct across detection, lighting, recording and audio capabilities", async () => {
  const driveway = cameraCategories(await get(DEMO_IDS.driveway), false);
  const pan = cameraCategories(await get(DEMO_IDS.nursery), true);
  const floodlight = cameraCategories(await get(DEMO_IDS.backyard), false);
  const matches = (categories: typeof driveway, term: string) => searchCategories(categories, term).map(c => c.id);
  for (const [term, id] of [
    ["motion warning", "detection"], ["sound sensitivity", "detection"], ["detection zone", "zone"],
    ["smart lighting", "lights"], ["recording audio", "image"], ["continuous", "storage"], ["notify person", "rules"],
  ] as const) expect(matches(driveway, term), term).toEqual([id]);
  expect(matches(pan, "warning")).toEqual([]);
  expect(matches(pan, "brightness")).toEqual([]);
  expect(matches(pan, "sensitivity")).toEqual(["detection"]);
  expect(matches(floodlight, "ambient")).toEqual(["lights"]);
  expect(matches(floodlight, "warning")).toEqual(["detection"]);
  expect(matches(floodlight, "detection zone")).toEqual([]);
  expect(matches(driveway, "ambient")).toEqual([]);
});
