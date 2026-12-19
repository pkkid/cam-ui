// Copy the shared source only. The host bridge, app-specific settings section,
// storage namespace and other locally bundled palettes belong to each app.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [target, flag] = process.argv.slice(2);
const root = fileURLToPath(new URL("../", import.meta.url));
if (!target || !existsSync(resolve(target, "package.json")) || (flag && flag !== "--write")) {
  throw new Error("Usage: pnpm themes:sync ../target-app [--write]");
}
const renderer = "src/renderer/src";
const files = [
  "scripts/sync-themes.mjs", "docs/themes.md", "src/shared/vscode-theme.ts",
  "src/main/open-vsx.ts", "src/main/open-vsx.test.ts", "src/main/zip.ts",
  ...["themeColor.ts", "themeLibrary.ts", "themePalettes.ts", "themes.ts", "vscodeTheme.ts", "vscodeTheme.test.ts"]
    .map(file => join(renderer, "lib", file)),
  ...["features/themes", "features/themeEditor", "lib/builtInThemes", "../../../test/fixtures/vscode-themes/gruvbox"]
    .flatMap(dir => {
      const base = join(renderer, dir);
      return readdirSync(join(root, base), { withFileTypes: true })
        .filter(entry => entry.isFile() && /\.(tsx?|json|txt)$/.test(entry.name))
        .map(entry => join(base, entry.name));
    }),
];
let changed = 0;
for (const file of files) {
  const bytes = readFileSync(join(root, file));
  const out = resolve(target, file);
  if (existsSync(out) && bytes.equals(readFileSync(out))) continue;
  changed++;
  if (flag === "--write") {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
  }
  console.log(flag === "--write" ? "Updated" : "Differs", file);
}
if (changed && !flag) process.exitCode = 1;
else console.log(files.length, "shared theme files match.");
