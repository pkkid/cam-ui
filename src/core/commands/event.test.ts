import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessControl } from "../access";
import { auditHook, memoryAudit } from "../audit";
import type { Backend } from "../backend";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../demo";
import { createEngine, memorySettings } from "../engine";
import type { AppSettings, EventDetail, EventView, SavedClip } from "../model";
import type { Surface } from "../spec";
import { eventMediaRef, parseEventMediaRef } from "./event";
import { fileStamp } from "./snapshot";

// A demo clock: the demo's events are dated from it.
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;
const CLIPS = path.join(import.meta.dirname, "..", "..", "..", "test", "fixtures", "demo");

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cam-ui-M5.2-event-"));
  folder = path.join(root, "Snapshots");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) out.push(path.relative(dir, path.join(e.parentPath, e.name)));
  return out.sort();
}

type Opts = { surface?: Surface; settings?: Partial<AppSettings>; backend?: Backend; limited?: boolean; audit?: ReturnType<typeof memoryAudit> };

/** A demo engine with the committed clips. `limited`: the access check a live CLI or MCP host has. */
function engine(o: Opts = {}) {
  const settings = memorySettings({ snapshotDir: folder, ...o.settings });
  const surface = o.surface ?? "ui";
  return createEngine({
    backends: [o.backend ?? createDemoBackend({ clock, clipsDir: CLIPS })],
    streams: createDemoStreams(),
    settings,
    surface,
    clock,
    host: { demo: true },
    ...(o.limited ? { authorize: accessControl(settings, surface).authorize } : {}),
    ...(o.audit ? { onExecuted: auditHook(o.audit) } : {}),
  });
}

async function ok<R>(e: ReturnType<typeof engine>, id: string, params?: unknown): Promise<R> {
  const res = await e.execute<R>(id, params);
  if (!res.ok) throw new Error(`${id}: ${res.error.code}: ${res.error.message}`);
  return res.result;
}

async function code(e: ReturnType<typeof engine>, id: string, params?: unknown): Promise<string | false> {
  const res = await e.execute(id, params);
  return !res.ok && res.error.code;
}

/** A demo backend whose Driveway has events but no clips. */
function withoutDrivewayClips(): Backend {
  const demo = createDemoBackend({ clock, clipsDir: CLIPS });
  return {
    ...demo,
    cameras: async () =>
      (await demo.cameras()).map((c) => (c.id === DEMO_IDS.driveway ? { ...c, capabilities: c.capabilities.filter((cap) => cap !== "event_clips") } : c)),
  };
}

describe("event.list", () => {
  it("lists every camera's events newest first with display names", async () => {
    const e = engine({ settings: { cameras: { [DEMO_IDS.driveway]: { name: "Front drive" } } } });
    const events = await ok<EventView[]>(e, "event.list");
    expect(events.length).toBeGreaterThan(20);
    expect(events.map((v) => v.at)).toEqual([...events.map((v) => v.at)].sort().reverse());
    expect(events.some((v) => v.camera === DEMO_IDS.driveway && v.name === "Front drive")).toBe(true);
    expect(events.find((v) => v.camera === DEMO_IDS.frontDoor)?.name).toBe("Front door");
    expect(events.some((v) => v.camera === DEMO_IDS.shed)).toBe(false);
    expect(Object.keys(events[0] ?? {}).sort()).toEqual(["at", "camera", "durationSec", "hasClip", "id", "name", "type"]);
  });

  it("pages exclusively before a timestamp and rejects invalid cursors", async () => {
    const e = engine();
    const first = await ok<EventView[]>(e, "event.list", { limit: 5 });
    const before = first[4]!.at;
    const more = await ok<EventView[]>(e, "event.list", { limit: 5, before });
    expect(more).toHaveLength(5);
    expect(more.every(ev => ev.at < before)).toBe(true);
    expect(await code(e, "event.list", { before: "no" })).toBe("bad_params");
  });

  it("filters by cameras (ids or names), types, since and limit", async () => {
    const e = engine();
    const drive = await ok<EventView[]>(e, "event.list", { cameras: ["driveway", DEMO_IDS.driveway] });
    expect(drive.length).toBeGreaterThan(0);
    expect(drive.every((v) => v.camera === DEMO_IDS.driveway)).toBe(true);
    const people = await ok<EventView[]>(e, "event.list", { types: ["person"] });
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((v) => v.type === "person")).toBe(true);
    const since = "2026-12-05T08:00:00-02:00"; // 10:00 UTC, with an offset
    const recent = await ok<EventView[]>(e, "event.list", { since });
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.every((v) => Date.parse(v.at) >= Date.parse(since))).toBe(true);
    const all = await ok<EventView[]>(e, "event.list");
    expect((await ok<EventView[]>(e, "event.list", { limit: 3 })).map((v) => v.id)).toEqual(all.slice(0, 3).map((v) => v.id));
  });

  it("still lists an offline camera's events: they are the brand's cloud recordings, so camera_offline does not apply", async () => {
    const garage = await ok<EventView[]>(engine(), "event.list", { cameras: ["Garage"] });
    expect(garage.length).toBeGreaterThan(0);
  });

  it("answers not_supported for a camera without events and bad_params for bad params", async () => {
    const e = engine();
    const shed = await e.execute("event.list", { cameras: ["Shed"] });
    expect(!shed.ok && shed.error).toMatchObject({ code: "not_supported", detail: { capability: "events" } });
    for (const params of [{ cameras: [] }, { cameras: ["Nope"] }, { cameras: "Driveway" }, { types: ["ghost"] }, { since: "yesterday" }, { limit: 0 }, { limit: 1.5 }, { extra: 1 }]) {
      expect(await code(e, "event.list", params), JSON.stringify(params)).toBe("bad_params");
    }
  });

  it("lists nothing when signed out, as camera.list does", async () => {
    expect(await ok<EventView[]>(engine({ backend: createDemoBackend({ clock, scenario: "signed_out" }) }), "event.list")).toEqual([]);
  });

  it("is a query polled every 30 seconds", () => {
    expect(engine().commands().find((c) => c.id === "event.list")).toMatchObject({ effect: "query", needs: "events", poll: 30 });
  });
});

