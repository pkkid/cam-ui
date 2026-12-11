/**
 * The Camera panel's Controls and Actions (M4.7) over the demo backend:
 * which rows each camera shows, each control's write through
 * `engine.execute`, the confirm for motion detection and notifications off
 * and for each disruptive action, a failed write rolling back, and the
 * camera-off state with Turn on. Components render to static markup in node.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DEMO_IDS } from "../../../../core/demo/fixtures";
import { demoEngine, runOk } from "../../../../core/commands/testkit";
import type { Engine } from "../../../../core/engine";
import type { CameraView, NightVision } from "../../../../core/model";
import type { ConfirmAsk } from "~/components/ui/confirm";
import { performRun, type Notify, type RunAsk } from "~/features/palette/search";
import { ActionsSection, actionRows, stopSirenRequest } from "./ActionsSection";
import { ControlsSection, controlRows, controlWrite, offReason, runCameraWrite, type WriteDeps } from "./ControlsSection";

const get = (engine: Engine, id: string) => runOk<CameraView>("camera.get", { camera: id }, engine);
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

/** Deps over a demo engine that answer every confirm with `answer` and record what was asked and what failed. */
function deps(engine: Engine, answer = true) {
  const asked: ConfirmAsk[] = [];
  const failures: { failure: string; detail: string }[] = [];
  const d: WriteDeps = {
    execute: (id, params) => engine.execute(id, params),
    confirm: async (ask) => (asked.push(ask), answer),
    failed: (failure, detail) => failures.push({ failure, detail }),
  };
  return { d, asked, failures };
}

/** A shown value, as the section keeps it: apply and rollback set it. */
function shown<T>(initial: T) {
  const s = { value: initial, log: [] as string[] };
  return {
    s,
    hooks: (next: T) => ({
      apply: () => ((s.value = next), s.log.push("apply")),
      rollback: () => ((s.value = initial), s.log.push("rollback")),
    }),
  };
}

describe("which controls show", () => {
  it("only the rows a camera has, in panel order", async () => {
    const engine = demoEngine();
    const titles = async (id: string) => controlRows(await get(engine, id)).map((r) => r.title);
    expect(await titles(DEMO_IDS.driveway)).toEqual(["Motion detection", "Notifications", "Night vision", "Status light", "Flip picture", "Logo", "Spotlight"]);
    expect(await titles(DEMO_IDS.backyard)).toEqual(["Motion detection", "Notifications", "Night vision", "Status light", "Flip picture", "Floodlight"]);
    // The doorbell has no flip, no light, no power and no siren.
    expect(await titles(DEMO_IDS.frontDoor)).toEqual(["Motion detection", "Notifications", "Night vision", "Status light"]);
    expect(actionRows(await get(engine, DEMO_IDS.frontDoor)).map((r) => r.key)).toEqual(["restart"]);
    expect(actionRows(await get(engine, DEMO_IDS.driveway)).map((r) => r.label)).toEqual(["Sound siren…", "Restart camera…", "Turn off camera…"]);
  });

  it("the Logo switch shows only for a camera with logo, and writes camera.logo.set", async () => {
    const engine = demoEngine();
    const driveway = await get(engine, DEMO_IDS.driveway);
    const logo = controlRows(driveway).find((r) => r.title === "Logo");
    expect(logo).toMatchObject({ needs: "logo", command: "camera.logo.set" });
    if (logo) expect(controlWrite(driveway, logo, true).params).toEqual({ camera: DEMO_IDS.driveway, enabled: true });
    for (const id of [DEMO_IDS.backyard, DEMO_IDS.frontDoor, DEMO_IDS.nursery]) {
      const camera = await get(engine, id);
      expect(camera.capabilities.includes("logo")).toBe(false);
      expect(controlRows(camera).map((r) => r.title)).not.toContain("Logo");
      expect(html(createElement(ControlsSection, { camera }))).not.toContain(">Logo<");
    }
  });

  it("hides both sections for a camera without any of them", async () => {
    const shed = await get(demoEngine({}), DEMO_IDS.shed);
    expect(controlRows(shed)).toEqual([]);
    expect(actionRows(shed)).toEqual([]);
    expect(html(createElement(ControlsSection, { camera: shed }))).toBe("");
    expect(html(createElement(ActionsSection, { camera: shed }))).toBe("");
  });

  it("renders a switch per switch row, the night vision dropdown and the Disruptive labels", async () => {
    const driveway = await get(demoEngine(), DEMO_IDS.driveway);
    const controls = html(createElement(ControlsSection, { camera: driveway }));
    expect(controls.match(/data-slot="switch"/g)).toHaveLength(6);
    expect(controls).toContain('aria-label="Night vision for Driveway"');
    for (const t of ["Motion detection", "Notifications", "Status light", "Flip picture", "Logo", "Spotlight"]) expect(controls).toContain(`>${t}<`);
    expect(controls).not.toContain("Floodlight");
    const actions = html(createElement(ActionsSection, { camera: driveway }));
    expect(actions.match(/>Disruptive</g)).toHaveLength(3);
    expect(actions).toContain("Sound siren…");
  });
});

