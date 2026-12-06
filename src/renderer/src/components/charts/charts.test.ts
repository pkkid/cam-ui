// Ported from Mesh UI's charts.test.ts: the scale, axis and tooltip tests
// for the pieces Cam UI has (no curve, area chart or timeline), plus
// BarChart and ChartLegend rendered to markup.
import { describe, expect, it } from "vitest";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BarChart, ChartLegend } from "./BarChart";
import {
  PLACEHOLDER_SCALE,
  VIEW_HEIGHT,
  edgeLabels,
  hasData,
  heatStrength,
  nearestIndex,
  niceScale,
  seriesScale,
  slotIndex,
  valueToY,
} from "./scale";
import { placeFloating } from "./Tooltip";

/** Every tick step must be 1, 2 or 5 times a power of ten. */
function isNiceStep(step: number): boolean {
  const magnitude = 10 ** Math.floor(Math.log10(step));
  const normalized = Math.round((step / magnitude) * 1e6) / 1e6;
  return [1, 2, 5, 10].includes(normalized);
}

/** Deterministic pseudo-random values for property-style tests. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("niceScale", () => {
  it("picks 1, 2 or 5 steps with about four ticks", () => {
    expect(niceScale(100)).toEqual({ max: 100, ticks: [0, 50, 100] });
  });

  it.each([
    [1, 1, [0, 0.5, 1]],
    [7, 8, [0, 2, 4, 6, 8]],
    [9.5, 10, [0, 5, 10]],
    [18, 20, [0, 5, 10, 15, 20]],
    [43, 60, [0, 20, 40, 60]],
    [380, 400, [0, 100, 200, 300, 400]],
    [0.03, 0.03, [0, 0.01, 0.02, 0.03]],
    [1234, 1500, [0, 500, 1000, 1500]],
  ])("peak %s -> max %s", (peak, max, ticks) => {
    expect(niceScale(peak)).toEqual({ max, ticks });
  });

  it("covers the peak with nice, evenly spaced ticks for any input", () => {
    const next = rng(7);
    for (let i = 0; i < 2000; i += 1) {
      const peak = 10 ** (next() * 12 - 4) * (1 + next());
      const { max, ticks } = niceScale(peak);
      expect(max).toBeGreaterThanOrEqual(peak * (1 - 1e-9));
      expect(ticks[0]).toBe(0);
      expect(ticks[ticks.length - 1]).toBeCloseTo(max, 9);
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      expect(ticks.length).toBeLessThanOrEqual(6);
      const step = (ticks[1] ?? 0) - (ticks[0] ?? 0);
      expect(isNiceStep(step)).toBe(true);
      for (let k = 1; k < ticks.length; k += 1) {
        expect((ticks[k] ?? 0) - (ticks[k - 1] ?? 0)).toBeCloseTo(step, 9);
      }
      // The top tick is never more than one step above the peak.
      expect(max - peak).toBeLessThan(step + step * 1e-9);
    }
  });

  it("has no floating point noise in tick values", () => {
    expect(niceScale(0.7).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(niceScale(0.29).ticks).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it("returns a single zero tick for no data", () => {
    expect(niceScale(0)).toEqual({ max: 0, ticks: [0] });
    expect(niceScale(-5)).toEqual({ max: 0, ticks: [0] });
    expect(niceScale(Number.NaN)).toEqual({ max: 0, ticks: [0] });
  });
});

describe("seriesScale", () => {
  it("scales overlapping series to the largest single series, not the sum", () => {
    const scale = seriesScale([
      [10, 40, 20],
      [30, 35, 10],
    ]);
    expect(scale.max).toBe(40);
    expect(scale.labeled).toBe(true);
  });

  it("scales stacked series to the largest column total", () => {
    expect(seriesScale([[10, 40, 20], [30, 35, 10]], true).max).toBe(80);
  });

  it("falls back to unlabelled placeholder gridlines with no data", () => {
    expect(seriesScale([])).toBe(PLACEHOLDER_SCALE);
    expect(seriesScale([[0, 0, 0]])).toBe(PLACEHOLDER_SCALE);
    expect(PLACEHOLDER_SCALE.labeled).toBe(false);
    expect(hasData([[0, Number.NaN, -1]])).toBe(false);
  });
});

describe("valueToY", () => {
  it("puts zero on the bottom edge and clamps out of range values", () => {
    expect(valueToY(0, 100)).toBe(VIEW_HEIGHT);
    expect(valueToY(-10, 100)).toBe(VIEW_HEIGHT);
    expect(valueToY(500, 100)).toBe(valueToY(100, 100));
    expect(valueToY(5, 0)).toBe(VIEW_HEIGHT);
  });
});

describe("axis helpers", () => {
  it("labels only start, middle and end", () => {
    expect(edgeLabels(["a", "b", "c", "d", "e"])).toEqual(["a", "c", "e"]);
    expect(edgeLabels([])).toEqual(["", "", ""]);
  });

  it("maps pointer fractions to the nearest point or slot", () => {
    expect(nearestIndex(0, 5)).toBe(0);
    expect(nearestIndex(0.49, 5)).toBe(2);
    expect(nearestIndex(1.2, 5)).toBe(4);
    expect(nearestIndex(0.5, 1)).toBe(0);
    expect(slotIndex(0.99, 4)).toBe(3);
    expect(slotIndex(1, 4)).toBe(3);
    expect(slotIndex(0.26, 4)).toBe(1);
  });

  it("keeps heatmap strength between 8% and 96%", () => {
    expect(heatStrength(0)).toBe(8);
    expect(heatStrength(1)).toBe(96);
    expect(heatStrength(2)).toBe(96);
  });
});

describe("seriesScale with a fixed max (AreaChart `max`)", () => {
  it("scales to the max, not the data, when the data sits below it", () => {
    const data = [[931, 925, 948], [912, 905, 931]];
    expect(seriesScale(data).max).toBe(1000);
    const planned = seriesScale(data, false, 1200);
    expect(planned.max).toBeGreaterThanOrEqual(1200);
    expect(planned.ticks.at(-1)).toBe(planned.max);
    expect(planned.labeled).toBe(true);
    // The scale is the same whatever the tests were, so the chart does not jump.
    expect(seriesScale([[10, 20]], false, 1200)).toEqual(planned);
  });

  it("still fits values above the max, so nothing is clipped", () => {
    const s = seriesScale([[100, 1500]], false, 1200);
    expect(s.max).toBeGreaterThanOrEqual(1500);
  });

  it("ignores a missing or invalid max and keeps placeholders with no data", () => {
    const data = [[3, 7]];
    expect(seriesScale(data, false, null)).toEqual(seriesScale(data));
    expect(seriesScale(data, false, 0)).toEqual(seriesScale(data));
    expect(seriesScale(data, false, Number.NaN)).toEqual(seriesScale(data));
    expect(seriesScale([[0, 0]], false, 1200)).toBe(PLACEHOLDER_SCALE);
  });
});

describe("placeFloating", () => {
  it("puts a pointer tooltip 12px below and right of the pointer", () => {
    expect(placeFloating({ pointer: { x: 100, y: 100 } }, 150, 30, 1200, 800)).toEqual({ left: 112, top: 112 });
  });
  it("flips a pointer tooltip left and up near the window edge", () => {
    expect(placeFloating({ pointer: { x: 1150, y: 790 } }, 150, 30, 1200, 800)).toEqual({ left: 988, top: 748 });
  });
  it("centres an anchored tooltip above the element", () => {
    expect(placeFloating({ anchor: { left: 200, top: 100, width: 40, height: 20 } }, 100, 24, 1200, 800)).toEqual({ left: 170, top: 70 });
  });
  it("drops an anchored tooltip below when there is no room above, and keeps it in the window", () => {
    expect(placeFloating({ anchor: { left: 0, top: 10, width: 20, height: 20 } }, 100, 24, 1200, 800)).toEqual({ left: 6, top: 36 });
  });
});

describe("BarChart", () => {
  const render = (props: Partial<Parameters<typeof BarChart>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(BarChart, {
        series: [
          { id: "motion", label: "Motion", color: "var(--series-orange)", values: [2, 0, 4] },
          { id: "person", label: "Person", color: "var(--series-blue)", values: [1, 0, 0] },
        ],
        labels: ["5 PM", "6 PM", "7 PM"],
        format: (v: number) => String(v),
        ariaLabel: "Events per hour",
        hideGrid: true,
        hideYLabels: true,
        ...props,
      }),
    );

  it("stacks one box per non-zero value in its series colour", () => {
    const html = render();
    expect(html.match(/background-color:var\(--series-orange\)/g)).toHaveLength(2);
    expect(html.match(/background-color:var\(--series-blue\)/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Events per hour"');
  });

  it("scales column heights to the largest stacked total", () => {
    // Totals 3, 0, 4 on a nice max of 4: the last column is full height (minus the top headroom).
    const html = render();
    const heights = [...html.matchAll(/flex-col-reverse[^"]*" style="height:([\d.]+)%/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(3);
    expect(heights[1]).toBe(0);
    expect(heights[2]).toBeGreaterThan(heights[0]!);
    expect(heights[2]).toBeCloseTo((1 - 8 / VIEW_HEIGHT) * 100, 6);
  });

  it("draws no gridlines with hideGrid, and gridlines without it", () => {
    expect(render()).not.toContain("<line");
    expect(render({ hideGrid: false })).toContain("<line");
  });

  it("draws stubs for empty slots with zeroStubs", () => {
    expect(render({ zeroStubs: true })).toContain("h-0.5");
  });

  it("shows the empty note with no data, and only the axis labels' ends and middle", () => {
    const empty = render({ series: [{ id: "m", label: "Motion", color: "var(--series-orange)", values: [0, 0, 0] }], emptyText: "No events yet." });
    expect(empty).toContain("No events yet.");
    expect(empty).not.toContain("flex-col-reverse");
    expect(render({ labels: ["a", "b", "c", "d", "e"] })).toMatch(/<span>a<\/span><span>c<\/span><span>e<\/span>/);
  });
});

describe("ChartLegend", () => {
  it("lists each series with its swatch and formatted total", () => {
    const html = renderToStaticMarkup(
      createElement(ChartLegend, {
        items: [
          { id: "motion", label: "Motion", color: "var(--series-orange)", value: 24 },
          { id: "sound", label: "Sound", color: "var(--series-purple)" },
        ],
        format: (v: number) => `${v} events`,
      }),
    );
    expect(html).toContain("Motion");
    expect(html).toContain("24 events");
    expect(html).toContain("background-color:var(--series-purple)");
    expect(html.match(/tabular-nums/g)).toHaveLength(1);
  });
});
