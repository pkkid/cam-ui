import { createElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { runOk } from "../../../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../../../core/demo";
import type { CameraView } from "../../../../../../core/model";
import { actionRows } from "../../ActionsSection";
import { cameraCategories, searchCategories } from "../search";
import { QuickControls } from "../QuickControls";
import type { CameraSwitch } from "../useCameraWrite";
import { DoorbellPage, PausedPush } from ".";

const get = (camera: string) => runOk<CameraView>("camera.get", { camera });
const hits = (camera: CameraView, query: string) =>
  searchCategories(cameraCategories(camera, false), query).map(category => category.id);

it("indexes only offered doorbell fields and keeps power out of the standard panel", async () => {
  const door = await get(DEMO_IDS.frontDoor);
  for (const term of ["chime", "ring notifications", "VOIP", "phone calls", "quick responses"]) {
    expect(hits(door, term)).toContain("doorbell");
  }
  expect(hits(door, "power")).toEqual([]);
  expect(actionRows(door).map(a => a.key)).toEqual(["restart"]);
  expect(hits(door, "turn off camera")).toEqual([]);
  expect(hits(await get(DEMO_IDS.driveway), "doorbell")).toEqual([]);
  door.guidance = undefined;
  door.capabilities = ["ring_notifications"];
  expect(hits(door, "chime")).toEqual([]);
  expect(hits(door, "quick responses")).toEqual([]);
  expect(hits(door, "ring")).toContain("doorbell");
  door.capabilities = ["notifications"];
  expect(hits(door, "doorbell")).toEqual([]);
  expect(hits(door, "notifications")).toContain("alerts");
});

it("renders app instructions once without a group query, switch, action, or external link", async () => {
  const camera = await get(DEMO_IDS.frontDoor);
  camera.capabilities = ["notifications"];
  camera.guidance = { app: "Wyze app", topics: [], doorbell: ["calls"] };
  expect(hits(camera, "calls")).toEqual(["doorbell"]);
  for (const term of ["chime", "quick responses", "ring notifications"]) expect(hits(camera, term)).toEqual([]);
  const page = html(createElement(DoorbellPage, { camera, stream: undefined, link: () => undefined, overlay: null }));
  expect(page).toContain("Wyze app");
  expect(page).toContain("Doorbell calls");
  expect(page).not.toMatch(/Quick responses|Retry|<button|<a |<input|Chime|Ring notifications/);
});

it("links to Notifications only when the shared push master is confirmed off", () => {
  const control: CameraSwitch = {
    hidden: false, saving: false, loading: false, change: vi.fn(), refresh: vi.fn(),
    field: { availability: "supported", value: true },
  };
  const render = (notifications: CameraSwitch) => html(createElement(QuickControls.Provider,
    { value: { notifications, motionDetection: control } }, createElement(PausedPush, { open: vi.fn() })));
  const off = { ...control, saving: true, edit: { confirmed: false, draft: true } };
  expect(render(off)).toContain("Push alerts paused");
  expect(render({ ...control, saving: true, edit: { confirmed: true, draft: false } })).toBe("");
  expect(render({ ...off, readError: { code: "brand_error", message: "Unavailable" } })).toBe("");
  expect(render({ ...off, hidden: true })).toBe("");
});
