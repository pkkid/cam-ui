import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { runOk } from "../../../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView } from "../../../../../../core/model";
import { QuickControls } from "../QuickControls";
import { cameraCategories, searchCategories } from "../search";
import type { CameraSwitch } from "../useCameraWrite";
import type { Rules } from "../rules/choices";
import { AlertsPage, NotifyFor } from "./AlertsPage";

const control: CameraSwitch = {
  hidden: false, saving: false, loading: false, change: vi.fn(), refresh: vi.fn(),
  field: { availability: "supported", value: true },
};
const masters = { notifications: control, motionDetection: control };

it("omits missing, unavailable-to-account and unsupported alarm settings from navigation", async () => {
  const door = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.frontDoor });
  const categories = cameraCategories(door, false, masters);
  expect(categories.find(c => c.id === "alerts")?.controls?.map(row => row.key)).toEqual(["notifications"]);
  expect(searchCategories(categories, "smoke")).toEqual([]);
  expect(renderToStaticMarkup(createElement(QuickControls.Provider, { value: masters }, createElement(AlertsPage, { camera: door, link: () => undefined })))).toBe("");
  const pan = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.nursery });
  expect(searchCategories(cameraCategories(pan, true), "smoke").map(c => c.id)).toEqual(["alerts"]);
  expect(searchCategories(cameraCategories(pan, true), "carbon monoxide")).toEqual([]);
  const hidden = { ...masters, smokeAlarm: { ...control, hidden: true } };
  expect(searchCategories(cameraCategories(pan, true, hidden), "smoke")).toEqual([]);
});

it("renders read-only and failed reads without switches and retains independent alarm errors", async () => {
  const camera = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.driveway });
  const render = (smokeAlarm: CameraSwitch, coAlarm: CameraSwitch) => renderToStaticMarkup(
    createElement(QuickControls.Provider, { value: { ...masters, smokeAlarm, coAlarm } }, createElement(AlertsPage, { camera, link: () => undefined })),
  );
  const readOnly = render({ ...control, field: { availability: "read_only", value: true, reason: "permission" } },
    { ...control, field: { availability: "unavailable", reason: "read_failed" } });
  expect(readOnly).toContain("only view");
  expect(readOnly).toContain("Retry CO alarm sound");
  expect(readOnly).not.toContain('data-slot="switch"');
  const failure = render({ ...control, edit: { confirmed: true, draft: false,
    error: { code: "brand_error", message: "Could not verify" } } }, control);
  expect(failure).toContain("Refresh Smoke alarm sound");
  expect(failure).toContain("Last confirmed On. Requested Off.");
  expect(failure).toContain('aria-labelledby="control-coAlarm"');
});

it("uses confirmed masters with the saved rules, distinguishing paused, empty and unknown", async () => {
  const camera = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.driveway });
  const snapshot = await runOk<Rules>("camera.settings.get", { camera: camera.id, group: "rules" });
  const render = (notifications: CameraSwitch, motionDetection: CameraSwitch, rules = snapshot) => renderToStaticMarkup(
    createElement(QuickControls.Provider, { value: { notifications, motionDetection } },
      createElement(NotifyFor, { camera, snapshot: rules, loading: false, retry: vi.fn() })),
  );
  const pending = { ...control, saving: true, edit: { confirmed: true, draft: false } };
  const off = { ...control, edit: { confirmed: false, draft: false } };
  expect(render(pending, control)).toContain("Person, Package");
  expect(render(off, control)).toContain("Notifications are off");
  expect(render(control, off)).toContain("No active event alerts");
  expect(render(control, off)).toContain("Motion alerts are paused");
  expect(render(control, { ...control, field: undefined })).toContain("Unavailable");
  expect(render(control, control, { ...snapshot, stale: true })).toContain("Retry Notify for");
  expect(render({ ...off, readError: { code: "brand_error", message: "Unavailable" } }, control)).toContain("Unavailable");
  if (snapshot.fields.notify.availability !== "supported") throw new Error("Missing demo choices");
  snapshot.fields.notify.value = [];
  expect(render(control, control)).toContain("No active event alerts");
  snapshot.fields.notify.value = ["person", "sound"];
  expect(render(control, off)).toContain("Sound");
  expect(render(control, off)).not.toContain("Person");
  expect(render(control, control)).toContain("Person, Sound");
});
