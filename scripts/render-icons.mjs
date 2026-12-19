// Render the camera mark for the desktop and website with ImageMagick 7.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = resolve(root, "build/icon.svg");

/** Render the SVG at `size` px. Rasterise large and downscale so small sizes stay crisp. */
function render(size, out, extra = [], from = src, base = 256) {
  const density = Math.max(96, Math.ceil((96 * size * 4) / base));
  execFileSync("magick", ["-background", "none", "-density", String(density), from, "-filter", "Lanczos", "-resize", `${size}x${size}`, ...extra, "-depth", "8", "-strip", out], {
    stdio: "inherit",
  });
  console.log(`${out.replace(`${root}/`, "")} (${size} px)`);
}

mkdirSync(resolve(root, "build/icons"), { recursive: true });
mkdirSync(resolve(root, "website/public/img"), { recursive: true });
render(1024, resolve(root, "build/icon.png"));
for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
  render(size, resolve(root, `build/icons/${size}x${size}.png`));
}
// The touch icon must be opaque: put it on the box's own dark colour.
render(180, resolve(root, "website/public/img/apple-touch-icon.png"), ["-background", "#3c3836", "-alpha", "remove", "-alpha", "off"]);
copyFileSync(src, resolve(root, "website/public/img/icon.svg"));
console.log("website/public/img/icon.svg (copied)");
