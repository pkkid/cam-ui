import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { demoEngine, runOk } from "../../../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../../../core/demo";
import { SETTING_EVENT_TYPES, type CameraView } from "../../../../../../core/model";
import { valuesOf } from "../../../../../../core/settings-groups/camera-rules";
import { cameraCategories, searchCategories } from "../search";
import type { CameraSwitch } from "../useCameraWrite";
import { activeNotifications, ruleMasters, toggle, typeNames, type Rules } from "./choices";
import { Matrix } from "./Matrix";

const camera = DEMO_IDS.driveway;
const view = (camera: string) => runOk<CameraView>("camera.get", { camera });

it("indexes only the account and model's event types, including the read-only category", async () => {
  const find = async (id: string, query: string) => searchCategories(cameraCategories(await view(id), false), query).map(c => c.id);
  const shared = await runOk<CameraView>("camera.get", { camera }, demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) }));
  expect(cameraCategories(shared, false).some(c => c.id === "rules")).toBe(true);
  expect(await find(camera, "friendly faces")).toEqual(["rules"]);
  expect(await find(camera, "schedule recording")).toEqual(["rules"]);
  expect(await find(DEMO_IDS.backyard, "friendly faces")).toEqual([]);
  expect(await find(DEMO_IDS.nursery, "vehicle")).toEqual([]);
  expect(await find(DEMO_IDS.shed, "smart events")).toEqual([]);
});

it("labels both columns, retains dormant checks and mirrors the one Sound control", async () => {
  const { settings, ruleTypes } = await view(camera);
  const snapshot = await runOk<Rules>("camera.settings.get", { camera, group: "rules" });
  const value = valuesOf(snapshot.fields)!;
  const render = () => renderToStaticMarkup(
    createElement(Matrix, { types: ruleTypes!, value, settings, disabled: false, onChange: () => {} }),
  );
  const initial = render();
  for (const t of SETTING_EVENT_TYPES) {
    expect(initial).toContain(`aria-label="Record ${typeNames[t]}"`);
    expect(initial).toContain(`aria-label="Notify about ${typeNames[t]}"`);
  }
  settings.notifications = false;
  value.mode = "all";
  expect(render().match(/data-disabled=""/g)?.length).toBeGreaterThanOrEqual(13);
  expect(value.record).not.toContain("other_motion");
  expect(value.notify).toEqual(["person", "package"]);
  value.sound = true;
  expect(render()).toMatch(/<[^>]*aria-checked="true"[^>]*aria-label="Record Sound"|<[^>]*aria-label="Record Sound"[^>]*aria-checked="true"/);
});

it("shares the saved Notify summary with Alerts, independent of the recording column", async () => {
  const engine = demoEngine();
  const target = await view(camera);
  const snapshot = await runOk<Rules>("camera.settings.get", { camera, group: "rules" }, engine);
  const expected = valuesOf(snapshot.fields)!;
  const notify = toggle(expected.notify, "sound");
  const value = { ...expected, record: [], motion: false, sound: false, notify };
  const saved = await runOk<Rules>("camera.rules.set", { camera, expected, value, confirm: true }, engine);
  expect(activeNotifications(target, saved)).toEqual(["person", "package", "sound"]);
  expect(activeNotifications(target, { ...saved, stale: true })).toBeNull();
  expect(activeNotifications(target, { ...saved, camera: "other" })).toBeNull();
  target.settings.motionDetection = null;
  expect(activeNotifications(target, saved)).toBeNull();
  target.settings.motionDetection = false;
  expect(activeNotifications(target, saved)).toEqual(["sound"]);
  target.settings.notifications = false;
  expect(activeNotifications(target, saved)).toEqual([]);
  expect(valuesOf(saved.fields)?.notify).toEqual(notify);
});

it("uses the confirmed quick controls for the matrix and summary while the list lags", async () => {
  const target = await view(camera);
  const snapshot = await runOk<Rules>("camera.settings.get", { camera, group: "rules" });
  const state: CameraSwitch = {
    hidden: false, saving: false, loading: false, change: vi.fn(), refresh: vi.fn(),
    field: { availability: "supported", value: true },
  };
  const quick = { notifications: { ...state }, motionDetection: { ...state } };
  const summary = () => activeNotifications(target, snapshot, ruleMasters(quick));
  expect(summary()).toEqual(["person", "package"]);
  quick.notifications.edit = { confirmed: true, draft: false };
  quick.notifications.saving = true;
  expect(summary()).toEqual(["person", "package"]);
  quick.notifications.saving = false;
  quick.notifications.edit.confirmed = false;
  expect(summary()).toEqual([]);
  quick.notifications.edit = undefined;
  quick.motionDetection.edit = { confirmed: false, draft: false };
  expect(ruleMasters(quick)).toEqual({ notifications: true, motionDetection: false });
  expect(summary()).toEqual([]);
  quick.motionDetection.readError = { code: "brand_error", message: "Unavailable" };
  expect(summary()).toBeNull();
  expect(ruleMasters(null)).toEqual({ notifications: null, motionDetection: null });
});
