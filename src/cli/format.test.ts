import { describe, expect, it } from "vitest";
import { cell, errorLine, MASK, maskSensitive, renderGrid, renderTable } from "./format";

const NOW = Date.parse("2026-11-12T22:41:00Z");
const plain = { color: false };

describe("maskSensitive", () => {
  it("masks credential fields at any depth and leaves the rest", () => {
    const value = { account: "Test", apiKey: "k1", keyIdLast4: "abcd", nested: [{ accessToken: "t", password: "p", note: "hi" }], token: null };
    expect(maskSensitive(value)).toEqual({ account: "Test", apiKey: MASK, keyIdLast4: "abcd", nested: [{ accessToken: MASK, password: MASK, note: "hi" }], token: null });
  });
});

describe("cell", () => {
  it("uses the shared formatters and - for missing", () => {
    expect(cell("kbps", 640, NOW)).toBe("640 kbps");
    expect(cell("kbps", 1400, NOW)).toBe("1.4 Mbps");
    expect(cell("fps", 19.6, NOW)).toBe("20 fps");
    expect(cell("sizeBytes", 41_200_000_000, NOW)).toBe("41.2 GB");
    expect(cell("durationSec", 125, NOW)).toBe("2m");
    expect(cell("thumbnailAt", "2026-11-12T22:36:00Z", NOW)).toBe("5m ago");
    expect(cell("kbps", null, NOW)).toBe("-");
    expect(cell("name", "", NOW)).toBe("-");
  });

  it("shows short word lists inline and summarises the rest", () => {
    expect(cell("capabilities", ["siren", "ptz"], NOW)).toBe("siren, ptz");
    expect(cell("ids", [1, 2], NOW)).toBe("2 items");
    expect(cell("settings", { flipped: true, statusLight: null }, NOW)).toBe("flipped true, statusLight -");
    expect(cell("deep", { a: { b: 1 } }, NOW)).toBe("1 field");
  });
});

describe("renderTable", () => {
  it("renders empty and scalar results", () => {
    expect(renderTable([], plain, NOW)).toBe("No results.\n");
    expect(renderTable(undefined, plain, NOW)).toBe("Done.\n");
    expect(renderTable(3, plain, NOW)).toBe("3\n");
    expect(renderTable({}, plain, NOW)).toBe("No fields.\n");
  });

  it("prints a camera control's answer as its message", () => {
    const change = { camera: "wyze:02DE00000002", name: "Driveway", setting: "nightVision", value: "on", message: "Night vision on for Driveway." };
    expect(renderTable(change, plain, NOW)).toBe("Night vision on for Driveway.\n");
    // Another object with a message keeps its fields.
    expect(renderTable({ message: "Hi.", demo: true }, plain, NOW)).toBe("message  Hi.\ndemo     true\n");
  });

  it("keeps a camera's eight settings inline", () => {
    const settings = { motionDetection: true, notifications: true, nightVision: "auto", statusLight: true, flipped: false, logo: true, spotlight: false, floodlight: null };
    expect(cell("settings", settings, NOW)).toBe(
      "motionDetection true, notifications true, nightVision auto, statusLight true, flipped false, logo true, spotlight false, floodlight -",
    );
  });

  it("prints camera.logo.set's answer as its message", () => {
    const change = { camera: "wyze:02DE00000002", name: "Driveway", setting: "logo", value: false, message: "Logo hidden for Driveway." };
    expect(renderTable(change, plain, NOW)).toBe("Logo hidden for Driveway.\n");
  });

  it("right-aligns numeric columns", () => {
    const out = renderGrid(["NAME", "N"], [["a", "1"], ["bb", "10"]], plain, [false, true]);
    expect(out).toBe("NAME   N\na      1\nbb    10\n");
  });

  it("adds color only when asked", () => {
    const error = { code: "bad_params" as const, message: "Nope." };
    expect(errorLine(error, plain)).toBe("error bad_params: Nope.\n");
    expect(errorLine(error, { color: true })).toContain("\u001b[31merror\u001b[0m");
  });
});

describe("events", () => {
  const ev = (id: string, at: string, extra: Record<string, unknown> = {}) => ({ id, camera: "wyze:02DE00000001", at, type: "motion", durationSec: 25, hasClip: true, name: "Driveway", ...extra });

  it("lists event.list rows by time, camera name, type, length and clip, with the id last", () => {
    const out = renderTable([ev("demo-ev-0002", "2026-11-12T22:36:00Z"), ev("demo-ev-0001", "2026-11-12T20:41:00Z", { type: "person", hasClip: false, durationSec: null, name: "Front door" })], plain, NOW);
    expect(out.split("\n")).toEqual([
      "TIME    CAMERA      TYPE    LENGTH  CLIP  ID",
      "5m ago  Driveway    motion     25s  yes   demo-ev-0002",
      "2h ago  Front door  person       -  no    demo-ev-0001",
      "",
    ]);
  });

  it("shows event.get's picture by size, and a saved clip's path and size", () => {
    const detail = renderTable({ ...ev("demo-ev-0002", "2026-11-12T22:36:00Z"), thumbnail: "cam-media://event/demo-ev-0002/thumbnail", clip: null, data: "A".repeat(4000), mimeType: "image/png" }, plain, NOW);
    expect(detail).toMatch(/^data +3\.0 KB picture \(in --format json\)$/m);
    expect(detail).not.toContain("AAAA");
    const saved = renderTable({ ...ev("demo-ev-0002", "2026-11-12T22:36:00Z"), path: "/tmp/Driveway.mp4", bytes: 117_000, mimeType: "video/mp4" }, plain, NOW);
    expect(saved).toMatch(/^path +\/tmp\/Driveway\.mp4$/m);
    expect(saved).toMatch(/^bytes +117 KB$/m);
  });
});