describe("event.get", () => {
  it("answers the event with cam-media refs in the window, never a picture", async () => {
    const e = engine();
    const [first] = await ok<EventView[]>(e, "event.list", { cameras: ["Driveway"] });
    const got = await ok<EventDetail>(e, "event.get", { event: first?.id });
    expect(got).toMatchObject({ ...first, thumbnail: `cam-media://event/${first?.id}/thumbnail` });
    expect(got.clip).toBe(first?.hasClip ? `cam-media://event/${first?.id}/clip` : null);
    expect(got).not.toHaveProperty("data");
  });

  it("has no clip ref for an event without a clip, or a camera without event_clips", async () => {
    const e = engine({ backend: withoutDrivewayClips() });
    const all = await ok<EventView[]>(e, "event.list");
    const noClip = all.find((v) => !v.hasClip && v.camera !== DEMO_IDS.driveway);
    const drive = all.find((v) => v.hasClip && v.camera === DEMO_IDS.driveway);
    expect((await ok<EventDetail>(e, "event.get", { event: noClip?.id })).clip).toBeNull();
    expect((await ok<EventDetail>(e, "event.get", { event: drive?.id })).clip).toBeNull();
  });

  for (const surface of ["cli", "mcp"] as const) {
    it(`gives the thumbnail on the ${surface} only while Allow camera images is on`, async () => {
      const off = engine({ surface, limited: true });
      const [first] = await ok<EventView[]>(off, "event.list", { limit: 1 });
      expect(await ok<EventDetail>(off, "event.get", { event: first?.id })).not.toHaveProperty("data");
      const on = await ok<EventDetail>(engine({ surface, limited: true, settings: { allowImages: true } }), "event.get", { event: first?.id });
      expect(on.mimeType).toBe("image/png");
      expect([...Buffer.from(on.data as string, "base64").subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    });
  }

  it("answers bad_params for an unknown event or bad params", async () => {
    const e = engine();
    for (const params of [{}, { event: "" }, { event: 3 }, { event: "demo-ev-nope" }, { event: "demo-ev-0001", extra: 1 }]) {
      expect(await code(e, "event.get", params), JSON.stringify(params)).toBe("bad_params");
    }
  });

  it("is never cached, since it can carry a picture", () => {
    expect(engine().commands().find((c) => c.id === "event.get")).toMatchObject({ effect: "query", needs: "events", poll: null });
  });
});

describe("event.clip.save", () => {
  const clipOf = async (e: ReturnType<typeof engine>, camera = "Driveway") => {
    const event = (await ok<EventView[]>(e, "event.list", { cameras: [camera] })).find((v) => v.hasClip);
    if (!event) throw new Error("no event with a clip");
    return event;
  };

  it("saves the clip as a new private MP4 in the snapshot folder", async () => {
    const e = engine();
    const event = await clipOf(e);
    const saved = await ok<SavedClip>(e, "event.clip.save", { event: event.id });
    expect(saved).toMatchObject({ ...event, mimeType: "video/mp4" });
    expect(path.dirname(saved.path)).toBe(folder);
    expect(path.basename(saved.path)).toBe(`Driveway ${fileStamp(Date.parse(event.at))} ${event.type}.mp4`);
    const bytes = await readFile(saved.path);
    expect(bytes.equals(await readFile(path.join(CLIPS, "events", "driveway.mp4")))).toBe(true);
    expect(saved.bytes).toBe(bytes.byteLength);
    if (process.platform !== "win32") expect((await stat(saved.path)).mode & 0o777).toBe(0o600);
    // Never over an existing file.
    const again = await ok<SavedClip>(e, "event.clip.save", { event: event.id });
    expect(path.basename(again.path)).toBe(`Driveway ${fileStamp(Date.parse(event.at))} ${event.type} (2).mp4`);
    expect(await filesUnder(root)).toHaveLength(2);
  });

  it("saves into path: a folder (made when missing) or a new .mp4 name, never over a file", async () => {
    const e = engine();
    const event = await clipOf(e, "Backyard");
    const inFolder = await ok<SavedClip>(e, "event.clip.save", { event: event.id, path: path.join(root, "Clips") });
    expect(path.dirname(inFolder.path)).toBe(path.join(root, "Clips"));
    const named = await ok<SavedClip>(e, "event.clip.save", { event: event.id, path: path.join(root, "one.mp4") });
    expect(named.path).toBe(path.join(root, "one.mp4"));
    const taken = path.join(root, "taken.mp4");
    await writeFile(taken, "mine");
    expect(await code(e, "event.clip.save", { event: event.id, path: taken })).toBe("bad_params");
    expect(await readFile(taken, "utf8")).toBe("mine");
  });

  it("saves an offline camera's clip: camera_offline does not apply to cloud recordings", async () => {
    const e = engine();
    const saved = await ok<SavedClip>(e, "event.clip.save", { event: (await clipOf(e, "Garage")).id });
    expect(path.basename(saved.path)).toMatch(/^Garage /);
  });

  it("takes out on the command line only", async () => {
    const cli = engine({ surface: "cli" });
    const event = await clipOf(cli);
    const saved = await ok<SavedClip>(cli, "event.clip.save", { event: event.id, out: path.join(root, "cli") });
    expect(path.dirname(saved.path)).toBe(path.join(root, "cli"));
    expect(await code(engine(), "event.clip.save", { event: event.id, out: root })).toBe("bad_params");
    expect(await code(cli, "event.clip.save", { event: event.id, out: root, path: root })).toBe("bad_params");
  });

  it("answers not_supported for a camera without event_clips, before fetching anything", async () => {
    const e = engine({ backend: withoutDrivewayClips() });
    const event = await clipOf(e);
    const res = await e.execute("event.clip.save", { event: event.id });
    expect(!res.ok && res.error).toMatchObject({ code: "not_supported", detail: { capability: "event_clips" } });
    expect(await filesUnder(root)).toEqual([]);
  });

  it("answers bad_params for no clip, no folder, an unknown event or bad params", async () => {
    const e = engine();
    const noClip = (await ok<EventView[]>(e, "event.list")).find((v) => !v.hasClip);
    expect(await code(e, "event.clip.save", { event: noClip?.id })).toBe("bad_params");
    expect(await code(engine({ settings: { snapshotDir: null } }), "event.clip.save", { event: (await clipOf(e)).id })).toBe("bad_params");
    for (const params of [{}, { event: "" }, { event: "demo-ev-nope" }, { event: "demo-ev-0001", extra: 1 }]) {
      expect(await code(e, "event.clip.save", params), JSON.stringify(params)).toBe("bad_params");
    }
    expect(await filesUnder(root)).toEqual([]);
  });

  for (const surface of ["cli", "mcp"] as const) {
    it(`is refused on the ${surface} while Allow camera images is off, and audited without the video`, async () => {
      const audit = memoryAudit();
      const off = engine({ surface, limited: true, audit, settings: { cliAccess: "full", mcpAccess: "changes" } });
      const event = await clipOf(off);
      const denied = await off.execute("event.clip.save", { event: event.id });
      expect(!denied.ok && denied.error.code).toBe("access_denied");
      expect(!denied.ok && denied.error.message).toContain("Allow camera images is off");
      expect(await filesUnder(root)).toEqual([]);

      const on = engine({ surface, limited: true, audit, settings: { allowImages: true } });
      const saved = await ok<SavedClip>(on, "event.clip.save", { event: event.id });
      expect((await stat(saved.path)).size).toBeGreaterThan(1000);
      const lines = audit.entries.filter((a) => a.id === "event.clip.save");
      expect(lines.map((a) => a.ok)).toEqual([false, true]);
      const text = JSON.stringify(audit.entries);
      expect(text).not.toContain("ftyp");
      expect(text.length).toBeLessThan(2000);
      expect(Object.keys(lines[1] ?? {}).sort()).toEqual(["effect", "id", "ok", "params", "surface", "time"].sort());
    });
  }

  it("is a write that needs event_clips and Allow camera images", () => {
    expect(engine().commands().find((c) => c.id === "event.clip.save")).toMatchObject({ effect: "write", needs: "event_clips", sensitive: "image" });
  });
});

describe("cam-media refs", () => {
  it("round-trip an event id, and refuse anything else", () => {
    const ref = eventMediaRef("a/b c?#", "clip");
    expect(ref).toBe("cam-media://event/a%2Fb%20c%3F%23/clip");
    expect(parseEventMediaRef(ref)).toEqual({ id: "a/b c?#", kind: "clip" });
    for (const bad of ["cam-media://event/x/poster", "https://event/x/clip", "cam-media://event//clip", "cam-media://event/x/clip?u=1", "cam-media://event/%E0/clip"]) {
      expect(parseEventMediaRef(bad), bad).toBeNull();
    }
  });
});
