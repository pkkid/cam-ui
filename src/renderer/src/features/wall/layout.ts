/**
 * The wall's layout math and its view state (docs/ux/pages/wall.md, Grid).
 * Pure: no React or DOM, so it is tested in node.
 *
 * - Auto picks the column count that shows every camera in the group at the
 *   largest 16:9 size without scrolling (the mockup's `fit`).
 * - Fixed layouts (1 x 1 to 4 x 4, 1 + 5, 1 + 7) size their tiles so one
 *   page of rows fits the height; a group with more cameras than the page
 *   holds scrolls a row at a time.
 * - "1 x 1" gives each tile the whole area (the video letterboxes in it).
 * - "1 + 5" and "1 + 7" make the first tile span 2 x 2 or 3 x 3 cells.
 *
 * The chosen group and the layout per group are view state, kept in
 * localStorage (`cam-ui:wall:v1`), never a command.
 */

export const LAYOUT_IDS = ["auto", "1x1", "2x2", "3x3", "4x4", "1+5", "1+7"] as const;

export type LayoutId = (typeof LAYOUT_IDS)[number];

export type LayoutDef = {
  id: LayoutId;
  label: string;
  /** Columns of a fixed layout; none for Auto. */
  columns?: number;
  /** Rows that fit the height (one page). */
  rows?: number;
  /** Cells the first tile spans each way (1 + 5: 2, 1 + 7: 3). */
  feature?: number;
};

export const LAYOUTS: ReadonlyArray<LayoutDef> = [
  { id: "auto", label: "Auto" },
  { id: "1x1", label: "1 x 1", columns: 1, rows: 1 },
  { id: "2x2", label: "2 x 2", columns: 2, rows: 2 },
  { id: "3x3", label: "3 x 3", columns: 3, rows: 3 },
  { id: "4x4", label: "4 x 4", columns: 4, rows: 4 },
  { id: "1+5", label: "1 + 5", columns: 3, rows: 3, feature: 2 },
  { id: "1+7", label: "1 + 7", columns: 4, rows: 4, feature: 3 },
];

export const layoutDef = (id: LayoutId): LayoutDef => LAYOUTS.find((l) => l.id === id) ?? (LAYOUTS[0] as LayoutDef);

export const isLayoutId = (v: unknown): v is LayoutId => typeof v === "string" && (LAYOUT_IDS as ReadonlyArray<string>).includes(v);

/** Space between tiles, px (design-system.md, Shape and spacing). */
export const TILE_GAP = 8;

const ASPECT = 16 / 9;

export type GridInput = {
  layout: LayoutId;
  /** Tiles to place. */
  count: number;
  /** The wall's inner size, px. */
  width: number;
  height: number;
  gap?: number;
};

export type Grid = {
  columns: number;
  /** One cell, px (whole pixels). A featured first tile spans `feature` cells each way. */
  tileWidth: number;
  tileHeight: number;
  /** Cells the first tile spans each way; 1 when none. */
  feature: number;
  /** Rows the tiles take, counting the featured tile's rows. */
  rows: number;
  /** More rows than fit: the wall scrolls, a row at a time. */
  scroll: boolean;
  /** "1 x 1": the tile is the whole area, not 16:9, and the video letterboxes in it. */
  fill: boolean;
};

/** The largest 16:9 cell for `columns` x `rows` cells in a `width` x `height` box. */
function cellWidth(columns: number, rows: number, width: number, height: number, gap: number): number {
  const byWidth = (width - gap * (columns - 1)) / columns;
  const byHeight = ((height - gap * (rows - 1)) / rows) * ASPECT;
  return Math.max(0, Math.min(byWidth, byHeight));
}

/** Auto: the column count that shows `count` tiles at the largest size without scrolling. Fewer columns win a tie. */
export function autoColumns(count: number, width: number, height: number, gap = TILE_GAP): { columns: number; tileWidth: number } {
  let best = { columns: 1, tileWidth: 0 };
  for (let c = 1; c <= Math.max(1, count); c++) {
    const w = cellWidth(c, Math.ceil(Math.max(1, count) / c), width, height, gap);
    if (w > best.tileWidth + 0.01) best = { columns: c, tileWidth: w };
  }
  return best;
}

