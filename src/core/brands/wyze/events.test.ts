/**
 * Wyze events against the fake (test/fake-wyze/): get_event_list on
 * app-core, signed, mapped to CameraEvents from the captured tags and
 * values; cameras in batches, pages, `since`; and event media looked up
 * per call, https only (or the loopback fake), size-capped, with no URL in
 * any result, log entry or error.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEVICES, FAKE_MEDIA, type FakeAccount, type FakeDevice, PLAIN } from "../../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { Backend, BrandSecrets } from "../../backend";
import { BackendError } from "../../errors";
import { MAX_EVENT_LIMIT } from "../../commands/event";
import { createEngine, memorySettings } from "../../engine";
import type * as M from "../../model";
import { createWyzeBackend, type WyzeBackendDeps } from "./backend";
import { cameraId } from "./cameras";
import { hashPassword, type RequestLogEntry, WyzeClient } from "./client";
import { MEDIA_ITEM_BYTES } from "../../media";
import { DEFAULT_LIMIT, EVENT_BATCH, EVENT_PAGE, LOOKUP_WINDOW_MS, eventDuration, eventHasClip, eventType, MAX_MEDIA_BYTES, TAG_TYPES, VALUE_TYPES } from "./events";

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const clock = () => NOW;
const KITCHEN = "02AA00000002"; // WYZE_CAKP2JFUS
const HALLWAY = "02AA00000003"; // HL_CAM4
const GARAGE = "02AA0000000B"; // WYZE_CAKP2JFUS, offline: no events in the fake

let wyze: FakeWyze | null = null;
afterEach(async () => {
  await wyze?.close();
  wyze = null;
});

type Opts = { devices?: FakeDevice[]; accounts?: FakeAccount[]; deps?: Partial<WyzeBackendDeps>; fetch?: typeof fetch };

/** A signed-in Wyze backend on the fake, its log, and camera ids by MAC. */
async function signedIn(opts: Opts = {}) {
  const fake = await startFakeWyze({ clock, ...(opts.devices ? { devices: opts.devices } : {}), ...(opts.accounts ? { accounts: opts.accounts } : {}) });
  wyze = fake;
  const c = new WyzeClient({ hosts: fake.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
    apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
  });
  const idKey = "f".repeat(64);
  let data: Record<string, unknown> | null = { idKey, tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } };
  const secrets: BrandSecrets = {
    load: async () => data,
    save: async (d) => ((data = structuredClone(d)), "keychain"),
    clear: async () => void (data = null),
    storage: async () => "keychain",
  };
  const log: RequestLogEntry[] = [];
  const backend = createWyzeBackend({
    secrets,
    hosts: fake.hosts,
    clock,
    retryBackoffMs: [0, 0],
    onLog: (e) => log.push(e),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...opts.deps,
  });
  const id = (mac: string) => cameraId(mac, idKey);
  return { backend, fake, log, id, secrets: () => data };
}

async function failure(p: Promise<unknown>): Promise<BackendError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof BackendError) return err;
    throw err;
  }
  throw new Error("expected a BackendError");
}

const events = (b: Backend, q: M.EventQuery) => b.events?.(q) ?? Promise.reject(new Error("no events"));
const media = (b: Backend, id: string, kind: M.EventMediaKind) => b.eventMedia?.(id, kind) ?? Promise.reject(new Error("no eventMedia"));

/** Anything that looks like a media URL or its signature. */
function leaksUrl(text: string, fake: FakeWyze): boolean {
  return text.includes("/media/") || text.includes("sig=") || text.includes(fake.origin) || /https?:\/\//.test(text);
}