describe("each control writes through the engine", () => {
  const cases: { camera: string; title: string; value: boolean | NightVision; setting: keyof CameraView["settings"] }[] = [
    { camera: DEMO_IDS.driveway, title: "Motion detection", value: true, setting: "motionDetection" },
    { camera: DEMO_IDS.backyard, title: "Notifications", value: true, setting: "notifications" },
    { camera: DEMO_IDS.driveway, title: "Night vision", value: "off", setting: "nightVision" },
    { camera: DEMO_IDS.driveway, title: "Status light", value: false, setting: "statusLight" },
    { camera: DEMO_IDS.driveway, title: "Flip picture", value: true, setting: "flipped" },
    { camera: DEMO_IDS.driveway, title: "Logo", value: false, setting: "logo" },
    { camera: DEMO_IDS.driveway, title: "Spotlight", value: true, setting: "spotlight" },
    { camera: DEMO_IDS.backyard, title: "Floodlight", value: true, setting: "floodlight" },
  ];
  for (const c of cases) {
    it(`${c.title} to ${String(c.value)}, shown at once, with no confirm`, async () => {
      const engine = demoEngine();
      const camera = await get(engine, c.camera);
      const row = controlRows(camera).find((r) => r.title === c.title);
      if (!row) throw new Error(`no ${c.title} row`);
      const { d, asked, failures } = deps(engine);
      const view = shown(camera.settings[c.setting]);
      expect(await runCameraWrite(d, { ...controlWrite(camera, row, c.value), ...view.hooks(c.value) })).toBe("done");
      expect(view.s).toEqual({ value: c.value, log: ["apply"] });
      expect(asked).toEqual([]);
      expect(failures).toEqual([]);
      expect((await get(engine, c.camera)).settings[c.setting]).toBe(c.value);
    });
  }
});

describe("confirms", () => {
  for (const [title, setting, ask] of [
    ["Motion detection", "motionDetection", { title: "Turn off motion detection on Driveway?", confirmLabel: "Turn off motion detection" }],
    ["Notifications", "notifications", { title: "Turn off notifications for Driveway?", confirmLabel: "Turn off notifications" }],
  ] as const) {
    it(`${title} off asks first, in yellow, with the engine's message; Cancel keeps it on`, async () => {
      const engine = demoEngine();
      const camera = await get(engine, DEMO_IDS.driveway);
      const row = controlRows(camera).find((r) => r.title === title);
      if (!row) throw new Error(`no ${title} row`);

      const no = deps(engine, false);
      const view = shown<boolean | null>(true);
      expect(await runCameraWrite(no.d, { ...controlWrite(camera, row, false), ...view.hooks(false) })).toBe("cancelled");
      expect(no.asked).toEqual([expect.objectContaining({ ...ask, effect: "write", offline: true, message: expect.stringContaining("Driveway") })]);
      expect(view.s).toEqual({ value: true, log: ["apply", "rollback"] });
      expect((await get(engine, DEMO_IDS.driveway)).settings[setting]).toBe(true);

      const yes = deps(engine, true);
      expect(await runCameraWrite(yes.d, { ...controlWrite(camera, row, false), ...view.hooks(false) })).toBe("done");
      expect(view.s.value).toBe(false);
      expect((await get(engine, DEMO_IDS.driveway)).settings[setting]).toBe(false);
    });
  }

  it("turning them back on does not ask", async () => {
    const engine = demoEngine();
    const backyard = await get(engine, DEMO_IDS.backyard);
    const row = controlRows(backyard).find((r) => r.title === "Notifications");
    if (!row) throw new Error("no Notifications row");
    const { d, asked } = deps(engine);
    expect(await runCameraWrite(d, controlWrite(backyard, row, true))).toBe("done");
    expect(asked).toEqual([]);
  });

  /** performRun's deps over a demo engine: answers every confirm with `answer`, logs asks and toasts. */
  function runDeps(engine: Engine, answer: boolean) {
    const asked: RunAsk[] = [];
    const log: string[] = [];
    const note = (kind: string) => (title: string, rest?: { detail?: string }) => (log.push(`${kind}: ${title}${rest?.detail ? ` (${rest.detail})` : ""}`), log.length);
    const notify: Notify = { success: note("success"), progress: note("progress"), error: note("error"), update: (_id, kind, input) => (log.push(`${kind}: ${input.title}`), log.length) };
    return { asked, log, deps: { execute: (id: string, params: Record<string, unknown>) => engine.execute(id, params), ask: async (a: RunAsk) => (asked.push(a), answer), notify } };
  }

  const actions = [
    { key: "siren", title: "Sound siren on Driveway?", confirmLabel: "Sound siren", message: /siren on Driveway/, done: "success: Siren sounding on Driveway" },
    { key: "restart", title: "Restart Driveway?", confirmLabel: "Restart camera", message: /^Restarts Driveway\./, done: "success: Restarting Driveway" },
    { key: "off", title: "Turn off Driveway?", confirmLabel: "Turn off camera", message: /^Turns off Driveway\./, done: "success: Turned off Driveway" },
  ] as const;
  for (const a of actions) {
    it(`${a.confirmLabel} asks as disruptive; Cancel runs nothing, confirm runs it`, async () => {
      const engine = demoEngine();
      const camera = await get(engine, DEMO_IDS.driveway);
      const row = actionRows(camera).find((r) => r.key === a.key);
      if (!row) throw new Error(`no ${a.key} action`);
      expect(row.request.effect).toBe("disruptive");

      const no = runDeps(engine, false);
      expect(await performRun(row.request, no.deps)).toBeNull();
      expect(no.asked).toEqual([{ effect: "disruptive", title: a.title, confirmLabel: a.confirmLabel, message: expect.stringMatching(a.message) }]);
      expect(no.log).toEqual([]);
      expect((await get(engine, DEMO_IDS.driveway)).on).toBe(true);

      const yes = runDeps(engine, true);
      expect((await performRun(row.request, yes.deps))?.ok).toBe(true);
      expect(yes.log).toContain(a.done);
      if (a.key === "off") expect((await get(engine, DEMO_IDS.driveway)).on).toBe(false);
    });
  }

  it("Stop siren is a plain write", async () => {
    const engine = demoEngine();
    const camera = await get(engine, DEMO_IDS.driveway);
    const r = runDeps(engine, true);
    expect((await performRun(stopSirenRequest(camera), r.deps))?.ok).toBe(true);
    expect(r.asked).toEqual([]);
    expect(r.log).toEqual(["success: Siren stopped on Driveway"]);
  });
});

