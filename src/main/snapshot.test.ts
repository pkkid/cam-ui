import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeHost, runCli } from "../cli";
import { createMcpServer, toolName } from "../cli/mcp";
import { accessControl } from "../core/access";
import { auditHook, memoryAudit } from "../core/audit";
import type { Picture } from "../core/backend";
import type { SavedSnapshot, SnapshotImage } from "../core/commands/snapshot";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { AppSettings, CameraId } from "../core/model";
import type { HostImages, Surface } from "../core/spec";
import { FRAMES_FILE, frameClient, framesFile, grabScript, pictureFromGrab, startFrameServer, windowLive } from "./snapshot";

// The demo clock: the demo backend's events (and so its thumbnails) are dated from it.
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;

/** An invented JPEG: just the markers a reader checks. Never a camera's picture. */
const FAKE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
const livePicture = (): Picture => ({ data: FAKE_JPEG, mimeType: "image/jpeg", takenAt: NOW, width: 1920, height: 1080 });
/** The window playing only the Front door camera. */
const playingFrontDoor = async (id: CameraId): Promise<Picture | null> => (id === DEMO_IDS.frontDoor ? livePicture() : null);

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cam-ui-m44-main-"));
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

function engine(surface: Surface, images?: HostImages) {
  return createEngine({
    backends: [createDemoBackend({ clock })],
    streams: createDemoStreams(),
    settings: memorySettings({ snapshotDir: folder }),
    surface,
    clock,
    host: { demo: true, ...(images ? { images } : {}) },
  });
}

describe("grabbing a frame in the window", () => {
  it("passes the camera id as JSON, never as code", () => {
    const script = grabScript('x"); alert(1); ("');
    expect(script).toContain(JSON.stringify('x"); alert(1); ("'));
    expect(script).toContain('dataset.cameraVideo === id');
    expect(script).toContain('"image/jpeg"');
  });

  it("accepts only a JPEG data URL with a size", () => {
    const url = `data:image/jpeg;base64,${Buffer.from(FAKE_JPEG).toString("base64")}`;
    expect(pictureFromGrab({ url, width: 1920, height: 1080 }, NOW)).toEqual(livePicture());
    expect(pictureFromGrab(null, NOW)).toBeNull();
    expect(pictureFromGrab({ url: "data:image/png;base64,AAAA", width: 1, height: 1 }, NOW)).toBeNull();
    expect(pictureFromGrab({ url: "data:image/jpeg;base64,AAAA", width: 1, height: 1 }, NOW)).toBeNull();
    expect(pictureFromGrab({ url, width: 0, height: 1 }, NOW)).toBeNull();
  });

  it("answers null with no window, a closed window, or a grab that never answers", async () => {
    expect(await windowLive(() => null)("demo:1")).toBeNull();
    expect(await windowLive(() => ({ executeJavaScript: async () => null, isDestroyed: () => true }))("demo:1")).toBeNull();
    expect(await windowLive(() => ({ executeJavaScript: () => new Promise(() => {}) }), clock, 20)("demo:1")).toBeNull();
    expect(await windowLive(() => ({ executeJavaScript: async () => { throw new Error("gone"); } }))("demo:1")).toBeNull();
    const url = `data:image/jpeg;base64,${Buffer.from(FAKE_JPEG).toString("base64")}`;
    const scripts: string[] = [];
    const live = windowLive(() => ({ executeJavaScript: async (code) => (scripts.push(code), { url, width: 1920, height: 1080 }) }), clock);
    expect(await live(DEMO_IDS.frontDoor)).toEqual(livePicture());
    expect(scripts[0]).toContain(JSON.stringify(DEMO_IDS.frontDoor));
  });
});

