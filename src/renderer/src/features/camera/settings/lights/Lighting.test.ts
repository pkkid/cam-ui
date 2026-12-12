import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView, SettingsSnapshot } from "../../../../../../core/model";
import { currentPolicy, type LightPolicy } from "../../../../../../core/settings-groups/camera-lights";
import { cameraCategories, searchCategories } from "../search";
import { PolicyRows } from "./Lighting";

const engine = demoEngine({ backend: createDemoBackend({ scenario: "all_live" }) });
const get = (camera: string) => runOk<CameraView>("camera.get", { camera }, engine);
async function render(camera: string, patch: Partial<LightPolicy> = {}) {
  const { fields } = await runOk<SettingsSnapshot<"lights">>("camera.settings.get", { camera, group: "lights" }, engine);
  const value = { ...currentPolicy(fields)!, ...patch };
  return renderToStaticMarkup(createElement(PolicyRows, { fields, value, edit: vi.fn(), disabled: false }));
}

it("indexes only available controls, including a policy without an output switch", async () => {
  const camera = await get(DEMO_IDS.driveway);
  const search = (word: string) => searchCategories(cameraCategories(camera, false), word).map(c => c.id);
  expect(search("spotlight brightness")).toEqual(["lights"]);
  expect(search("custom smart")).toEqual(["rules", "lights"]);
  expect(search("smart lighting")).toEqual(["lights"]);
  expect(search("ambient")).toEqual([]);
  camera.capabilities = camera.capabilities.filter(c => c !== "spotlight");
  expect(search("spotlight")).toEqual([]);
  expect(cameraCategories(camera, false).find(c => c.id === "lights")?.controls).toEqual([]);
  expect(search("manual")).toEqual(["lights"]);
  camera.capabilities = camera.capabilities.filter(c => c !== "light_policy");
  expect(search("lighting")).toEqual([]);
  const garage = cameraCategories(await get(DEMO_IDS.garage), false);
  expect(searchCategories(garage, "smart").map(c => c.id)).toEqual(["rules"]);
  expect(searchCategories(cameraCategories(await get(DEMO_IDS.backyard), false), "ambient floodlight")).toHaveLength(1);
});

it("labels each choice and hides ambient, custom and automatic fields when inapplicable", async () => {
  const spotlight = await render(DEMO_IDS.driveway);
  expect(spotlight).not.toContain("Ambient light");
  for (const name of ["Mode", "Brightness", "Turn on for", "Person", "Friendly faces", "Vehicle", "Pet", "Package", "Other motion"]) {
    expect(spotlight).toContain(`aria-label="${name}"`);
  }
  expect(spotlight).not.toContain("Sound");
  expect(await render(DEMO_IDS.backyard)).toContain('aria-label="Ambient light"');
  expect(await render(DEMO_IDS.driveway, { mode: "manual" })).not.toMatch(/Turn on for|Custom triggers/);
  expect(await render(DEMO_IDS.driveway, { trigger: "smart", custom: [] })).not.toContain("Custom triggers");
  expect(await render(DEMO_IDS.garage)).not.toMatch(/Smart events|Custom/);
});
