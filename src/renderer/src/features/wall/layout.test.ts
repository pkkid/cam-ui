import { describe, expect, it } from "vitest";

import { autoColumns, computeGrid, currentGroup, LAYOUTS, layoutFor, parseWallPrefs, spanSize, swapWrites, TILE_GAP } from "./layout";

describe("auto layout", () => {
  it("fits six cameras in three columns on a wide window, two on a squarer one", () => {
    // 1280 x 800 less the topbar and gutters is 1256 x 740: two columns of three rows give larger tiles.
    expect(computeGrid({ layout: "auto", count: 6, width: 1256, height: 740 }).columns).toBe(2);
    const grid = computeGrid({ layout: "auto", count: 6, width: 1600, height: 740 });
    expect(grid.columns).toBe(3);
    expect(grid.rows).toBe(2);
    expect(grid.scroll).toBe(false);
    expect(grid.tileHeight).toBe(Math.floor(grid.tileWidth / (16 / 9)));
    // Every row and column fits.
    expect(grid.columns * grid.tileWidth + (grid.columns - 1) * TILE_GAP).toBeLessThanOrEqual(1600);
    expect(grid.rows * grid.tileHeight + (grid.rows - 1) * TILE_GAP).toBeLessThanOrEqual(740);
  });

  it("picks the column count with the largest tiles", () => {
    // Seven cameras: 3 columns (3 rows) beats 4 columns (2 rows) only when the window is tall.
    expect(autoColumns(7, 1256, 740).columns).toBe(3);
    expect(autoColumns(7, 1900, 600).columns).toBe(4);
    expect(autoColumns(1, 1000, 600).columns).toBe(1);
    expect(autoColumns(2, 400, 900).columns).toBe(1);
    expect(autoColumns(2, 1600, 400).columns).toBe(2);
  });

  it("never scrolls, and copes with no cameras or no room", () => {
    for (let n = 0; n <= 16; n++) expect(computeGrid({ layout: "auto", count: n, width: 1200, height: 700 }).scroll).toBe(false);
    expect(computeGrid({ layout: "auto", count: 0, width: 1200, height: 700 }).rows).toBe(0);
    const none = computeGrid({ layout: "auto", count: 4, width: 0, height: -5 });
    expect(none.tileWidth).toBe(0);
    expect(none.tileHeight).toBe(0);
  });
});

describe("fixed layouts", () => {
  it("size one page of rows to the height and scroll past it", () => {
    const g2 = computeGrid({ layout: "2x2", count: 4, width: 1256, height: 740 });
    expect(g2.columns).toBe(2);
    expect(g2.scroll).toBe(false);
    expect(2 * g2.tileHeight + TILE_GAP).toBeLessThanOrEqual(740);

    const more = computeGrid({ layout: "2x2", count: 7, width: 1256, height: 740 });
    expect(more.rows).toBe(4);
    expect(more.scroll).toBe(true);
    expect(more.tileWidth).toBe(g2.tileWidth);

    expect(computeGrid({ layout: "3x3", count: 7, width: 1256, height: 740 }).scroll).toBe(false);
    expect(computeGrid({ layout: "4x4", count: 7, width: 1256, height: 740 }).columns).toBe(4);
  });

  it("gives 1 x 1 tiles the whole area and scrolls a camera at a time", () => {
    const g = computeGrid({ layout: "1x1", count: 3, width: 1256, height: 740 });
    expect(g).toMatchObject({ columns: 1, tileWidth: 1256, tileHeight: 740, fill: true, scroll: true, rows: 3 });
    expect(computeGrid({ layout: "1x1", count: 1, width: 1256, height: 740 }).scroll).toBe(false);
  });

  it("1 + 5 spans the first tile over 2 x 2 cells of three columns", () => {
    const g = computeGrid({ layout: "1+5", count: 6, width: 1256, height: 740 });
    expect(g).toMatchObject({ columns: 3, feature: 2, rows: 3, scroll: false });
    const big = spanSize(g, 2);
    expect(big.width).toBe(g.tileWidth * 2 + TILE_GAP);
    // Three rows of cells fit the height.
    expect(3 * g.tileHeight + 2 * TILE_GAP).toBeLessThanOrEqual(740);
    // A seventh camera starts a fourth row, which scrolls.
    expect(computeGrid({ layout: "1+5", count: 7, width: 1256, height: 740 })).toMatchObject({ rows: 4, scroll: true });
    // Fewer cameras keep the large tile and its rows.
    expect(computeGrid({ layout: "1+5", count: 3, width: 1256, height: 740 })).toMatchObject({ feature: 2, rows: 2, scroll: false });
    // One camera has nothing beside it, so it is a plain cell.
    expect(computeGrid({ layout: "1+5", count: 1, width: 1256, height: 740 }).feature).toBe(1);
  });

  it("1 + 7 spans the first tile over 3 x 3 cells of four columns", () => {
    const g = computeGrid({ layout: "1+7", count: 8, width: 1256, height: 740 });
    expect(g).toMatchObject({ columns: 4, feature: 3, rows: 4, scroll: false });
    expect(computeGrid({ layout: "1+7", count: 7, width: 1256, height: 740 })).toMatchObject({ rows: 4, scroll: false });
  });

  it("lists every layout with a label", () => {
    expect(LAYOUTS.map((l) => l.label)).toEqual(["Auto", "1 x 1", "2 x 2", "3 x 3", "4 x 4", "1 + 5", "1 + 7"]);
  });
});

