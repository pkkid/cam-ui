import { describe, expect, it } from "vitest";
import { picture, square, move, paint } from "./geometry";

const grid = { columns: 5, rows: 3 };

describe("detection area", () => {
  it("ignores horizontal and vertical bars, even at the exclusive far edge", () => {
    const wide = picture(800, 600, 1280, 720)!;
    expect(wide).toEqual({ left: 0, top: 75, width: 800, height: 450 });
    expect(square(grid, wide, 50, 74)).toBeNull();
    expect(square(grid, wide, 0, 75)).toBe(0);
    expect(square(grid, wide, 799, 524)).toBe(14);
    expect(square(grid, wide, 50, 525)).toBeNull();
    const portrait = picture(800, 600, 360, 720)!;
    expect(portrait).toEqual({ left: 250, top: 0, width: 300, height: 600 });
    expect(square(grid, portrait, 249, 400)).toBeNull();
    expect(square(grid, portrait, 250, 400)).toBe(10);
    expect(square(grid, portrait, 400, 300)).toBe(7);
    expect(square(grid, portrait, 550, 400)).toBeNull();
  });

  it("has no editable rectangle before video or layout", () => {
    expect(picture(0, 600, 360, 720)).toBeNull();
    expect(picture(800, 600, 0, 0)).toBeNull();
  });

  it("fills skipped squares on fast diagonal and reverse strokes", () => {
    const blank = "0".repeat(15);
    const added = paint(blank, grid.columns, 0, 14, true);
    expect(added).toBe("100000110000011");
    expect(paint(added, grid.columns, 14, 0, false)).toBe(blank);
    expect(paint(blank, grid.columns, 8, 8, true)).toBe("000000001000000");
  });

  it("keeps navigation in the grid without wrapping at row ends", () => {
    expect(move(grid, 0, "ArrowUp")).toBe(0);
    expect(move(grid, 4, "ArrowRight")).toBe(4);
    expect(move(grid, 5, "ArrowLeft")).toBe(5);
    expect(move(grid, 8, "ArrowDown")).toBe(13);
    expect(move(grid, 13, "ArrowDown")).toBe(13);
    expect(move(grid, 7, "Escape")).toBeNull();
  });
});
