export type Grid = { columns: number; rows: number };
type Box = { left: number; top: number; width: number; height: number };

/** The player's object-fit: contain rectangle, relative to its overlay. */
export function picture(width: number, height: number, videoWidth: number, videoHeight: number): Box | null {
  if (Math.min(width, height, videoWidth, videoHeight) <= 0) return null;
  const scale = Math.min(width / videoWidth, height / videoHeight);
  const w = videoWidth * scale, h = videoHeight * scale;
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
}

export function square(grid: Grid, box: Box, x: number, y: number) {
  const col = Math.floor((x - box.left) / box.width * grid.columns);
  const row = Math.floor((y - box.top) / box.height * grid.rows);
  return col >= 0 && row >= 0 && col < grid.columns && row < grid.rows ? row * grid.columns + col : null;
}

export function move({ columns, rows }: Grid, index: number, key: string) {
  switch (key) {
    case "ArrowUp": return index >= columns ? index - columns : index;
    case "ArrowDown": return index < (rows - 1) * columns ? index + columns : index;
    case "ArrowLeft": return index % columns > 0 ? index - 1 : index;
    case "ArrowRight": return index % columns < columns - 1 ? index + 1 : index;
    default: return null;
  }
}

/** Fill skipped cells when a fast drag travels several squares between events. */
export function paint(mask: string, columns: number, from: number, to: number, add: boolean) {
  const cells = [...mask];
  const x = from % columns, y = Math.floor(from / columns);
  const dx = to % columns - x, dy = Math.floor(to / columns) - y;
  const steps = Math.max(1, Math.abs(dx), Math.abs(dy));
  for (let i = 0; i <= steps; i++) {
    cells[Math.round(y + dy * i / steps) * columns + Math.round(x + dx * i / steps)] = add ? "1" : "0";
  }
  return cells.join("");
}
