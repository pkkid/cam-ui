import { expect, it } from "vitest";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView } from "../../../../../../core/model";
import { cameraCategories, searchCategories } from "../search";
import { panCategory } from ".";

it("keeps the existing pad and Home on movement-only profiles and filters operations independently", async () => {
  const camera = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.nursery });
  const moves = panCategory({ ...camera, capabilities: ["ptz"] }, true);
  expect(searchCategories(moves, "ptz home")[0]?.id).toBe("pan");
  expect(moves[0]?.Page).toBeUndefined();
  for (const search of ["track motion", "rotation speed", "pan scan", "waypoints", "reset position"]) {
    expect(searchCategories(moves, search)).toEqual([]);
    expect(searchCategories(cameraCategories(camera, true), search).map(c => c.id)).toEqual(["pan"]);
  }
  const tracking = panCategory({ ...camera, capabilities: ["ptz_tracking"] }, false);
  expect(searchCategories(tracking, "track motion")[0]?.Page).toBeDefined();
  expect(searchCategories(tracking, "pan scan")).toEqual([]);
  expect(panCategory({ ...camera, capabilities: [] }, false)).toEqual([]);
});

it("offers the waypoint list without authorizing movement on a shared profile", async () => {
  const camera = DEMO_IDS.nursery;
  const shared = await runOk<CameraView>("camera.get", { camera }, demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) }));
  const categories = cameraCategories(shared, false);
  expect(searchCategories(categories, "waypoints").map(c => c.id)).toEqual(["pan"]);
  expect(searchCategories(categories, "reset position")).toEqual([]);
});
