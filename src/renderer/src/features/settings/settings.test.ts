import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { demoEngine, runOk } from "../../../../core/commands/testkit";
import type { AuditList } from "../../../../core/audit";
import type { AccountSummary, AppInfo, AppSettings, CameraView } from "../../../../core/model";
import {
  ACCESS_DETAIL,
  ACCESS_OPTIONS,
  appearanceSummary,
  auditResult,
  auditSummary,
  camerasSummary,
  DEFAULT_WALL_PREFS,
  type GroupRow,
  groupsPlan,
  groupsProblem,
  headerLine,
  MCP_ADD,
  moveItem,
  orderWrites,
  parseWallPrefs,
  platformLine,
  SETTINGS_SECTIONS,
  sectionId,
  shortcutsSummary,
  wallSummary,
} from "./logic";

const here = fileURLToPath(new URL(".", import.meta.url));
const source = (f: string) => readFileSync(join(here, f), "utf8");
/** The section files (parts.tsx defines Group and Row themselves). */
const sources = readdirSync(here).filter((f) => f.endsWith(".tsx") && f !== "parts.tsx");

describe("Settings page", () => {
  it("has a deep-link id per section, in page order", () => {
    expect(SETTINGS_SECTIONS).toEqual(["appearance", "wall", "cameras", "account", "agents", "shortcuts", "about"]);
    expect(sectionId("cameras")).toBe("settings-cameras");
  });

  it("says who is signed in, how many cameras and the version", () => {
    const demo: AccountSummary = { brand: "demo", label: "Demo", signedIn: true, email: "alex@example.com", name: "Alex", plan: null, cameras: 7, setup: { kind: "account", fields: [], secondFactor: false } };
    expect(headerLine([demo], "0.1.0")).toBe("alex@example.com · 7 cameras · Cam UI 0.1.0");
    expect(headerLine([{ ...demo, signedIn: false }], null)).toBe("No camera account yet");
  });

  it("gives every section and row a plain-text title, so Places can index them", () => {
    // Places reads <Section>, <Group> and <Row> titles from the source (as Mesh UI's scripts/places.ts).
    for (const f of sources) {
      for (const m of source(f).matchAll(/<(?:Section|Group|Row)\s[^>]*?\btitle=(\S+)/g)) {
        // Shortcut rows take the registry's labels; everything else is a literal.
        if (!m[1]?.startsWith('"')) expect(`${f}: ${m[1]}`).toMatch(/title=\{action\.label\}|: \{action\.label\}$/);
      }
    }
    const titles = sources.flatMap((f) => [...source(f).matchAll(/<(?:Section|Group)\b[^>]*?\btitle="([^"]+)"/g)].map((m) => m[1]));
    expect(titles).toEqual(expect.arrayContaining(["Appearance", "Wall", "Cameras", "Camera accounts", "Command line and agents", "Keyboard shortcuts", "About"]));
  });

  it("writes app settings only through app.*, the stream choices and sign-out, and never with a brand check", () => {
    for (const f of sources) {
      const text = source(f);
      for (const m of text.matchAll(/(?:execute|useSettingsWrite|useCommand)(?:<[^>]*>)?\("([a-z_.]+)"/g)) {
        expect(`${f}: ${m[1]}`).toMatch(/: (app\.|stream\.path\.set$|stream\.restart$|camera\.import$|auth\.logout$)/);
      }
      expect(text).not.toMatch(/brand\s*===|\.brand\s*==/);
      expect(text).not.toMatch(/window\.cam\b/);
    }
  });
});

describe("Appearance", () => {
  it("names the themes picked and the mode", () => {
    expect(appearanceSummary("system", "Classic", "Gruvbox Hard")).toBe("Gruvbox Hard in dark, Classic in light · follows the system");
    expect(appearanceSummary("dark", "Grove", "Grove")).toBe("Grove · always dark");
  });
});

describe("Wall view settings", () => {
  it("reads stored prefs over the defaults and drops bad values", () => {
    expect(parseWallPrefs(null)).toEqual(DEFAULT_WALL_PREFS);
    expect(parseWallPrefs("not json")).toEqual(DEFAULT_WALL_PREFS);
    expect(parseWallPrefs("[1]")).toEqual(DEFAULT_WALL_PREFS);
    expect(parseWallPrefs(JSON.stringify({ layout: "1+5", showNames: false, smallQuality: "hd", keepStreams: true, extra: 1 }))).toEqual({
      ...DEFAULT_WALL_PREFS,
      layout: "1+5",
      showNames: false,
      smallQuality: "hd",
      keepStreams: true,
    });
    expect(parseWallPrefs(JSON.stringify({ layout: "9x9", showBadge: "yes", smallQuality: "4k" }))).toEqual(DEFAULT_WALL_PREFS);
  });

  it("summarises the prefs as the mockup does", () => {
    expect(wallSummary(DEFAULT_WALL_PREFS)).toBe("Auto layout, names shown, SD on small tiles");
  });
});

describe("Cameras", () => {
  const cams = (orders: (number | null)[]) => orders.map((order, i) => ({ id: `c${i}`, order }));

  it("moves one item and keeps the rest in order", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(["a", "b"], 0, 5)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], -1, 0)).toEqual(["a", "b"]);
  });

  it("writes an order only for cameras whose place changed", () => {
    // First reorder from automatic order: every camera gets its index.
    expect(orderWrites(cams([null, null, null]), ["c1", "c0", "c2"])).toEqual([
      { camera: "c1", order: 0 },
      { camera: "c0", order: 1 },
      { camera: "c2", order: 2 },
    ]);
    // Already explicit: only the two that swapped.
    expect(orderWrites(cams([0, 1, 2, 3]), ["c0", "c2", "c1", "c3"])).toEqual([
      { camera: "c2", order: 1 },
      { camera: "c1", order: 2 },
    ]);
    expect(orderWrites(cams([0, 1]), ["c0", "c1", "gone"])).toEqual([]);
  });

  it("summarises cameras, hidden ones and groups", () => {
    expect(camerasSummary([{ hidden: false }, { hidden: true }, { hidden: false }], 2)).toBe("3 cameras, 1 hidden from the wall · 2 groups");
    expect(camerasSummary([{ hidden: false }], 0)).toBe("1 camera · no groups");
  });
});

