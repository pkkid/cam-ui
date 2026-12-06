import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demoEngine, runOk } from "./commands/testkit";
import { DEFAULT_SETTINGS } from "./engine";
import type { AppSettings } from "./model";
import { cleanSettings, fileSettings, moveCameraPrefs } from "./settings";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cam-ui-settings-test-"));
  file = join(dir, "sub", "settings.json");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const readJson = async () => JSON.parse(await readFile(file, "utf8")) as AppSettings;

describe("fileSettings", () => {
  it("reads the defaults when the file is missing, and writes on update", async () => {
    const store = fileSettings(file);
    expect(await store.get()).toEqual(DEFAULT_SETTINGS);
    await store.update({ groups: ["Outside"] });
    expect(await readJson()).toEqual({ ...DEFAULT_SETTINGS, groups: ["Outside"] });
  });

  it("writes atomically with mode 600 and leaves no temp files", async () => {
    const store = fileSettings(file);
    await Promise.all([store.update({ groups: ["A"] }), store.update({ snapshotDir: "/tmp/x" }), store.update({ allowImages: true })]);
    // Every update applies on a fresh read, so none is lost.
    expect(await readJson()).toMatchObject({ groups: ["A"], snapshotDir: "/tmp/x", allowImages: true });
    expect(await readdir(join(dir, "sub"))).toEqual(["settings.json"]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("sees another process's change on get and reload, and never writes back a stale copy", async () => {
    const window = fileSettings(file);
    const cli = fileSettings(file);
    await cli.get();
    await window.update({ mcpAccess: "off" });
    expect((await cli.get()).mcpAccess).toBe("off");
    expect((await cli.reload?.())?.mcpAccess).toBe("off");
    await cli.update({ groups: ["G"] });
    expect(await readJson()).toMatchObject({ mcpAccess: "off", groups: ["G"] });
  });

  it("reads the file again only when it changed on disk", async () => {
    const store = fileSettings(file);
    await store.update({ groups: ["A"] });
    const first = await store.get();
    // Unchanged on disk (its own save included): the same object, no read.
    expect(await store.get()).toBe(first);
    await writeFile(file, JSON.stringify({ groups: ["B", "C"] }));
    expect((await store.get()).groups).toEqual(["B", "C"]);
    // Deleted: what this process last had, not the defaults.
    await rm(file);
    expect((await store.get()).groups).toEqual(["B", "C"]);
  });

  it("shows the window engine a setting the CLI engine saved", async () => {
    const window = demoEngine({ settings: fileSettings(file), surface: "ui" });
    const cli = demoEngine({ settings: fileSettings(file), surface: "cli" });
    // The window has read (and cached) its settings before the CLI saves.
    expect((await runOk<AppSettings>("app.settings.get", {}, window)).groups).toEqual([]);
    await runOk("app.groups.set", { groups: ["Outside"] }, cli);
    expect((await runOk<AppSettings>("app.settings.get", {}, window)).groups).toEqual(["Outside"]);
  });

  it("drops unknown keys and bad values from a hand-edited file", async () => {
    const path = join(dir, "settings.json");
    await writeFile(
      path,
      JSON.stringify({
        groups: ["A", "A", 3, ""],
        cameras: { "demo:1": { hidden: "yes", order: 2, name: "Porch", token: "x" }, "demo:2": "bad" },
        cliAccess: "root",
        mcpAccess: "read",
        allowImages: 1,
        apiKey: "secret",
      }),
    );
    const s = await fileSettings(path).get();
    expect(s).toEqual({ ...DEFAULT_SETTINGS, groups: ["A"], cameras: { "demo:1": { order: 2, name: "Porch" } }, mcpAccess: "read" });
    expect(s).not.toHaveProperty("apiKey");
  });

  it("reads a file that is not JSON as the defaults", async () => {
    const path = join(dir, "settings.json");
    await writeFile(path, "{ not json");
    expect(await fileSettings(path).get()).toEqual(DEFAULT_SETTINGS);
  });

  it("fills fields the file lacks from initial", async () => {
    expect((await fileSettings(file, { cliAccess: "read" }).get()).cliAccess).toBe("read");
  });

  it("backs the app commands", async () => {
    const engine = demoEngine({ settings: fileSettings(file) });
    await runOk("app.groups.set", { groups: ["Outside"] }, engine);
    await runOk("app.cameras.set", { camera: "Shed", group: "Outside", order: 0 }, engine);
    const disk = await readJson();
    expect(disk.groups).toEqual(["Outside"]);
    expect(Object.values(disk.cameras)).toEqual([{ group: "Outside", order: 0 }]);
  });
});

describe("cleanSettings", () => {
  it("returns a copy of the base for anything that is not an object", () => {
    for (const raw of [null, 3, "x", []]) expect(cleanSettings(raw)).toEqual(DEFAULT_SETTINGS);
  });
});

describe("moveCameraPrefs", () => {
  const prefs = { quality: "sd", path: "tutk", name: "Porch", group: "Outside", order: 3, hidden: true } as const;

  it("moves every saved pref from an old id to the new one, once", async () => {
    const store = fileSettings(file);
    await store.update({ cameras: { "brand:OLD1": prefs, "brand:keep": { order: 1 } } });
    expect(await moveCameraPrefs(store, { "brand:OLD1": "brand:new1", "brand:OLD2": "brand:new2" })).toBe(1);
    expect((await readJson()).cameras).toEqual({ "brand:new1": prefs, "brand:keep": { order: 1 } });
    // Nothing left under the old id: a second run moves nothing and writes nothing.
    const before = (await stat(file)).mtimeMs;
    expect(await moveCameraPrefs(store, { "brand:OLD1": "brand:new1" })).toBe(0);
    expect((await stat(file)).mtimeMs).toBe(before);
  });

  it("keeps prefs already saved under the new id over the old ones", async () => {
    const store = fileSettings(file);
    await store.update({ cameras: { "brand:OLD": prefs, "brand:new": { name: "Front" } } });
    await moveCameraPrefs(store, { "brand:OLD": "brand:new" });
    expect((await store.get()).cameras).toEqual({ "brand:new": { ...prefs, name: "Front" } });
  });

  it("reads the file afresh, so prefs another process saved are not lost", async () => {
    const store = fileSettings(file);
    await store.update({ groups: [] });
    await writeFile(file, JSON.stringify({ cameras: { "brand:OLD": { name: "Porch" }, "brand:other": { order: 2 } } }));
    expect(await moveCameraPrefs(store, { "brand:OLD": "brand:new" })).toBe(1);
    expect((await readJson()).cameras).toEqual({ "brand:new": { name: "Porch" }, "brand:other": { order: 2 } });
  });
});