describe("Wyze event mapping", () => {
  it("maps only the captured tags (101, 102, 103) and value (13); any other code is not guessed", () => {
    expect(TAG_TYPES).toEqual({ 101: "person", 102: "vehicle", 103: "pet" });
    expect(VALUE_TYPES).toEqual({ "13": "motion" });
    expect(eventType({ event_value: "13", tag_list: [101] })).toBe("person");
    expect(eventType({ event_value: "13", tag_list: [102] })).toBe("vehicle");
    expect(eventType({ event_value: "13", tag_list: [103] })).toBe("pet");
    // No known tag: the value decides; an unseen value is "other".
    expect(eventType({ event_value: "13", tag_list: [] })).toBe("motion");
    expect(eventType({ event_value: "13", tag_list: [104] })).toBe("motion");
    expect(eventType({ event_value: "1", tag_list: [] })).toBe("other");
    expect(eventType({ event_value: "2" })).toBe("other");
    expect(eventType({ tag_list: [999, 103] })).toBe("pet");
    expect(eventType({})).toBe("other");
    expect(eventType({ event_value: "constructor", tag_list: ["toString"] })).toBe("other");
  });

  it("reads clips from file_list types 2 and 3, and the length from event_resources", () => {
    expect(eventHasClip({ file_list: [{ type: 1, url: "u" }] })).toBe(false);
    expect(eventHasClip({ file_list: [{ type: 1, url: "u" }, { type: 3, url: "u" }] })).toBe(true);
    expect(eventHasClip({ file_list: [{ type: 2, url: "u" }] })).toBe(true);
    expect(eventHasClip({})).toBe(false);
    expect(eventDuration({ event_resources: { begin_time: NOW, end_time: NOW + 12_000 } })).toBe(12);
    // Seconds work too: the capture kept only the type.
    expect(eventDuration({ event_resources: { begin_time: 1_790_000_000, end_time: 1_790_000_030 } })).toBe(30);
    expect(eventDuration({ event_resources: { begin_time: NOW, end_time: NOW } })).toBeNull();
    expect(eventDuration({ event_resources: { begin_time: NOW, end_time: NOW + 2 * 3600_000 } })).toBeNull();
    expect(eventDuration({})).toBeNull();
  });
});

describe("Wyze events()", () => {
  it("lists each camera's events newest first with the captured tags mapped, clips and lengths", async () => {
    const { backend, fake, id } = await signedIn();
    const list = await events(backend, { cameras: [id(KITCHEN), id(HALLWAY), id(GARAGE)] });
    expect(list.map((e) => [e.camera, e.type, e.hasClip, e.durationSec])).toEqual([
      [id(KITCHEN), "pet", true, 12],
      [id(HALLWAY), "pet", true, 12],
      [id(KITCHEN), "vehicle", false, 10],
      [id(HALLWAY), "vehicle", false, 10],
      [id(KITCHEN), "person", true, 30],
      [id(HALLWAY), "person", true, 30],
    ]);
    expect(list[0]?.at).toBe(new Date(NOW - 12 * 60_000).toISOString());
    expect(Object.keys(list[0] ?? {}).sort()).toEqual(["at", "camera", "durationSec", "hasClip", "id", "type"]);
    // One signed app-core request for all three, sent as the capture sent it.
    const sent = fake.requests.filter((r) => r.path === PATHS.eventList);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers.signature2).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[0]?.body).toMatchObject({ device_id_list: [KITCHEN, HALLWAY, GARAGE], device_mac_list: [KITCHEN, HALLWAY, GARAGE], order_by: 2, count: EVENT_PAGE, end_time: NOW });
    // No MAC in an id.
    for (const e of list) expect(e.id).not.toMatch(/02AA/i);
  });

  it("asks from `since` as begin_time, filters types and stops at the limit", async () => {
    const { backend, fake, id } = await signedIn();
    const since = new Date(NOW - 30 * 60_000).toISOString();
    const recent = await events(backend, { cameras: [id(KITCHEN), id(HALLWAY)], since });
    expect(recent.map((e) => e.type)).toEqual(["pet", "pet"]);
    expect(fake.requests.at(-1)?.body.begin_time).toBe(NOW - 30 * 60_000);
    expect((await events(backend, { cameras: [id(HALLWAY)], types: ["person", "vehicle"] })).map((e) => e.type)).toEqual(["vehicle", "person"]);
    expect(await events(backend, { cameras: [id(KITCHEN), id(HALLWAY)], limit: 3 })).toHaveLength(3);
    expect(await events(backend, { cameras: [] })).toEqual([]);
    // A since after now: nothing, and no inverted range sent to Wyze.
    const sent = fake.count(PATHS.eventList);
    expect(await events(backend, { cameras: [id(KITCHEN)], since: new Date(NOW + 60_000).toISOString() })).toEqual([]);
    expect(fake.count(PATHS.eventList)).toBe(sent);
    // No limit (event.get and event.clip.save look events up so): event.list's maximum, so every listed event is found.
    expect(DEFAULT_LIMIT).toBe(MAX_EVENT_LIMIT);
  });

  it("sends cameras in batches and follows next_page until the window ends", async () => {
    // 12 invented HL_CAM4 cameras, 3 events each: two batches (10 and 2), the first two pages long.
    const hallway = DEVICES.find((d) => d.mac === HALLWAY) as FakeDevice;
    const macs = Array.from({ length: 12 }, (_, i) => `02BB000000${i.toString(16).padStart(2, "0").toUpperCase()}`);
    const devices = macs.map((mac) => ({ ...structuredClone(hallway), mac }));
    const { backend, fake, id } = await signedIn({ devices, accounts: [{ ...PLAIN, devices: macs }] });
    const list = await events(backend, { cameras: macs.map(id), limit: 1000 });
    expect(list).toHaveLength(36);
    expect(new Set(list.map((e) => e.id)).size).toBe(36);
    const sent = fake.requests.filter((r) => r.path === PATHS.eventList).map((r) => r.body);
    expect(sent.map((b) => (b.device_mac_list as string[]).length)).toEqual([EVENT_BATCH, EVENT_BATCH, 2]);
    // The second page asks for everything older than the first page's oldest event.
    const first = sent[0] as { end_time: number };
    const second = sent[1] as { end_time: number };
    expect(first.end_time).toBe(NOW);
    expect(second.end_time).toBeLessThan(NOW);
    expect(list.filter((e) => Date.parse(e.at) > second.end_time).length).toBeGreaterThanOrEqual(EVENT_PAGE - 3);
  });

  it("goes through the shared limiter and the client's errors", async () => {
    const { backend, fake, id } = await signedIn();
    fake.rateLimit({ kind: "code", resetSec: 30, path: PATHS.eventList, times: 5 });
    expect(await failure(events(backend, { cameras: [id(KITCHEN)] }))).toMatchObject({ code: "rate_limited" });
  });
});