describe("Edit groups", () => {
  const row = (key: number, original: string | null, name: string): GroupRow => ({ key, original, name });

  it("refuses empty, duplicate, long and too many names", () => {
    expect(groupsProblem([row(1, null, "Outside"), row(2, null, "Inside")])).toBeNull();
    expect(groupsProblem([row(1, null, "  ")])).toMatch(/needs a name/);
    expect(groupsProblem([row(1, null, "Outside"), row(2, null, "outside ")])).toMatch(/twice/);
    expect(groupsProblem([row(1, null, "x".repeat(65))])).toMatch(/64/);
    expect(groupsProblem(Array.from({ length: 21 }, (_, i) => row(i, null, `G${i}`)))).toMatch(/20/);
  });

  it("keeps a renamed group's cameras; a case-only rename needs no moves", () => {
    const cameras = [
      { id: "a", group: "Outside" },
      { id: "b", group: "Inside" },
      { id: "c", group: "Outside" },
      { id: "d", group: null },
    ];
    const plan = groupsPlan([row(1, "Inside", "Upstairs"), row(2, "Outside", "outside"), row(3, null, " Garage ")], cameras);
    expect(plan.groups).toEqual(["Upstairs", "outside", "Garage"]);
    expect(plan.moves).toEqual([{ camera: "b", group: "Upstairs" }]);
  });
});

