import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView, SettingsSnapshot } from "../../../../../../core/model";
import { cameraCategories, searchCategories } from "../search";
import { StoragePage } from "../storage";
import { ImageControls } from "./ImagePage";

vi.mock("~/app/useCommand", () => ({ useQuery: () => ({ loading: true }) }));

async function fixture(camera: string = DEMO_IDS.driveway, shared = false) {
  const engine = demoEngine({ backend: createDemoBackend({ readOnlyCamera: shared ? camera : undefined }) });
  const view = await runOk<CameraView>("camera.get", { camera }, engine);
  const { fields } = await runOk<SettingsSnapshot<"image">>("camera.settings.get", { camera, group: "image" }, engine);
  const render = () => renderToStaticMarkup(createElement(ImageControls, { camera: view, fields, busy: false, change: vi.fn(), retry: vi.fn() }));
  return { view, fields, render };
}

it("indexes only available picture and sound controls and provides a destination for Storage", async () => {
  const drive = cameraCategories((await fixture()).view, false);
  const door = cameraCategories((await fixture(DEMO_IDS.frontDoor)).view, false);
  for (const query of ["ir lights", "switch conditions", "timestamp", "rotate 180", "audio"]) {
    expect(searchCategories(drive, query).map(c => c.id)).toEqual(["image"]);
    expect(searchCategories(door, query)).toEqual([]);
  }
  // Both can trigger events on sound. Only Driveway can include audio in recordings.
  expect(searchCategories(drive, "record sound").map(c => c.id).sort()).toEqual(["image", "rules"]);
  expect(searchCategories(door, "record sound").map(c => c.id)).toEqual(["rules"]);
  expect(searchCategories(door, "led").map(c => c.id)).toEqual(["image"]);
  expect(drive.find(c => c.id === "image")?.Page).toBeDefined();
  expect(drive.find(c => c.id === "image")?.controls).toBeUndefined();
});

it("links from Storage only when recorded audio and its destination are available", async () => {
  const { view } = await fixture();
  const link = vi.fn(() => vi.fn());
  const render = (camera: CameraView, resolve = link) => renderToStaticMarkup(createElement(StoragePage, {
    camera, link: resolve, stream: undefined, overlay: null,
  }));
  expect(render(view).match(/Record sound/g)).toHaveLength(1);
  expect(link).toHaveBeenCalledWith("image");
  expect(render(view, vi.fn())).not.toContain("Record sound");
  const withoutAudio = { ...view, capabilities: view.capabilities.filter(cap => cap !== "record_sound") };
  expect(cameraCategories(withoutAudio, false).some(category => category.id === "image")).toBe(true);
  expect(render(withoutAudio)).not.toContain("Record sound");
});

it("explains dependencies and keeps the reported choices while modes are disabled", async () => {
  const { fields, render } = await fixture();
  expect(render()).toContain('aria-label="Record sound for Driveway"');
  expect(render()).toContain("Dusk switches earlier");
  fields.nightVision = { availability: "supported", value: "off", choices: ["auto", "off"] };
  expect(render()).toContain("Set night vision to Auto to choose");
  expect(render()).toContain("Set night vision to Auto or On");
  expect(render()).toContain(">Dark<");
  fields.nightVision = { availability: "unavailable", reason: "read_failed" };
  fields.logo = { availability: "unavailable", reason: "session_required" };
  fields.recordSound = { availability: "unentitled" };
  const markup = render();
  expect(markup).toContain("Retry Night vision");
  expect(markup).toContain("A live connection is needed.");
  expect(markup).not.toContain("Record sound");
  expect(markup).not.toContain(">Audio<");
});

it("shows values without editable controls for a shared camera", async () => {
  const { render } = await fixture(DEMO_IDS.driveway, true);
  const markup = render();
  expect(markup).toContain("only view");
  expect(markup).not.toContain('data-slot="switch"');
  expect(markup).not.toContain('data-slot="select-trigger"');
});
