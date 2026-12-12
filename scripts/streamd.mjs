#!/usr/bin/env node
/**
 * Builds or tests the stream server (docs/architecture/stream-server.md#building).
 *
 *   pnpm streamd        go build for this OS and arch into resources/bin/
 *   pnpm streamd:all    every release target into resources/bin/<os>-<arch>/
 *   pnpm streamd:test   go vet and go test ./... in streamd/ (part of pnpm check)
 *   node scripts/streamd.mjs smoke [dir]
 *                       runs the host's binary and checks its ready line
 *
 * Builds are static (CGO_ENABLED=0) and reproducible (-trimpath, no VCS
 * stamp). Go itself is pinned by streamd/go.mod. Target folders use
 * electron-builder's names (`${os}-${arch}`), so electron-builder.yml picks
 * the right one per package: mac-universal, win-x64, win-arm64, linux-x64,
 * linux-arm64. The macOS binary is a universal (fat) Mach-O of the arm64 and
 * amd64 builds, merged here in plain Node so any OS can build it without
 * Apple's lipo (docs/platform/build-and-release.md#building-the-stream-server).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const streamd = join(root, "streamd");
const binRoot = join(root, "resources", "bin");

/** Release targets: electron-builder folder name and the Go builds in it. */
export const TARGETS = [
  { dir: "mac-universal", goos: "darwin", arches: ["arm64", "amd64"] },
  { dir: "win-x64", goos: "windows", arches: ["amd64"] },
  { dir: "win-arm64", goos: "windows", arches: ["arm64"] },
  { dir: "linux-x64", goos: "linux", arches: ["amd64"] },
  { dir: "linux-arm64", goos: "linux", arches: ["arm64"] },
];

function binName(goos) {
  return goos === "windows" ? "cam-ui-streamd.exe" : "cam-ui-streamd";
}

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

function goBuild(out, env = {}) {
  go(["build", "-trimpath", "-buildvcs=false", "-ldflags", "-s -w", "-o", out, "."], { CGO_ENABLED: "0", ...env });
}

// ---------------------------------------------------------------------------
// Universal Mach-O ("lipo -create"), for 64-bit thin inputs only.

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_ALIGN = 14; // 16 KiB, the arm64 page size; what lipo uses

/** Merges thin 64-bit Mach-O files into one fat binary. */
export function lipo(inputs) {
  const slices = inputs.map((buf) => {
    if (buf.length < 32 || buf.readUInt32LE(0) !== MH_MAGIC_64) throw new Error("lipo: input is not a thin 64-bit Mach-O");
    return { buf, cputype: buf.readInt32LE(4), cpusubtype: buf.readInt32LE(8) };
  });
  if (new Set(slices.map((s) => s.cputype)).size !== slices.length) throw new Error("lipo: duplicate architecture");
  const align = 1 << FAT_ALIGN;
  const header = 8 + 20 * slices.length;
  let offset = header;
  for (const s of slices) {
    offset = Math.ceil(offset / align) * align;
    s.offset = offset;
    offset += s.buf.length;
  }
  const out = Buffer.alloc(offset);
  out.writeUInt32BE(FAT_MAGIC, 0);
  out.writeUInt32BE(slices.length, 4);
  slices.forEach((s, i) => {
    const at = 8 + 20 * i;
    out.writeInt32BE(s.cputype, at);
    out.writeInt32BE(s.cpusubtype, at + 4);
    out.writeUInt32BE(s.offset, at + 8);
    out.writeUInt32BE(s.buf.length, at + 12);
    out.writeUInt32BE(FAT_ALIGN, at + 16);
    s.buf.copy(out, s.offset);
  });
  return out;
}

/** The architectures in a fat Mach-O, by name. */
export function fatArches(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== FAT_MAGIC) return [];
  const names = { 0x01000007: "x86_64", 0x0100000c: "arm64" };
  const n = buf.readUInt32BE(4);
  return Array.from({ length: n }, (_, i) => names[buf.readInt32BE(8 + 20 * i)] ?? "unknown");
}

// ---------------------------------------------------------------------------