describe("a failed write", () => {
  it("rolls the control back and says why", async () => {
    const engine = demoEngine();
    // Garage is offline: the demo refuses its writes.
    const garage = await get(engine, DEMO_IDS.garage);
    const row = controlRows(garage).find((r) => r.title === "Status light");
    if (!row) throw new Error("no Status light row");
    const { d, failures } = deps(engine);
    const view = shown<boolean | null>(true);
    expect(await runCameraWrite(d, { ...controlWrite(garage, row, false), ...view.hooks(false) })).toBe("failed");
    expect(view.s).toEqual({ value: true, log: ["apply", "rollback"] });
    expect(failures).toEqual([{ failure: "Could not change status light on Garage", detail: expect.stringContaining("offline") }]);
    expect((await get(engine, DEMO_IDS.garage)).settings.statusLight).toBe(true);
  });

  it("after a confirm rolls back too", async () => {
    const engine = demoEngine();
    const garage = await get(engine, DEMO_IDS.garage);
    const row = controlRows(garage).find((r) => r.title === "Motion detection");
    if (!row) throw new Error("no Motion detection row");
    const { d, asked, failures } = deps(engine);
    const view = shown<boolean | null>(true);
    expect(await runCameraWrite(d, { ...controlWrite(garage, row, false), ...view.hooks(false) })).toBe("failed");
    expect(asked).toHaveLength(1);
    expect(view.s).toEqual({ value: true, log: ["apply", "rollback", "apply", "rollback"] });
    expect(failures).toHaveLength(1);
  });
});

describe("camera off", () => {
  it("dims Controls with the reason, disables Actions, and Turn on brings them back", async () => {
    const engine = demoEngine();
    const off = await get(engine, DEMO_IDS.livingRoom);
    const reason = "Living room is off. Turn it on to change its controls.";
    expect(offReason(off)).toBe(reason);
    const controls = html(createElement(ControlsSection, { camera: off }));
    expect(controls).toContain('aria-disabled="true"');
    expect(controls).toContain(`title="${reason}"`);
    expect(controls).toContain("opacity-50");
    expect(controls.match(/data-disabled=""/g)?.length).toBeGreaterThan(0);
    const actions = html(createElement(ActionsSection, { camera: off }));
    expect(actions.match(/disabled=""/g)).toHaveLength(2);

    // Turn on camera in the video box runs camera.on (CameraView); a plain write.
    const { d, asked } = deps(engine);
    expect(await runCameraWrite(d, { id: "camera.on", params: { camera: off.id }, ask: { effect: "write", title: "", confirmLabel: "" }, failure: "" })).toBe("done");
    expect(asked).toEqual([]);
    const on = await get(engine, DEMO_IDS.livingRoom);
    expect(offReason(on)).toBeNull();
    expect(html(createElement(ControlsSection, { camera: on }))).not.toContain("aria-disabled");
  });
});