describe("Command line and agents", () => {
  it("lists the four access levels with what each allows", () => {
    expect(ACCESS_OPTIONS.map((o) => o.value)).toEqual(["off", "read", "changes", "full"]);
    for (const o of ACCESS_OPTIONS) expect(ACCESS_DETAIL[o.value]).toBeTruthy();
  });

  it("offers the setup snippets from cli-and-mcp.md", () => {
    const doc = readFileSync(join(here, "../../../../../docs/architecture/cli-and-mcp.md"), "utf8");
    for (const m of MCP_ADD) expect(doc).toContain(m.text);
  });

  it("summarises the audit list and names each result", () => {
    const audit: AuditList = {
      entries: [
        { at: "2026-12-04T15:02:00Z", surface: "mcp", id: "camera.list", effect: "query", ok: true, code: null },
        { at: "2026-12-04T15:02:00Z", surface: "mcp", id: "camera.snapshot", effect: "query", ok: false, code: "access_denied" },
      ],
      week: [],
      weekTotal: 14,
      needsConfirm: 0,
      mcpLastAt: null,
    };
    expect(auditSummary(audit)).toBe("14 calls this week, 1 blocked");
    expect(auditSummary({ ...audit, entries: [], weekTotal: 0 })).toBe("No calls this week");
    expect(auditResult({ ok: true, code: null }).label).toBe("ok");
    expect(auditResult({ ok: false, code: "access_denied" }).label).toBe("blocked");
    expect(auditResult({ ok: false, code: "needs_confirm" }).label).toBe("needs confirm");
  });
});

describe("Keyboard shortcuts and About", () => {
  it("summarises the shortcuts", () => {
    expect(shortcutsSummary(6, 0)).toBe("6 rebindable, all at their defaults");
    expect(shortcutsSummary(6, 2)).toBe("6 rebindable, 2 changed");
  });

  it("describes the platform", () => {
    const info: AppInfo = { install: "dev", update: { state: "unsupported", version: null, channel: "latest", checkedAt: null, progress: null, error: null }, version: "0.1.0", electron: "45.3.1", os: "linux", arch: "x64", demo: true };
    expect(platformLine(info)).toBe("Electron 45.3.1 · Linux x64 · demo cameras");
    expect(platformLine({ ...info, electron: null, os: "darwin", arch: "arm64", demo: false })).toBe("macOS arm64");
  });

  it("ships the go2rtc notice", () => {
    const notices = readFileSync(join(here, "../../../../../THIRD_PARTY_NOTICES.md"), "utf8");
    expect(notices).toMatch(/## go2rtc/);
    expect(notices).toMatch(/MIT License/);
  });
});

describe("the writes Settings makes, on the demo backend", () => {
  it("reorders, regroups and renames, and a fresh engine on the same settings sees it (persists across restart)", async () => {
    const settings: Partial<AppSettings> = {};
    const engine = demoEngine({ settings });
    const before = await runOk<CameraView[]>("camera.list", {}, engine);
    const ids = moveItem(
      before.map((c) => c.id),
      before.length - 1,
      0,
    );
    for (const w of orderWrites(before, ids)) await runOk("app.cameras.set", w, engine);
    await runOk("app.groups.set", { groups: ["Outside"] }, engine);
    const first = ids[0] as string;
    await runOk("app.cameras.set", { camera: first, group: "Outside" }, engine);
    // Rename the group as Edit groups does: groups first, then its cameras.
    const plan = groupsPlan([{ key: 1, original: "Outside", name: "Yard" }], await runOk<CameraView[]>("camera.list", {}, engine));
    await runOk("app.groups.set", { groups: plan.groups }, engine);
    for (const m of plan.moves) await runOk("app.cameras.set", m, engine);

    const saved = await runOk<AppSettings>("app.settings.get", {}, engine);
    const restarted = demoEngine({ settings: saved });
    const after = await runOk<CameraView[]>("camera.list", {}, restarted);
    expect(after.map((c) => c.id)).toEqual(ids);
    expect(after[0]?.group).toBe("Yard");
    expect((await runOk<AppSettings>("app.settings.get", {}, restarted)).groups).toEqual(["Yard"]);
  });
});
