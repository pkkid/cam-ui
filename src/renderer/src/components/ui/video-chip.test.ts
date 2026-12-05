import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("chips over video", () => {
  // Labels and tools over video use ui/video-chip.tsx (design-system.md,
  // Tokens): never a gradient scrim, never pure black or white, so they
  // follow the theme.
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((f) => f.split(sep).join("/"))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));

  it("no file paints a gradient scrim", () => {
    const offenders = files.filter((f) => /\bbg-(linear|gradient|radial)-/.test(readFileSync(join(root, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no file uses literal black or white surfaces", () => {
    const offenders = files.filter((f) => /\b(bg|from|to|via)-(black|white)\b/.test(readFileSync(join(root, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
