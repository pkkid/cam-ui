#!/usr/bin/env node
/**
 * Builds or tests the stream server (docs/architecture/stream-server.md#building).
 *
 *   pnpm streamd        go build for this OS and arch into resources/bin/
 *   pnpm streamd:test   go test ./... in streamd/ (part of pnpm check)
 *
 * Builds are static (CGO_ENABLED=0) and reproducible (-trimpath, no VCS
 * stamp). Go itself is pinned by streamd/go.mod.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const streamd = join(root, "streamd");

function go(args, env = {}) {
  const res = spawnSync("go", args, {
    cwd: streamd,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (res.error) {
    console.error(`streamd: could not run go (${res.error.code ?? res.error.message}). Install Go 1.26 or newer.`);
    process.exit(1);
  }
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const mode = process.argv[2] ?? "build";
if (mode === "test") {
  go(["vet", "./..."]);
  go(["test", "./..."]);
} else if (mode === "build") {
  const outDir = join(root, "resources", "bin");
  mkdirSync(outDir, { recursive: true });
  const exe = process.platform === "win32" ? ".exe" : "";
  const out = join(outDir, `cam-ui-streamd${exe}`);
  go(["build", "-trimpath", "-buildvcs=false", "-ldflags", "-s -w", "-o", out, "."], { CGO_ENABLED: "0" });
  console.log(`streamd: built ${out}`);
} else {
  console.error(`streamd: unknown mode "${mode}" (use build or test)`);
  process.exit(2);
}
