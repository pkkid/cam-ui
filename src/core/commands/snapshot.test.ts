import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Backend, Picture } from "../backend";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../demo";
import { createEngine, type EngineOptions, memorySettings } from "../engine";
import type { AppSettings, CameraId } from "../model";
import type { HostImages, Surface } from "../spec";
import { fileStamp, safeFileName, type SavedSnapshot } from "./snapshot";

// A demo clock: the demo backend's events (and so its thumbnails) are dated from it.
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;

/** An invented JPEG: just the markers a reader checks. Never a camera's picture. */
const FAKE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
const livePicture = (): Picture => ({ data: FAKE_JPEG, mimeType: "image/jpeg", takenAt: NOW, width: 1920, height: 1080 });

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cam-ui-m44-snap-"));
  folder = path.join(root, "Snapshots");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Every file under a directory, relative. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) out.push(path.relative(dir, path.join(e.parentPath, e.name)));
  return out.sort();
}

type Opts = {
  surface?: Surface;
  settings?: Partial<AppSettings>;
  images?: HostImages;
  backend?: Backend;
  authorize?: EngineOptions["authorize"];
  onExecuted?: EngineOptions["onExecuted"];
};

function engine(o: Opts = {}) {
  const backend = o.backend ?? createDemoBackend({ clock });
  return createEngine({
    backends: [backend],
    streams: createDemoStreams(),
    settings: memorySettings({ snapshotDir: folder, ...o.settings }),
    surface: o.surface ?? "ui",
    clock,
    host: { demo: true, ...(o.images ? { images: o.images } : {}) },
    ...(o.authorize ? { authorize: o.authorize } : {}),
    ...(o.onExecuted ? { onExecuted: o.onExecuted } : {}),
  });
}

/** The window playing only the Front door camera. */
const playingFrontDoor: HostImages = { live: async (id: CameraId) => (id === DEMO_IDS.frontDoor ? livePicture() : null) };

describe("camera.snapshot in the window", () => {
  it("saves the live frame of a playing camera into the snapshot folder", async () => {
    const res = await engine({ images: playingFrontDoor }).execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.result).toMatchObject({ camera: DEMO_IDS.frontDoor, name: "Front door", source: "live", ageSec: 0, width: 1920, height: 1080, mimeType: "image/jpeg" });
    expect(res.result).not.toHaveProperty("data");
    expect(path.dirname(res.result.path)).toBe(folder);
    expect(path.basename(res.result.path)).toBe(`Front door ${fileStamp(NOW)}.jpg`);
    expect(new Uint8Array(await readFile(res.result.path))).toEqual(FAKE_JPEG);
    if (process.platform !== "win32") expect((await stat(res.result.path)).mode & 0o777).toBe(0o600);
    // Nothing else was written anywhere under the temp root.
    expect(await filesUnder(root)).toEqual([path.join("Snapshots", path.basename(res.result.path))]);
  });

  it("falls back to the cloud thumbnail, with its age, when the window is not playing the camera", async () => {
    const res = await engine({ images: playingFrontDoor }).execute<SavedSnapshot>("camera.snapshot", { camera: DEMO_IDS.driveway });
    if (!res.ok) throw new Error(res.error.message);
    const camera = (await createDemoBackend({ clock }).cameras()).find((c) => c.id === DEMO_IDS.driveway);
    const takenAt = camera?.thumbnailAt as string;
    expect(res.result).toMatchObject({ source: "thumbnail", mimeType: "image/png", takenAt, width: 320, height: 180 });
    expect(res.result.ageSec).toBe(Math.round((NOW - Date.parse(takenAt)) / 1000));
    expect(res.result.ageSec).toBeGreaterThan(0);
    const bytes = await readFile(res.result.path);
    expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(path.extname(res.result.path)).toBe(".png");
  });

  it("never overwrites: a second snapshot in the same second gets its own name", async () => {
    const e = engine({ images: playingFrontDoor });
    const a = await e.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    const b = await e.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    if (!a.ok || !b.ok) throw new Error("snapshot failed");
    expect(path.basename(b.result.path)).toBe(`Front door ${fileStamp(NOW)} (2).jpg`);
    expect(await filesUnder(folder)).toHaveLength(2);
  });

  it("names the file after the local name and keeps any name inside the folder", async () => {
    const res = await engine({ images: playingFrontDoor, settings: { cameras: { [DEMO_IDS.frontDoor]: { name: "../../../etc/Porch: \\cam/" } } } }).execute<SavedSnapshot>(
      "camera.snapshot",
      { camera: DEMO_IDS.frontDoor },
    );
    if (!res.ok) throw new Error(res.error.message);
    expect(res.result.name).toBe("../../../etc/Porch: \\cam/");
    expect(path.dirname(res.result.path)).toBe(folder);
    expect(path.basename(res.result.path)).toBe(`etc Porch cam ${fileStamp(NOW)}.jpg`);
    expect(await filesUnder(root)).toEqual([path.join("Snapshots", path.basename(res.result.path))]);
  });

  it("uses the host's default folder until one is chosen, and says so when there is none", async () => {
    const defaultDir = path.join(root, "Pictures", "Cam UI");
    const ok = await engine({ settings: { snapshotDir: null }, images: { ...playingFrontDoor, defaultDir } }).execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    if (!ok.ok) throw new Error(ok.error.message);
    expect(path.dirname(ok.result.path)).toBe(defaultDir);
    const none = await engine({ settings: { snapshotDir: null } }).execute("camera.snapshot", { camera: "Front door" });
    expect(!none.ok && none.error.code).toBe("bad_params");
  });
});