describe("Wyze eventMedia()", () => {
  it("loads older rows without rereading the head and batches simultaneous thumbnails", async () => {
    const { backend, fake, id } = await signedIn();
    const cameras = [id(KITCHEN), id(HALLWAY)];
    const first = await events(backend, { cameras, limit: 2 });
    const older = await events(backend, { cameras, before: first[1]!.at, limit: 2 });
    expect(older.length).toBeGreaterThan(0);
    expect(older.every(e => e.at < first[1]!.at)).toBe(true);
    const before = fake.count(PATHS.eventList);
    const thumbs = await Promise.all([...first, ...older].map(e => media(backend, e.id, "thumbnail")));
    expect(thumbs.every(t => t.mimeType === "image/jpeg")).toBe(true);
    expect(fake.count(PATHS.eventList)).toBe(before + 1);
  });

  it("fetches a thumbnail and a clip, reading the event again each time", async () => {
    const { backend, fake, id } = await signedIn();
    const [pet] = await events(backend, { cameras: [id(HALLWAY)], types: ["pet"] });
    if (!pet) throw new Error("no pet event");
    const before = fake.count(PATHS.eventList);
    const thumb = await media(backend, pet.id, "thumbnail");
    expect(thumb.mimeType).toBe("image/jpeg");
    expect([...thumb.data]).toEqual([...FAKE_MEDIA.jpg]);
    const clip = await media(backend, pet.id, "clip");
    expect(clip.mimeType).toBe("video/mp4");
    expect([...clip.data]).toEqual([...FAKE_MEDIA.mp4]);
    expect(fake.count(PATHS.eventList)).toBe(before + 2);
    // The clip is file_list type 2 (the first clip), never type 3 when 2 is there.
    expect(fake.mediaServed.at(-1)).toMatch(/-2\.mp4$/);
  });

  it("answers bad_params for an event Wyze no longer has, a malformed id, or a clip the event lacks", async () => {
    const { backend, id } = await signedIn();
    const [vehicle] = await events(backend, { cameras: [id(KITCHEN)], types: ["vehicle"] });
    if (!vehicle) throw new Error("no vehicle event");
    expect(await failure(media(backend, vehicle.id, "clip"))).toMatchObject({ code: "bad_params", message: "That event has no clip." });
    expect((await media(backend, vehicle.id, "thumbnail")).mimeType).toBe("image/jpeg");
    const gone = vehicle.id.replace(/~[^~]+$/, "~fe00009999");
    expect(await failure(media(backend, gone, "thumbnail"))).toMatchObject({ code: "bad_params", message: "Wyze no longer has that event." });
    const moved = vehicle.id.replace(/~(\d+)~/, (_, ts: string) => `~${Number(ts) - 3_600_000}~`);
    expect(await failure(media(backend, moved, "thumbnail"))).toMatchObject({ code: "bad_params" });
    for (const bad of ["", "nope", "demo-ev-1", `${id(KITCHEN)}~x~y`, `wyze:0000000000~1~a`]) {
      expect(await failure(media(backend, bad, "thumbnail")), bad).toMatchObject({ code: "bad_params" });
    }
  });

  it("answers brand_error for a refused or expired link, and never puts the URL in the message", async () => {
    const { backend, fake, id } = await signedIn();
    const [pet] = await events(backend, { cameras: [id(HALLWAY)], types: ["pet"] });
    if (!pet) throw new Error("no pet event");
    for (const status of [403, 404, 410, 500]) {
      fake.expireMedia({ status });
      const err = await failure(media(backend, pet.id, "clip"));
      expect(err).toMatchObject({ code: "brand_error", message: "Wyze refused the event's clip link. It may have expired; try again." });
      expect(leaksUrl(JSON.stringify({ message: err.message, detail: err.detail }), fake)).toBe(false);
    }
    // After the refusals, a fresh lookup works again.
    expect((await media(backend, pet.id, "clip")).mimeType).toBe("video/mp4");
  });

  it("fetches only https links, or plain http from the configured loopback fake", async () => {
    // Rewrites the list's media URLs to `base`, and answers https ones itself.
    let base = "";
    let origin = "";
    const fetched: string[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "cdn.fake-wyze.invalid") {
        fetched.push(url.protocol);
        return new Response(new Uint8Array(FAKE_MEDIA.jpg));
      }
      const res = await globalThis.fetch(input, init);
      if (url.pathname !== PATHS.eventList || !base) return res;
      const text = (await res.text()).split(origin).join(base);
      return new Response(text, { status: res.status, headers: res.headers });
    }) as typeof fetch;
    const { backend, fake, id } = await signedIn({ fetch: fetchFn });
    origin = fake.origin;
    const [pet] = await events(backend, { cameras: [id(HALLWAY)], types: ["pet"] });
    if (!pet) throw new Error("no pet event");
    for (const bad of ["http://cdn.fake-wyze.invalid", "http://127.0.0.2:1", "file://"]) {
      base = bad;
      expect(await failure(media(backend, pet.id, "thumbnail")), bad).toMatchObject({ code: "brand_error" });
    }
    expect(fetched).toEqual([]);
    base = "https://cdn.fake-wyze.invalid";
    expect((await media(backend, pet.id, "thumbnail")).mimeType).toBe("image/jpeg");
    expect(fetched).toEqual(["https:"]);
    // The fake's own origin (no rewrite) is the configured loopback app-core host.
    base = "";
    expect((await media(backend, pet.id, "thumbnail")).mimeType).toBe("image/jpeg");
  });

  it("caps the size, with or without a length, and checks the bytes are a picture or an MP4", async () => {
    let answer: (url: URL) => Response = () => new Response(null, { status: 500 });
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      return url.pathname.startsWith(PATHS.media) ? answer(url) : globalThis.fetch(input, init);
    }) as typeof fetch;
    const { backend, fake, id } = await signedIn({ fetch: fetchFn });
    const [pet] = await events(backend, { cameras: [id(HALLWAY)], types: ["pet"] });
    if (!pet) throw new Error("no pet event");
    const tooLarge = { code: "brand_error", message: "Wyze sent an event thumbnail that is too large." };
    answer = () => new Response(new Uint8Array(4), { headers: { "Content-Length": String(MAX_MEDIA_BYTES.thumbnail + 1) } });
    expect(await failure(media(backend, pet.id, "thumbnail"))).toMatchObject(tooLarge);
    // No length: the stream is cut at the cap.
    answer = () => new Response(new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array(MAX_MEDIA_BYTES.thumbnail + 1)), c.close()) }));
    expect(await failure(media(backend, pet.id, "thumbnail"))).toMatchObject(tooLarge);
    answer = () => new Response(new Uint8Array([1, 2, 3, 4]));
    expect(await failure(media(backend, pet.id, "thumbnail"))).toMatchObject({ code: "brand_error", message: "Wyze sent an event thumbnail that is not a picture." });
    expect(await failure(media(backend, pet.id, "clip"))).toMatchObject({ code: "brand_error", message: "Wyze sent an event clip that is not an MP4 video." });
    answer = () => {
      throw new TypeError("fetch failed");
    };
    expect(await failure(media(backend, pet.id, "clip"))).toMatchObject({ code: "network_error" });
    expect(fake.mediaServed).toEqual([]);
  });

  it("keeps every media URL out of results, log entries, errors and the stored section", async () => {
    const { backend, fake, log, id } = await signedIn();
    const list = await events(backend, { cameras: [id(KITCHEN), id(HALLWAY)] });
    const out: unknown[] = [list];
    for (const e of list) {
      for (const kind of ["thumbnail", "clip"] as const) {
        try {
          const m = await media(backend, e.id, kind);
          out.push({ mimeType: m.mimeType, bytes: m.data.byteLength });
        } catch (err) {
          out.push({ message: (err as BackendError).message, detail: (err as BackendError).detail });
        }
      }
    }
    fake.expireMedia({ status: 403 });
    out.push(await failure(media(backend, list[0]?.id ?? "", "thumbnail")).then((e) => ({ message: e.message, detail: e.detail })));
    expect(fake.mediaServed.length).toBeGreaterThan(0);
    expect(leaksUrl(JSON.stringify(out), fake)).toBe(false);
    expect(leaksUrl(JSON.stringify(log), fake)).toBe(false);
    expect(log.some((e) => e.path === PATHS.eventList && e.host === "appCore")).toBe(true);
  });
});

