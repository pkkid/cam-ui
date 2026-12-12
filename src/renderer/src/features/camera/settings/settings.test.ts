import { createElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../../core/demo";
import type { CameraView, SettingsSnapshot } from "../../../../../core/model";
import { ControlsSection } from "../ControlsSection";
import { DraftActions, leaveSettings } from "./drafts";
import { Overview } from "./Overview";
import { QuickControls } from "./QuickControls";
import { FieldRow } from "./Rows";
import { cameraCategories, searchCategories } from "./search";

const get = (camera: string) => runOk<CameraView>("camera.get", { camera }, demoEngine());

describe("the current camera's categories", () => {
  it("indexes the camera's actual controls, actions and details, including multiword aliases", async () => {
    const door = cameraCategories(await get(DEMO_IDS.frontDoor), false);
    const driveway = cameraCategories(await get(DEMO_IDS.driveway), false);
    const nursery = cameraCategories(await get(DEMO_IDS.nursery), true);
    for (const word of ["siren", "power", "spotlight", "logo", "rotate", "pan"]) {
      expect(searchCategories(door, word)).toEqual([]);
    }
    expect(searchCategories(nursery, "ptz home").map(c => c.id)).toEqual(["pan"]);
    expect(searchCategories(driveway, "   LOGO   night ").map(c => c.id)).toEqual(["image"]);
    expect(searchCategories(driveway, "rotate 180").map(c => c.id)).toEqual(["image"]);
    expect(searchCategories(door, "firmware restart").map(c => c.id)).toEqual(["device"]);
    expect(searchCategories(door, "  ")).toEqual(door);
    expect(cameraCategories(await get(DEMO_IDS.shed), false).map(c => c.id)).toEqual(["device"]);
  });

  it("shows an empty result, never demo controls or unavailable destinations", async () => {
    const categories = cameraCategories(await get(DEMO_IDS.frontDoor), false);
    const render = (query: string) => html(createElement(Overview, { categories, query, open: vi.fn(), setQuery: vi.fn() }));
    expect(render("")).toContain('aria-label="Find a setting"');
    expect(render("")).not.toContain("Floodlight");
    expect(render("siren")).toContain("No matching settings on this camera.");
    expect(render("siren")).not.toContain("data-category");
    expect(render("motion")).toContain('data-category="detection"');
    expect(render("motion")).not.toContain('data-category="alerts"');
  });

  it("renders only the selected controls and gives missing values a read-only retry", async () => {
    const camera = await get(DEMO_IDS.driveway);
    const group = cameraCategories(camera, false).find(c => c.id === "alerts")!;
    const render = (available = true) => {
      const state = {
        hidden: false, saving: false, loading: false, change: vi.fn(), refresh: vi.fn(),
        field: available ? { availability: "supported" as const, value: false } : undefined,
      };
      return html(createElement(QuickControls.Provider, { value: { notifications: state, motionDetection: state } },
        createElement(ControlsSection, { camera, rows: group.controls, retry: vi.fn() })));
    };
    expect(render()).toContain('aria-labelledby="control-notifications"');
    expect(render()).not.toContain("control-motionDetection");
    expect(render(false)).toContain('aria-label="Retry Notifications"');
    expect(render(false)).not.toContain('data-slot="switch"');
  });
});

describe("typed field availability", () => {
  type Notifications = SettingsSnapshot<"alerts">["fields"]["notifications"];
  function render(field: Notifications) {
    const snapshot: SettingsSnapshot<"alerts"> = {
      camera: DEMO_IDS.driveway, group: "alerts", fields: { notifications: field },
      stale: false, readAt: "2026-12-11T18:00:00Z",
    };
    return html(createElement(FieldRow<Notifications>, {
      title: "Notifications", field: snapshot.fields.notifications, retry: vi.fn(),
      children: f => f.value ? "Enabled" : "Disabled",
    }));
  }
  it("only supplies a control for an editable value", () => {
    expect(render({ availability: "supported", value: false })).toContain("Disabled");
    for (const availability of ["unsupported", "unknown", "unentitled"] as const) {
      expect(render({ availability })).toBe("");
    }
    const view = render({ availability: "read_only", reason: "permission", value: true });
    expect(view).toContain(">On<");
    expect(view).toContain("only view");
    expect(view).not.toContain("Enabled");
    expect(render({ availability: "unavailable", reason: "read_failed" })).toContain(">Retry<");
    expect(render({ availability: "unavailable", reason: "session_required" })).toContain("live connection");
  });
});

describe("drafts", () => {
  it("only continues a pending navigation after explicit discard", async () => {
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const switchCamera = vi.fn();
    await leaveSettings(true, "Driveway", confirm, switchCamera);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Discard changes to Driveway?" }));
    expect(switchCamera).not.toHaveBeenCalled();
    await leaveSettings(true, "Driveway", confirm, switchCamera);
    expect(switchCamera).toHaveBeenCalledTimes(1);
    await leaveSettings(false, "Driveway", confirm, switchCamera);
    expect(switchCamera).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("shows draft and pending states separately, and prevents duplicate submissions", () => {
    const render = (saving: boolean) => html(createElement(DraftActions, { dirty: true, saving, onCancel: vi.fn(), onSave: vi.fn() }));
    expect(render(false)).toContain("Unsaved changes");
    expect(render(true)).toContain("Saving…");
    expect(render(true).match(/ disabled=""/g)).toHaveLength(2);
  });
});