describe("swap order", () => {
  const list = [
    { id: "a", order: null },
    { id: "b", order: null },
    { id: "c", order: null },
  ];

  it("numbers every camera after swapping two", () => {
    expect(swapWrites(list, "a", "c")).toEqual([
      { camera: "c", order: 0 },
      { camera: "b", order: 1 },
      { camera: "a", order: 2 },
    ]);
  });

  it("writes only the cameras whose order changes", () => {
    const ordered = [
      { id: "a", order: 0 },
      { id: "b", order: 1 },
      { id: "c", order: 2 },
      { id: "d", order: 3 },
    ];
    expect(swapWrites(ordered, "b", "c")).toEqual([
      { camera: "c", order: 1 },
      { camera: "b", order: 2 },
    ]);
  });

  it("does nothing for the same camera or an unknown one", () => {
    expect(swapWrites(list, "a", "a")).toEqual([]);
    expect(swapWrites(list, "a", "zz")).toEqual([]);
  });
});

describe("wall prefs", () => {
  it("reads stored prefs and drops what is malformed", () => {
    expect(parseWallPrefs(null)).toEqual({ group: null, layouts: {} });
    expect(parseWallPrefs("{not json")).toEqual({ group: null, layouts: {} });
    expect(parseWallPrefs("[1]")).toEqual({ group: null, layouts: {} });
    expect(parseWallPrefs(JSON.stringify({ group: "Outside", layouts: { "": "1+5", Outside: "2x2", Inside: "5x5" } }))).toEqual({
      group: "Outside",
      layouts: { "": "1+5", Outside: "2x2" },
    });
    expect(parseWallPrefs(JSON.stringify({ group: 3, layouts: "auto" }))).toEqual({ group: null, layouts: {} });
  });

  it("remembers the layout per group", () => {
    const prefs = parseWallPrefs(JSON.stringify({ group: null, layouts: { "": "1+5", Outside: "2x2" } }));
    expect(layoutFor(prefs, null)).toBe("1+5");
    expect(layoutFor(prefs, "Outside")).toBe("2x2");
    expect(layoutFor(prefs, "Inside")).toBe("auto");
  });

  it("falls back to All cameras when the group is gone", () => {
    expect(currentGroup({ group: "outside", layouts: {} }, ["Outside", "Inside"])).toBe("Outside");
    expect(currentGroup({ group: "Garden", layouts: {} }, ["Outside"])).toBeNull();
    expect(currentGroup({ group: null, layouts: {} }, ["Outside"])).toBeNull();
  });
});