describe("camera.snapshot errors", () => {
  it("answers not_supported for a camera without snapshots, before any picture is taken", async () => {
    let asked = 0;
    const res = await engine({ images: { live: async () => (asked++, livePicture()) } }).execute("camera.snapshot", { camera: "Shed" });
    expect(!res.ok && res.error.code).toBe("not_supported");
    expect(asked).toBe(0);
  });

  it("answers not_supported when there is neither a live frame nor a thumbnail", async () => {
    const demo = createDemoBackend({ clock });
    const backend: Backend = { ...demo, thumbnail: async () => null };
    const res = await engine({ backend }).execute("camera.snapshot", { camera: "Driveway" });
    expect(!res.ok && res.error.code).toBe("not_supported");
    expect(await filesUnder(root)).toEqual([]);
  });

  it("answers bad_params for missing or bad params, and for out anywhere but the command line", async () => {
    const e = engine({ images: playingFrontDoor });
    for (const params of [{}, { camera: "" }, { camera: 3 }, { camera: "Nope" }, { camera: "Front door", extra: 1 }, { camera: "Front door", out: "/tmp/x.jpg" }]) {
      const res = await e.execute("camera.snapshot", params);
      expect(!res.ok && res.error.code, JSON.stringify(params)).toBe("bad_params");
    }
    const mcp = await engine({ surface: "mcp", images: playingFrontDoor }).execute("camera.snapshot", { camera: "Front door", out: path.join(root, "x.jpg") });
    expect(!mcp.ok && mcp.error.code).toBe("bad_params");
    expect(await filesUnder(root)).toEqual([]);
  });

  it("is a query that never asks for confirm and is never cached", async () => {
    let n = 0;
    const e = engine({ images: { live: async () => ({ ...livePicture(), takenAt: NOW + n++ * 1000 }) } });
    const a = await e.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    const b = await e.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    if (!a.ok || !b.ok) throw new Error("snapshot failed");
    expect(a.result.takenAt).not.toBe(b.result.takenAt);
    const info = e.commands().find((c) => c.id === "camera.snapshot");
    expect(info).toMatchObject({ effect: "query", sensitive: "image", needs: "snapshot" });
  });
});

describe("file names", () => {
  it("keeps letters, digits, spaces, dashes and underscores only", () => {
    expect(safeFileName("Front door")).toBe("Front door");
    expect(safeFileName("../..")).toBe("Camera");
    expect(safeFileName("C:\\x/y")).toBe("C x y");
    expect(safeFileName("Café Nº1")).toBe("Café Nº1");
    expect(safeFileName("a".repeat(100))).toHaveLength(60);
  });
});