/** The electron-builder folder for the host, as `pnpm streamd:all` names it. */
export function hostDir() {
  const os = { darwin: "mac", win32: "win", linux: "linux" }[process.platform];
  return os === "mac" ? "mac-universal" : `${os}-${process.arch}`;
}

function buildAll() {
  for (const t of TARGETS) {
    const outDir = join(binRoot, t.dir);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, binName(t.goos));
    if (t.arches.length === 1) {
      goBuild(out, { GOOS: t.goos, GOARCH: t.arches[0] });
    } else {
      const thin = t.arches.map((arch) => {
        const file = join(outDir, `.${arch}`);
        goBuild(file, { GOOS: t.goos, GOARCH: arch });
        return file;
      });
      writeFileSync(out, lipo(thin.map((f) => readFileSync(f))), { mode: 0o755 });
      for (const f of thin) rmSync(f);
    }
    console.log(`streamd: built ${t.dir}/${binName(t.goos)} (${t.goos} ${t.arches.join("+")})`);
  }
}

/** Runs a streamd binary and resolves its ready line, then stops it. */
export function readyLine(bin, timeoutMs = 15_000) {
  return new Promise((done, reject) => {
    const child = spawn(bin, ["--parent-pid", String(process.pid)], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let ready = null;
    // One timer covers both the ready line and the exit after stdin closes.
    const timer = setTimeout(() => {
      child.kill("SIGKILL"); // SIGTERM asks for a graceful shutdown, which may be what hangs
      reject(new Error(`${ready ? "did not exit after stdin closed" : "no ready line"} within ${timeoutMs / 1000}s\n${stderr}`));
    }, timeoutMs);
    child.stderr.on("data", (d) => (stderr += d));
    child.stdout.on("data", (d) => {
      if (ready) return;
      stdout += d;
      const nl = stdout.indexOf("\n");
      if (nl === -1) return;
      try {
        ready = JSON.parse(stdout.slice(0, nl));
      } catch {
        ready = { line: stdout.slice(0, nl) };
      }
      // Closing stdin is the documented way to stop it.
      child.stdin.end();
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!ready) reject(new Error(`exited ${code} before its ready line\n${stderr}`));
      else if (ready.ready === true && ready.protocol === 2) done({ ...ready, exit: code });
      else reject(new Error(`bad ready line: ${JSON.stringify(ready)}`));
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const mode = process.argv[2] ?? "build";
  if (mode === "test") {
    go(["vet", "./..."]);
    go(["test", "./..."]);
  } else if (mode === "cold") {
    go(["test", "-v", "-count=1", "-run", "^TestColdStarts$", "."], { CAM_UI_COLD_STARTS: "1" });
  } else if (mode === "reliability") {
    go(["test", "-count=1", "./internal/camera/..."]);
    go(["test", "-count=1", "-v", "-run", "^Test(LAN|Viewer|ControlPipe|WallDemand|WyzeReadDeadline|LiveQuality|SlowResolution|KVS|Talk|Listen)", "."]);
  } else if (mode === "build") {
    mkdirSync(binRoot, { recursive: true });
    const out = join(binRoot, binName(process.platform === "win32" ? "windows" : process.platform));
    goBuild(out);
    console.log(`streamd: built ${out}`);
  } else if (mode === "all") {
    buildAll();
  } else if (mode === "smoke") {
    const dir = process.argv[3] ?? join(binRoot, hostDir());
    const bin = join(dir, binName(process.platform === "win32" ? "windows" : process.platform));
    try {
      const arches = fatArches(readFileSync(bin));
      if (process.platform === "darwin" && !(arches.includes("arm64") && arches.includes("x86_64"))) throw new Error(`not universal (${arches.join(", ") || "thin"})`);
      const ready = await readyLine(bin);
      console.log(`streamd: ${bin}${arches.length ? ` (${arches.join(", ")})` : ""} ready on stdio v${ready.protocol}, exit ${ready.exit}`);
      if (ready.exit !== 0) process.exitCode = 1;
    } catch (err) {
      console.error(`streamd: smoke failed for ${bin}: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  } else {
    console.error(`streamd: unknown mode "${mode}" (use build, all, test, cold, reliability or smoke)`);
    process.exit(2);
  }
}
