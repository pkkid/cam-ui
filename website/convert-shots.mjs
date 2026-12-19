// Run from the repository root with the output directory from ui:shot.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("Give the demo screenshot directory.");
const img = "website/public/img";
const convert = (...args) => execFileSync("magick", [...args.slice(0, -1), "-strip", "-quality", "88", args.at(-1)]);
for (const theme of ["dark", "light"]) {
  for (const page of ["wall", "backyard", "driveway", "front-door", "nursery", "events", "settings"]) {
    const name = page + "-" + theme;
    const input = join(dir, name + ".png");
    convert(input, "-crop", "2100x66+0+0", "+repage", join(img, "pages", name + "-head.webp"));
    convert(input, "-chop", "0x66", join(img, "pages", name + "-body.webp"));
  }
}
convert(join(dir, "wall-dark.png"), "-resize", "2000x", join(img, "wall-1.0.jpg"));
