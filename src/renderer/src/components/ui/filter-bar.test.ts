import { Cctv } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { FilterBar, FilterMultiDropdown, type FilterOption, multiSummary, pickerRows, toggleValue } from "./filter-bar";

const CAMERAS: FilterOption[] = [
  { value: "c1", label: "Front door", count: 12 },
  { value: "c2", label: "Driveway", count: 20 },
  { value: "c3", label: "Backyard" },
];

describe("pickerRows", () => {
  it("puts the any row first while the query is empty", () => {
    expect(pickerRows(CAMERAS, "", "All cameras").map((r) => r.value)).toEqual([null, "c1", "c2", "c3"]);
    expect(pickerRows(CAMERAS, "").map((r) => r.value)).toEqual(["c1", "c2", "c3"]);
  });

  it("matches labels case-insensitively and drops the any row while typing", () => {
    expect(pickerRows(CAMERAS, "  DRIVE ", "All cameras").map((r) => r.label)).toEqual(["Driveway"]);
    expect(pickerRows(CAMERAS, "zzz", "All cameras")).toEqual([]);
  });
});

describe("multiSummary", () => {
  it("shows the any label, one or two labels in option order, or a count", () => {
    expect(multiSummary([], CAMERAS, "All cameras", "cameras")).toBe("All cameras");
    expect(multiSummary(["c2"], CAMERAS, "All cameras", "cameras")).toBe("Driveway");
    expect(multiSummary(["c2", "c1"], CAMERAS, "All cameras", "cameras")).toBe("Front door, Driveway");
    expect(multiSummary(["c1", "c2", "c3"], CAMERAS, "All cameras", "cameras")).toBe("3 cameras");
  });

  it("falls back to the raw value for an option that is gone", () => {
    expect(multiSummary(["c1", "gone"], CAMERAS, "All cameras", "cameras")).toBe("Front door, gone");
  });
});

describe("toggleValue", () => {
  it("adds a missing value and removes a present one without mutating", () => {
    const start = ["a"];
    expect(toggleValue(start, "b")).toEqual(["a", "b"]);
    expect(toggleValue(start, "a")).toEqual([]);
    expect(start).toEqual(["a"]);
  });
});

describe("FilterBar", () => {
  it("shows set filters as removable chips with Clear all", () => {
    const html = renderToStaticMarkup(
      createElement(FilterBar, {
        chips: [{ key: "type", text: "Type: Person, Motion", onRemove: vi.fn() }],
        onClearAll: vi.fn(),
        children: createElement("span", null, "toolbar"),
      }),
    );
    expect(html).toContain("toolbar");
    expect(html).toContain('aria-label="Active filters"');
    expect(html).toContain('aria-label="Remove filter: Type: Person, Motion"');
    expect(html).toContain("Clear all");
  });

  it("has no chip row while nothing is set", () => {
    const html = renderToStaticMarkup(createElement(FilterBar, { chips: [], onClearAll: vi.fn(), children: "toolbar" }));
    expect(html).not.toContain("Active filters");
    expect(html).not.toContain("Clear all");
  });
});

describe("FilterMultiDropdown", () => {
  it("names itself and shows the summary on the trigger", () => {
    const html = renderToStaticMarkup(
      createElement(FilterMultiDropdown, {
        label: "Camera",
        icon: Cctv,
        values: ["c1", "c3"],
        options: CAMERAS,
        onChange: vi.fn(),
        anyLabel: "All cameras",
        plural: "cameras",
      }),
    );
    expect(html).toContain('aria-label="Camera"');
    expect(html).toContain("Front door, Backyard");
  });
});
