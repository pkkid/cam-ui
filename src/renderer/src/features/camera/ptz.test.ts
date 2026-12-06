/**
 * Pan and tilt in the Camera view (M4.8): the D-pad's hold-to-repeat loop
 * and its pace, the arrow keys, the drag direction, and the section's
 * markup. Components render to static markup in node.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PtzDirection } from "../../../../core/model";
import { PtzCrosshair, PtzSection } from "./PtzSection";
import { createPtzRepeater, DRAG_DEAD_ZONE, dragDirection, PTZ_STEP_MS, ptzKey } from "./usePtz";

describe("createPtzRepeater (the D-pad, keys and drag)", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  /** A repeater over a fake camera whose steps take `stepTakes` ms. */
  function setup(stepTakes = 0, ok = true) {
    const sent: PtzDirection[] = [];
    const held: (PtzDirection | null)[] = [];
    const r = createPtzRepeater(
      (d) => {
        sent.push(d);
        return new Promise((res) => setTimeout(() => res(ok), stepTakes));
      },
      { clock: () => Date.now(), onHeld: (d) => held.push(d) },
    );
    return { r, sent, held };
  }

  it("sends one step on a tap", async () => {
    const { r, sent } = setup();
    r.start("left");
    r.stop("left");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS * 5);
    expect(sent).toEqual(["left"]);
  });

  it("repeats at the step pace while held, and stops on release", async () => {
    const { r, sent, held } = setup();
    r.start("up");
    expect(sent).toEqual(["up"]);
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS * 3 + 10);
    expect(sent).toEqual(["up", "up", "up", "up"]);
    r.stop("up");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS * 3);
    expect(sent).toHaveLength(4);
    expect(held).toEqual(["up", null]);
  });

  it("never sends a step while one is on its way (a slow camera paces itself)", async () => {
    const { r, sent } = setup(PTZ_STEP_MS * 2);
    r.start("right");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS * 2 - 1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    r.stop();
  });

  it("keeps the pace across quick presses", async () => {
    const { r, sent } = setup();
    r.start("left");
    r.stop();
    await vi.advanceTimersByTimeAsync(10);
    r.start("left");
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS);
    expect(sent).toHaveLength(2);
    r.stop();
  });

  it("follows a new direction without a second loop", async () => {
    const { r, sent } = setup();
    r.start("left");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS + 1);
    r.start("down");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS + 1);
    r.stop("left"); // letting go of a key no longer held changes nothing
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS);
    expect(sent).toEqual(["left", "left", "down", "down"]);
    r.stop();
  });

  it("stops repeating after a failed step", async () => {
    const { r, sent, held } = setup(0, false);
    r.start("up");
    await vi.advanceTimersByTimeAsync(PTZ_STEP_MS * 4);
    expect(sent).toEqual(["up"]);
    expect(held.at(-1)).toBeNull();
    expect(r.held).toBeNull();
  });
});

describe("createPtzRepeater after a failed step", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  it("ignores starts from a still-held key or drag until the press ends", async () => {
    const sent: PtzDirection[] = [];
    let ok = false;
    const r = createPtzRepeater(async (d) => (sent.push(d), ok), { clock: () => Date.now() });
    r.start("left");
    await vi.advanceTimersByTimeAsync(1);
    // Key auto-repeat and pointer moves keep calling start while the press lasts.
    for (let i = 0; i < 5; i++) {
      r.start("left");
      r.start("up");
      await vi.advanceTimersByTimeAsync(PTZ_STEP_MS);
    }
    expect(sent).toEqual(["left"]);
    // Letting go (any key up, pointer up, back in the dead zone) ends the press; the next one moves again.
    r.stop("left");
    ok = true;
    r.start("up");
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["left", "up"]);
    r.stop();
  });
});

describe("ptzKey (arrow keys)", () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ptzKey({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

  it("maps the arrows to directions", () => {
    expect([key("ArrowUp"), key("ArrowDown"), key("ArrowLeft"), key("ArrowRight")]).toEqual(["up", "down", "left", "right"]);
  });

  it("ignores other keys and modified arrows", () => {
    expect(key("a")).toBeNull();
    expect(key("[")).toBeNull();
    expect(key("ArrowUp", { ctrlKey: true })).toBeNull();
    expect(key("ArrowLeft", { metaKey: true })).toBeNull();
    expect(key("ArrowLeft", { altKey: true })).toBeNull();
    expect(key("ArrowLeft", { shiftKey: true })).toBeNull();
  });
});

describe("dragDirection (drag on the video)", () => {
  it("does nothing inside the dead zone", () => {
    expect(dragDirection(0, 0)).toBeNull();
    expect(dragDirection(DRAG_DEAD_ZONE - 1, 0)).toBeNull();
    expect(dragDirection(10, -10)).toBeNull();
  });

  it("points along the longer axis, screen y down", () => {
    expect(dragDirection(DRAG_DEAD_ZONE, 0)).toBe("right");
    expect(dragDirection(-40, 10)).toBe("left");
    expect(dragDirection(5, -40)).toBe("up");
    expect(dragDirection(-5, 40)).toBe("down");
  });
});

describe("PtzSection", () => {
  const noop = () => {};
  const render = (props: Partial<Parameters<typeof PtzSection>[0]> = {}) =>
    renderToStaticMarkup(createElement(PtzSection, { held: null, press: noop, release: noop, home: noop, disabledReason: null, ...props }));

  it("shows the D-pad with Home and the hint", () => {
    const html = render();
    expect(html).toContain("Pan and tilt");
    expect(html).toContain("Arrow keys or drag the video");
    for (const label of ["Tilt up", "Tilt down", "Pan left", "Pan right", "Home position"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).not.toContain(`disabled=""`);
  });

  it("lights the held direction", () => {
    const html = render({ held: "left" });
    expect(html.match(/data-held="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="Pan left"[^>]*data-held="true"/);
  });

  it("is dimmed and disabled with the reason when the camera is not playing", () => {
    const html = render({ disabledReason: "Nursery is not playing" });
    expect(html).toContain('title="Nursery is not playing"');
    expect(html.match(/disabled=""/g)).toHaveLength(5);
  });

  it("draws the crosshair only while dragging", () => {
    expect(renderToStaticMarkup(createElement(PtzCrosshair, { drag: null }))).toBe("");
    const html = renderToStaticMarkup(createElement(PtzCrosshair, { drag: { x: 120, y: 80, direction: "left" } }));
    expect(html).toContain('data-slot="ptz-crosshair"');
    expect(html).toContain("left:120px;top:80px");
  });
});
