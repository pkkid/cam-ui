import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import type { CameraView, SettingsSnapshot } from "../../../../../../core/model";
import { cameraCategories, searchCategories } from "../search";
import { StorageFields } from ".";

const camera = DEMO_IDS.driveway;
const backend = createDemoBackend();
const engine = demoEngine({ backend });
async function render() {
  const { fields } = await runOk<SettingsSnapshot<"storage">>("camera.sd.get", { camera }, engine);
  return renderToStaticMarkup(createElement(StorageFields, { fields, disabled: false, change: vi.fn(), retry: vi.fn() }));
}

it("only indexes storage for cameras with a slot", async () => {
  for (const id of [camera, DEMO_IDS.shed]) {
    const categories = cameraCategories(await runOk<CameraView>("camera.get", { camera: id }, engine), false);
    expect(searchCategories(categories, "microSD recording").map(c => c.id)).toEqual(id === camera ? ["storage"] : []);
  }
});

it("labels the meter and controls and withholds editing on full, missing, unreadable or offline cards", async () => {
  const dc = backend.world.camera(camera);
  const ready = await render();
  expect(ready).toContain('aria-valuetext="86.7 GB of 128 GB used"');
  expect(ready).toContain("41.3 GB free");
  expect(ready).toContain('aria-label="Record to microSD card"');
  expect(ready).toContain('aria-label="Recording mode"');
  for (const [card, message] of [[{ totalMb: 64000, freeMb: 0 }, "Card full"], [null, "No microSD card"],
    [{ totalMb: -1, freeMb: 3 }, "Unreadable card"]] as const) {
    dc.extras.sd = card;
    const html = await render();
    expect(html).toContain(message);
    expect(html).not.toContain('data-slot="switch"');
    if (message !== "Card full") expect(html).not.toContain("MB free");
  }
  dc.camera.online = false;
  expect(await render()).toContain('aria-label="Retry Card status"');
});
