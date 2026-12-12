import { expect, it } from "vitest";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView } from "../../../../../../core/model";
import type { Storage } from "../../../../../../core/settings-groups/camera-storage";
import { cameraCategories, searchCategories } from "../search";
import { formatRevision } from ".";

it("indexes formatting only with the grant and binds the button to a ready card on the selected camera", async () => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const camera = DEMO_IDS.driveway;
  const view = await runOk<CameraView>("camera.get", { camera }, engine);
  const other = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.backyard }, engine);
  const read = () => runOk<Storage>("camera.sd.get", { camera }, engine);
  const snapshot = await read();
  expect(searchCategories(cameraCategories(view, false), "format").map(c => c.id)).toEqual(["storage"]);
  expect(searchCategories(cameraCategories(other, false), "format")).toEqual([]);
  expect(formatRevision(view, snapshot)).toBe(1);
  expect(formatRevision(other, { ...snapshot, camera: other.id })).toBeNull();
  expect(formatRevision(view, { ...snapshot, camera: other.id })).toBeNull();
  expect(formatRevision(view, { ...snapshot, stale: true })).toBeNull();
  expect(formatRevision({ ...view, on: false }, snapshot)).toBeNull();
  expect(formatRevision({ ...view, online: false }, snapshot)).toBeNull();
  expect(formatRevision(view)).toBeNull();
  for (const card of [null, { totalMb: 1, freeMb: 0 }, { totalMb: -1, freeMb: 2 }]) {
    backend.world.camera(camera).extras.sd = card;
    expect(formatRevision(view, await read())).toBeNull();
  }
});