describe("Wyze events through engine.execute", () => {
  it("lists, gets, serves and saves a clip on the fake, with no URL in any result or stored section", async () => {
    const { backend, fake, id, secrets } = await signedIn();
    const dir = await mkdtemp(path.join(tmpdir(), "cam-ui-M5.9-"));
    try {
      const engine = createEngine({ backends: [backend], settings: memorySettings({ snapshotDir: dir }), surface: "ui", clock });
      const run = async <R>(cmd: string, params?: unknown): Promise<R> => {
        const res = await engine.execute<R>(cmd, params);
        if (!res.ok) throw new Error(`${cmd}: ${res.error.code}: ${res.error.message}`);
        return res.result;
      };
      const list = await run<M.EventView[]>("event.list", { cameras: [id(HALLWAY)] });
      expect(list.map((e) => [e.type, e.hasClip, e.name])).toEqual([
        ["pet", true, "Hallway"],
        ["vehicle", false, "Hallway"],
        ["person", true, "Hallway"],
      ]);
      // Every listed camera with events: only the captured models (Kitchen and Hallway; Garage is offline with none).
      const all = await run<M.EventView[]>("event.list");
      expect(new Set(all.map((e) => e.camera))).toEqual(new Set([id(KITCHEN), id(HALLWAY)]));
      const pet = list[0] as M.EventView;
      const detail = await run<M.EventDetail>("event.get", { event: pet.id });
      expect(detail.clip).not.toBeNull();
      const served = await run<{ mimeType: string; size: number }>("event.media", { event: pet.id, kind: "clip" });
      expect(served).toMatchObject({ mimeType: "video/mp4", size: FAKE_MEDIA.mp4.byteLength });
      const saved = await run<M.SavedClip>("event.clip.save", { event: pet.id });
      expect(saved.path.startsWith(dir)).toBe(true);
      expect([...(await readFile(saved.path))]).toEqual([...FAKE_MEDIA.mp4]);
      const vehicle = list[1] as M.EventView;
      expect((await engine.execute("event.clip.save", { event: vehicle.id })).ok).toBe(false);
      const gone = await engine.execute("event.media", { event: `${id(HALLWAY)}~1~fe00000000`, kind: "thumbnail" });
      expect(!gone.ok && gone.error.code).toBe("bad_params");
      fake.expireMedia({ status: 403 });
      const refused = await engine.execute("event.media", { event: vehicle.id, kind: "thumbnail" });
      expect(!refused.ok && refused.error.code).toBe("brand_error");
      const text = JSON.stringify([list, all, detail, { ...served, data: undefined }, saved, gone, refused, secrets()]);
      expect(leaksUrl(text, fake)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Wyze event lookups by id", () => {
  /** get_event_list requests from `from` on: the MACs and time range each asked for. */
  const listRequests = (fake: FakeWyze, from: number) =>
    fake.requests
      .filter((r) => r.path === PATHS.eventList)
      .slice(from)
      .map((r) => r.body as { device_mac_list: string[]; device_id_list: string[]; begin_time: number; end_time: number });

  it("event.get and event.clip.save read only the camera the id names, in a narrow window", async () => {
    const { backend, fake, id } = await signedIn();
    const dir = await mkdtemp(path.join(tmpdir(), "cam-ui-M5.9-fix-"));
    try {
      for (const surface of ["ui", "cli"] as const) {
        const engine = createEngine({ backends: [backend], settings: memorySettings({ snapshotDir: dir, allowImages: true }), surface, clock });
        const listed = await engine.execute<M.EventView[]>("event.list", {});
        if (!listed.ok) throw new Error(listed.error.message);
        const pet = listed.result.find((e) => e.camera === id(HALLWAY) && e.type === "pet");
        if (!pet) throw new Error("no pet event");
        const ts = Date.parse(pet.at);

        const beforeGet = fake.count(PATHS.eventList);
        const got = await engine.execute<M.EventDetail>("event.get", { event: pet.id });
        expect(got.ok && got.result.id).toBe(pet.id);
        // The window gets refs: one lookup. The CLI with Allow camera images also reads the thumbnail: one more.
        const getReqs = listRequests(fake, beforeGet);
        expect(getReqs.length).toBe(surface === "ui" ? 1 : 2);

        const beforeSave = fake.count(PATHS.eventList);
        const saved = await engine.execute<M.SavedClip>("event.clip.save", { event: pet.id });
        expect(saved.ok).toBe(true);
        const saveReqs = listRequests(fake, beforeSave);
        // The lookup, then the clip's own read for its fresh URL.
        expect(saveReqs.length).toBe(2);

        for (const body of [...getReqs, ...saveReqs]) {
          expect(body.device_mac_list).toEqual([HALLWAY]);
          expect(body.device_id_list).toEqual([HALLWAY]);
          expect([body.begin_time, body.end_time]).toEqual([ts - LOOKUP_WINDOW_MS, ts + LOOKUP_WINDOW_MS]);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("answers no event for a malformed id, an unknown camera or a gone event, with at most one request", async () => {
    const { backend, fake, id } = await signedIn();
    const before = fake.count(PATHS.eventList);
    expect(await backend.event?.("not-an-id")).toBeNull();
    expect(await backend.event?.(`${id(HALLWAY)}~1~fe00000000`)).toBeNull();
    expect(fake.count(PATHS.eventList) - before).toBe(1);
    const engine = createEngine({ backends: [backend], settings: memorySettings({}), surface: "ui", clock });
    const res = await engine.execute("event.get", { event: `${id(HALLWAY)}~1~fe00000000` });
    expect(!res.ok && res.error.code).toBe("bad_params");
  });

  it("keeps any clip Wyze serves in core's media cache, so range requests never fetch it again", () => {
    expect(MEDIA_ITEM_BYTES).toBeGreaterThanOrEqual(MAX_MEDIA_BYTES.clip);
  });
});