describe("the window's frame server", () => {
  it("serves a frame only with its token, only while images are allowed, and only to a client in the same mode", async () => {
    let allowed = true;
    const file = framesFile(root);
    const server = await startFrameServer({ file, demo: true, live: playingFrontDoor, allowImages: async () => allowed });
    try {
      const info = JSON.parse(await readFile(file, "utf8")) as { port: number; token: string; demo: boolean };
      expect(path.basename(file)).toBe(FRAMES_FILE);
      expect(info).toMatchObject({ port: server.port, demo: true });
      if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
      const base = `http://127.0.0.1:${info.port}/frame?camera=${encodeURIComponent(DEMO_IDS.frontDoor)}`;
      expect((await fetch(base)).status).toBe(401);
      expect((await fetch(base, { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
      expect((await fetch(base, { headers: { Authorization: `Bearer ${info.token}` }, method: "POST" })).status).toBe(404);

      const client = frameClient({ file, demo: true });
      expect(await client(DEMO_IDS.frontDoor)).toMatchObject({ data: FAKE_JPEG, mimeType: "image/jpeg", takenAt: NOW, width: 1920, height: 1080 });
      expect(await client(DEMO_IDS.driveway)).toBeNull();
      expect(await frameClient({ file, demo: false })(DEMO_IDS.frontDoor)).toBeNull();
      allowed = false;
      expect((await fetch(base, { headers: { Authorization: `Bearer ${info.token}` } })).status).toBe(403);
      expect(await client(DEMO_IDS.frontDoor)).toBeNull();
    } finally {
      await server.close();
    }
    // Closing removes the file; with no window the client answers null.
    expect(await filesUnder(root)).toEqual([]);
    expect(await frameClient({ file, demo: true })(DEMO_IDS.frontDoor)).toBeNull();
  });

  it("closeSync removes the file at once, and only its own", async () => {
    const file = framesFile(root);
    const server = await startFrameServer({ file, demo: true, live: playingFrontDoor, allowImages: async () => true });
    server.closeSync();
    expect(await filesUnder(root)).toEqual([]);
    const other = await startFrameServer({ file, demo: true, live: playingFrontDoor, allowImages: async () => true });
    await server.close();
    expect(await filesUnder(root)).toEqual([FRAMES_FILE]);
    await other.close();
  });

  it("answers null for a stale or broken file", async () => {
    const file = framesFile(root);
    await writeFile(file, JSON.stringify({ port: 1, token: "x", demo: true, pid: 1 }));
    expect(await frameClient({ file, demo: true, timeoutMs: 500 })(DEMO_IDS.frontDoor)).toBeNull();
    await writeFile(file, "not json");
    expect(await frameClient({ file, demo: true })(DEMO_IDS.frontDoor)).toBeNull();
  });
});

describe("camera.snapshot on each surface", () => {
  it("in the window: the live frame of a playing camera, else the thumbnail, saved to the folder", async () => {
    const ui = engine("ui", { live: playingFrontDoor });
    const live = await ui.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    const thumb = await ui.execute<SavedSnapshot>("camera.snapshot", { camera: "Driveway" });
    if (!live.ok || !thumb.ok) throw new Error("snapshot failed");
    expect(live.result).toMatchObject({ source: "live", ageSec: 0 });
    expect(thumb.result.source).toBe("thumbnail");
    expect(thumb.result.ageSec).toBeGreaterThan(0);
    expect(await filesUnder(root)).toEqual([path.basename(live.result.path), path.basename(thumb.result.path)].map((f) => path.join("Snapshots", f)).sort());
  });

  it("writes the file to --out, or into a folder --out names, and prints the path, never the bytes", async () => {
    const out = path.join(root, "driveway.png");
    let stdout = "";
    const io = { stdout: (t: string) => void (stdout += t), stderr: () => undefined };
    const host = nodeHost({ demoBackend: () => createDemoBackend({ clock }) });
    const code = await runCli(["--demo", "--format", "json", "run", "camera.snapshot", "--params", '{"camera":"Driveway"}', "--out", out], io, host);
    expect(code).toBe(0);
    const printed = JSON.parse(stdout) as { ok: true; result: SavedSnapshot };
    expect(printed.result).toMatchObject({ path: out, source: "thumbnail", mimeType: "image/png" });
    expect(printed.result).not.toHaveProperty("data");
    expect([...(await readFile(out)).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Replacing a file other users could read leaves a private one.
    await chmod(out, 0o644);
    if (process.platform !== "win32") expect((await stat(out)).mode & 0o777).toBe(0o644);
    expect(await runCli(["--demo", "--format", "json", "run", "camera.snapshot", "--params", '{"camera":"Driveway"}', "--out", out], io, host)).toBe(0);
    if (process.platform !== "win32") expect((await stat(out)).mode & 0o777).toBe(0o600);
    expect([...(await readFile(out)).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    stdout = "";
    const dir = path.join(root, "out-dir");
    await mkdir(dir);
    expect(await runCli(["--demo", "--format", "json", "run", "camera.snapshot", "--params", '{"camera":"Driveway"}', "--out", dir], io, host)).toBe(0);
    const second = (JSON.parse(stdout) as { result: SavedSnapshot }).result;
    expect(path.dirname(second.path)).toBe(dir);
    expect(await filesUnder(root)).toEqual(["driveway.png", path.join("out-dir", path.basename(second.path))]);
  });

  it("writes into the snapshot folder from settings without --out, and refuses a folder that does not exist", async () => {
    const data = path.join(root, "data");
    await mkdir(data);
    await writeFile(path.join(data, "settings.json"), JSON.stringify({ snapshotDir: folder }));
    let stdout = "";
    let stderr = "";
    const io = { stdout: (t: string) => void (stdout += t), stderr: (t: string) => void (stderr += t) };
    const host = nodeHost({ demoBackend: () => createDemoBackend({ clock }) });
    expect(await runCli(["--demo", "--no-color", "--format", "table", "--user-data-dir", data, "run", "camera.snapshot", "--params", '{"camera":"Driveway"}'], io, host)).toBe(0);
    expect(stdout).toMatch(/source\s+thumbnail/);
    expect(stdout).toContain(folder);
    expect(await filesUnder(folder)).toHaveLength(1);
    expect(await runCli(["--demo", "--format", "table", "run", "camera.snapshot", "--params", '{"camera":"Driveway"}', "--out", path.join(root, "no", "such", "x.png")], io, host)).toBe(2);
    expect(stderr).toContain("bad_params");
  });

  it("takes the live frame from an open window playing the camera, through its frame server", async () => {
    const data = path.join(root, "data");
    await mkdir(data);
    const server = await startFrameServer({ file: framesFile(data), demo: true, live: playingFrontDoor, allowImages: async () => true });
    try {
      const cli = engine("cli", { live: frameClient({ file: framesFile(data), demo: true }) });
      const live = await cli.execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
      if (!live.ok) throw new Error(live.error.message);
      expect(live.result).toMatchObject({ source: "live", ageSec: 0, width: 1920, height: 1080 });
      expect(new Uint8Array(await readFile(live.result.path))).toEqual(FAKE_JPEG);
      // A camera the window is not playing falls back to its thumbnail.
      const thumb = await cli.execute<SavedSnapshot>("camera.snapshot", { camera: "Driveway" });
      expect(thumb.ok && thumb.result.source).toBe("thumbnail");
    } finally {
      await server.close();
    }
    // Window closed: thumbnail.
    const after = await engine("cli", { live: frameClient({ file: framesFile(data), demo: true }) }).execute<SavedSnapshot>("camera.snapshot", { camera: "Front door" });
    expect(after.ok && after.result.source).toBe("thumbnail");
  });
});

describe("camera.snapshot over MCP", () => {
  async function mcpClient(settings: Partial<AppSettings>, images?: HostImages) {
    const store = memorySettings({ snapshotDir: folder, ...settings });
    const access = accessControl(store, "mcp");
    const audit = memoryAudit();
    const e = createEngine({
      backends: [createDemoBackend({ clock })],
      streams: createDemoStreams(),
      settings: store,
      surface: "mcp",
      clock,
      host: { demo: true, ...(images ? { images } : {}) },
      authorize: access.authorize,
      onExecuted: auditHook(audit),
    });
    const server = createMcpServer(e, { grant: access.grant, watchMs: 0 });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return { client, audit };
  }

  it("returns the picture as an image block with Allow camera images on, writes no file, and the audit has the call but not the image", async () => {
    const { client, audit } = await mcpClient({ allowImages: true }, { live: playingFrontDoor });
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain(toolName("camera.snapshot"));
    const res = await client.callTool({ name: toolName("camera.snapshot"), arguments: { camera: "Front door" } });
    const content = res.content as { type: string; data?: string; mimeType?: string; text?: string }[];
    expect(content[0]).toMatchObject({ type: "image", mimeType: "image/jpeg", data: Buffer.from(FAKE_JPEG).toString("base64") });
    expect(JSON.parse(content[1]?.text ?? "{}")).toMatchObject({ camera: DEMO_IDS.frontDoor, source: "live", ageSec: 0 });

    const thumb = await client.callTool({ name: toolName("camera.snapshot"), arguments: { camera: "Driveway" } });
    const meta = JSON.parse((thumb.content as { text?: string }[])[1]?.text ?? "{}") as SnapshotImage;
    expect(meta.source).toBe("thumbnail");
    expect(meta.ageSec).toBeGreaterThan(0);
    expect(await filesUnder(root)).toEqual([]);

    expect(audit.entries.map((x) => [x.id, x.ok])).toEqual([
      ["camera.snapshot", true],
      ["camera.snapshot", true],
    ]);
    const logged = JSON.stringify(audit.entries);
    expect(logged).not.toContain(Buffer.from(FAKE_JPEG).toString("base64"));
    expect(logged).not.toContain('"data"');
    expect(logged).not.toContain("image/");
  });

  it("refuses it, and does not list it, with Allow camera images off", async () => {
    let asked = 0;
    const { client, audit } = await mcpClient({ allowImages: false }, { live: async () => (asked++, livePicture()) });
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(toolName("camera.snapshot"));
    const res = await client.callTool({ name: toolName("camera.snapshot"), arguments: { camera: "Front door" } });
    expect(res.isError).toBe(true);
    expect(JSON.parse((res.content as { text: string }[])[0]?.text ?? "{}")).toMatchObject({ code: "access_denied" });
    expect(asked).toBe(0);
    expect(audit.entries).toMatchObject([{ id: "camera.snapshot", ok: false, code: "access_denied" }]);
    expect(await filesUnder(root)).toEqual([]);
  });
});