/** Where every tile goes for a layout, a tile count and the wall's size. */
export function computeGrid({ layout, count, width, height, gap = TILE_GAP }: GridInput): Grid {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const n = Math.max(0, count);
  const def = layoutDef(layout);

  if (def.columns === undefined || def.rows === undefined) {
    const { columns, tileWidth } = autoColumns(n, w, h, gap);
    const tw = Math.floor(tileWidth);
    return { columns, tileWidth: tw, tileHeight: Math.floor(tw / ASPECT), feature: 1, rows: Math.ceil(n / columns), scroll: false, fill: false };
  }

  if (def.id === "1x1") {
    return { columns: 1, tileWidth: Math.floor(w), tileHeight: Math.floor(h), feature: 1, rows: n, scroll: n > 1, fill: true };
  }

  const columns = def.columns;
  // A featured tile needs at least one more tile beside it to be worth spanning.
  const feature = def.feature !== undefined && n > 1 ? def.feature : 1;
  const cells = n === 0 ? 0 : n - 1 + feature * feature;
  // The featured tile's rows are taken even when fewer small tiles fill them.
  const rows = Math.max(feature, Math.ceil(cells / columns));
  const tw = Math.floor(cellWidth(columns, def.rows, w, h, gap));
  return { columns, tileWidth: tw, tileHeight: Math.floor(tw / ASPECT), feature, rows: n === 0 ? 0 : rows, scroll: rows > def.rows, fill: false };
}

/** A tile's size in px: one cell, or a featured tile's `feature` cells and the gaps between them. */
export function spanSize(grid: Grid, cells: number, gap = TILE_GAP): { width: number; height: number } {
  return { width: grid.tileWidth * cells + gap * (cells - 1), height: grid.tileHeight * cells + gap * (cells - 1) };
}

// ---------------------------------------------------------------------------
// Wall order: drag a tile onto another to swap them

export type Ordered = { id: string; order: number | null };

/**
 * The `app.cameras.set {order}` writes that swap cameras `a` and `b` on the
 * wall. `cameras` is every camera in wall order (as `camera.list` returns
 * them, hidden ones included). After the swap every camera gets its index
 * as its order, so the result never depends on name sorting; only cameras
 * whose order changes are written. Nothing when either id is missing or
 * they are the same camera.
 */
export function swapWrites(cameras: ReadonlyArray<Ordered>, a: string, b: string): { camera: string; order: number }[] {
  const ia = cameras.findIndex((c) => c.id === a);
  const ib = cameras.findIndex((c) => c.id === b);
  if (ia < 0 || ib < 0 || ia === ib) return [];
  const next = [...cameras];
  [next[ia], next[ib]] = [next[ib] as Ordered, next[ia] as Ordered];
  return next.flatMap((c, i) => (c.order === i ? [] : [{ camera: c.id, order: i }]));
}

// ---------------------------------------------------------------------------
// View state

export const WALL_STORAGE_KEY = "cam-ui:wall:v1";

/** The layout for "All cameras" is stored under this key. */
export const ALL_GROUPS = "";

export type WallPrefs = {
  /** The group shown, or null for All cameras. */
  group: string | null;
  /** The layout per group (`ALL_GROUPS` for All cameras). */
  layouts: Record<string, LayoutId>;
};

export const DEFAULT_WALL_PREFS: WallPrefs = { group: null, layouts: {} };

/** Reads stored wall prefs, dropping anything malformed. */
export function parseWallPrefs(raw: string | null | undefined): WallPrefs {
  if (!raw) return DEFAULT_WALL_PREFS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_WALL_PREFS;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_WALL_PREFS;
  const v = value as Record<string, unknown>;
  const group = typeof v.group === "string" && v.group.length > 0 ? v.group : null;
  const layouts: Record<string, LayoutId> = {};
  if (v.layouts && typeof v.layouts === "object" && !Array.isArray(v.layouts)) {
    for (const [k, l] of Object.entries(v.layouts as Record<string, unknown>)) if (isLayoutId(l)) layouts[k] = l;
  }
  return { group, layouts };
}

/** The layout for a group (null: All cameras); Auto until one is picked. */
export const layoutFor = (prefs: WallPrefs, group: string | null): LayoutId => prefs.layouts[group ?? ALL_GROUPS] ?? "auto";

/** The group to show: the stored one when it still exists (case-insensitive), else All cameras. */
export function currentGroup(prefs: WallPrefs, groups: ReadonlyArray<string>): string | null {
  if (prefs.group === null) return null;
  return groups.find((g) => g.toLowerCase() === prefs.group?.toLowerCase()) ?? null;
}
