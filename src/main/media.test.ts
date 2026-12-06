/**
 * The window's `cam-media://` scheme (src/main/media.ts) end to end through
 * a real engine on the demo backend: thumbnails and clips with byte ranges,
 * 404s, the origin check, and that no brand media URL ever reaches a
 * response, main's log, an error or IPC. Every byte is invented.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend } from "../core/backend";
import { createDemoBackend } from "../core/demo";
import { createWyzeBackend } from "../core/brands/wyze/backend";
import { cameraId } from "../core/brands/wyze/cameras";
import { hashPassword, WyzeClient } from "../core/brands/wyze/client";
import type { CameraEvent } from "../core/model";
import { PLAIN } from "../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../test/fake-wyze/server";
import { createEngine, type Engine } from "../core/engine";
import { eventMediaRef } from "../core/commands/event";
import { BackendError } from "../core/errors";
import { MEDIA_CACHE_BYTES, mediaCacheFor } from "../core/media";
import { IPC } from "../shared/types";
import { type IpcMainLike, registerIpc } from "./ipc";
import { MEDIA_SCHEME_PRIVILEGES, MEDIA_URL_FILTER, mediaRequestAllowed, mediaResponse, parseRange } from "./media";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;
const APP_URL = "file:///app/renderer/index.html";
/** The committed demo clips (test/fixtures/demo). */
const CLIPS = path.join(import.meta.dirname, "..", "..", "test", "fixtures", "demo");
const isAppUrl = (url: string) => url.startsWith("file:///app/renderer/");

/** What a brand's signed media URL looks like. It must never leave the backend. */
const SIGNED = "https://media.example.invalid/clip.mp4?Signature=SECRETSIG";
const SIGNED_TEXT = ["media.example.invalid", "SECRETSIG", "https://"];

/** Invented MP4 bytes: an `ftyp` box and a counting pattern. */
function fakeMp4(size: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = i % 251;
  data.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
  return data;
}

/**
 * The demo backend with invented clips, fetched "from" a signed URL the way a
 * brand would. One refused link says so without the URL, as a backend must;
 * one careless error names it, and must still never leave main.
 */
function demoWithClips(clipSize = 10_000): Backend {
  const demo = createDemoBackend({ clock });
  const thumbnail = demo.eventMedia?.bind(demo);
  if (!thumbnail) throw new Error("demo has no eventMedia");
  return Object.assign(demo, {
    eventMedia: async (id: string, kind: "thumbnail" | "clip") => {
      if (kind === "thumbnail") return thumbnail(id, kind);
      if (id === "refused") throw new BackendError("brand_error", "Wyze refused the clip link.");
      // A careless fetch error that names the signed URL: the engine must never pass its text on.
      if (id === "careless") throw new Error(`GET ${SIGNED} failed`);
      const ev = (await demo.events?.({}))?.find((e) => e.id === id);
      if (!ev) throw new BackendError("bad_params", "No demo event with that id.");
      return { data: fakeMp4(clipSize), mimeType: "video/mp4" };
    },
  });
}

async function clipEvent(backend: Backend): Promise<string> {
  const ev = ((await backend.events?.({})) ?? []).find((e) => e.hasClip);
  if (!ev) throw new Error("no demo event with a clip");
  return ev.id;
}

const get = (url: string, headers: Record<string, string> = {}, method = "GET") => ({ url, method, headers: new Headers(headers) });
const serve = (engine: Engine) => (id: string, params: unknown) => engine.execute(id, params);

let tmp: string;
let oldTmp: string | undefined;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cam-ui-m53-media-"));
  oldTmp = process.env.TMPDIR;
  // Anything that writes "to temp" during these tests lands here, where the tests look.
  process.env.TMPDIR = path.join(tmp, "temp");
  fs.mkdirSync(process.env.TMPDIR);
  fs.mkdirSync(path.join(tmp, "userData"));
});
afterEach(() => {
  if (oldTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = oldTmp;
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function engineFor(backend: Backend) {
  return createEngine({ backends: [backend], surface: "ui", clock, host: { demo: true, configDir: path.join(tmp, "userData") } });
}

describe("serving cam-media://", () => {
  it("serves a demo thumbnail with its type", async () => {
    const demo = createDemoBackend({ clock });
    const event = await clipEvent(demo);
    const res = await mediaResponse(get(eventMediaRef(event, "thumbnail")), serve(engineFor(demo)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBe(Number(res.headers.get("content-length")));
    expect([...body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("serves the demo's own clip in byte ranges", async () => {
    const demo = createDemoBackend({ clock, clipsDir: CLIPS });
    const event = await clipEvent(demo);
    const execute = serve(engineFor(demo));
    const url = eventMediaRef(event, "clip");
    const whole = await mediaResponse(get(url), execute);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    const full = new Uint8Array(await whole.arrayBuffer());
    expect(full.byteLength).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(full.subarray(4, 8))).toBe("ftyp");
    const part = await mediaResponse(get(url, { Range: "bytes=500-999" }), execute);
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 500-999/${full.byteLength}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(full.slice(500, 1000));
  });

  it("serves a clip whole and in byte ranges, so <video> can seek", async () => {
    const backend = demoWithClips(10_000);
    const event = await clipEvent(backend);
    const full = fakeMp4(10_000);
    const engine = engineFor(backend);
    const url = eventMediaRef(event, "clip");

    const whole = await mediaResponse(get(url), serve(engine));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(full);

    const cases: [string, number, number][] = [
      ["bytes=0-", 0, 9999],
      ["bytes=100-199", 100, 199],
      ["bytes=9000-20000", 9000, 9999],
      ["bytes=-500", 9500, 9999],
    ];
    for (const [range, start, end] of cases) {
      const res = await mediaResponse(get(url, { Range: range }), serve(engine));
      expect(res.status, range).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${start}-${end}/10000`);
      expect(res.headers.get("content-length")).toBe(String(end - start + 1));
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(full.slice(start, end + 1));
    }

    const past = await mediaResponse(get(url, { Range: "bytes=10000-" }), serve(engine));
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */10000");

    const head = await mediaResponse(get(url, {}, "HEAD"), serve(engine));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("10000");
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("fetches a clip from the brand once while <video> asks for ranges, even one over the old 16 MB item cap", async () => {
    const backend = demoWithClips(17 * 1024 * 1024);
    const spy = vi.spyOn(backend, "eventMedia");
    const event = await clipEvent(backend);
    const execute = serve(engineFor(backend));
    const url = eventMediaRef(event, "clip");
    await Promise.all([mediaResponse(get(url), execute), mediaResponse(get(url, { Range: "bytes=0-99" }), execute), mediaResponse(get(url, { Range: "bytes=-10" }), execute)]);
    // One after another, as <video> seeks: the cache, not the shared fetch, answers.
    for (const range of ["bytes=100-199", "bytes=5000000-"]) expect((await mediaResponse(get(url, { Range: range }), execute)).status).toBe(206);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keeps the window's media under the byte cap", async () => {
    // Clips a quarter of the cap: the LRU holds at most four.
    const backend = demoWithClips(MEDIA_CACHE_BYTES / 4);
    const execute = serve(engineFor(backend));
    const events = ((await backend.events?.({})) ?? []).filter((e) => e.hasClip).slice(0, 6);
    expect(events.length).toBe(6);
    for (const ev of events) expect((await mediaResponse(get(eventMediaRef(ev.id, "clip"), { Range: "bytes=0-0" }), execute)).status).toBe(206);
    const cache = mediaCacheFor(backend);
    expect(cache.bytes()).toBeLessThanOrEqual(MEDIA_CACHE_BYTES);
    expect(cache.keys()).toEqual(events.slice(2).map((e) => `clip|${e.id}`));
  });

  it("answers 404 for an unknown, malformed or expired ref", async () => {
    const backend = demoWithClips();
    const execute = serve(engineFor(backend));
    for (const url of [eventMediaRef("no-such-event", "clip"), eventMediaRef("no-such-event", "thumbnail"), "cam-media://event/x/still", "cam-media://camera/x/clip", "cam-media://event/x/clip?sig=1"]) {
      const res = await mediaResponse(get(url), execute);
      expect(res.status, url).toBe(404);
      expect(await res.text()).toBe("");
    }
    // An event the brand no longer has (expired) is the 404 above; a brand that refuses the fetch is a bare 502.
    const refused = await mediaResponse(get(eventMediaRef("refused", "clip")), execute);
    expect(refused.status).toBe(502);
    expect(await refused.text()).toBe("");
  });

  it("answers only GET and HEAD", async () => {
    const res = await mediaResponse(get(eventMediaRef("x", "clip"), {}, "POST"), serve(engineFor(createDemoBackend({ clock }))));
    expect(res.status).toBe(405);
  });

  it("answers 502, never throws, when execute itself fails", async () => {
    const res = await mediaResponse(get(eventMediaRef("x", "clip")), async () => {
      throw new Error(SIGNED);
    });
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("");
  });
});

/** A signed-in Wyze backend on the fake, its engine and one Hallway event with a clip. */
async function wyzeOnFake(): Promise<{ fake: FakeWyze; engine: Engine; event: CameraEvent }> {
  const fake = await startFakeWyze({ clock });
  const c = new WyzeClient({ hosts: fake.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
    apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
  });
  const idKey = "e".repeat(64);
  let data: Record<string, unknown> | null = { idKey, tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } };
  const backend = createWyzeBackend({
    secrets: { load: async () => data, save: async (d) => ((data = structuredClone(d)), "keychain"), clear: async () => void (data = null), storage: async () => "keychain" },
    hosts: fake.hosts,
    clock,
    retryBackoffMs: [0, 0],
  });
  const engine = engineFor(backend);
  const listed = await engine.execute<CameraEvent[]>("event.list", { cameras: [cameraId("02AA00000003", idKey)] });
  const event = listed.ok ? listed.result.find((e) => e.hasClip) : undefined;
  if (!event) throw new Error("no Wyze event with a clip on the fake");
  return { fake, engine, event };
}

describe("cam-media:// within the Wyze request budget", () => {
  let fake: FakeWyze | null = null;
  afterEach(async () => {
    await fake?.close();
    fake = null;
  });
  const counts = (f: FakeWyze) => ({ lists: f.count(PATHS.eventList), media: f.mediaServed.length });

  it("plays a clip, its range requests and a seek with one event lookup and one media fetch", async () => {
    const w = await wyzeOnFake();
    fake = w.fake;
    const before = counts(w.fake);
    const url = eventMediaRef(w.event.id, "clip");
    // As <video> asks: the head, the moov at the end, a seek, the rest.
    for (const range of [null, "bytes=0-", "bytes=-8", "bytes=4-15", "bytes=16-"]) {
      const res = await mediaResponse(get(url, range ? { Range: range } : {}), serve(w.engine));
      expect(res.status).toBe(range ? 206 : 200);
    }
    const after = counts(w.fake);
    expect(after.lists - before.lists).toBe(1);
    expect(after.media - before.media).toBe(1);
  });

  it("serves a thumbnail and its clip with at most two media fetches", async () => {
    const w = await wyzeOnFake();
    fake = w.fake;
    const before = counts(w.fake);
    for (let i = 0; i < 3; i++) {
      expect((await mediaResponse(get(eventMediaRef(w.event.id, "thumbnail")), serve(w.engine))).status).toBe(200);
      expect((await mediaResponse(get(eventMediaRef(w.event.id, "clip"), { Range: `bytes=${i}-` }), serve(w.engine))).status).toBe(206);
    }
    const after = counts(w.fake);
    expect(after.media - before.media).toBe(2);
    expect(after.lists - before.lists).toBeLessThanOrEqual(2);
  });

  it("shares one lookup and one fetch between requests that arrive together", async () => {
    const w = await wyzeOnFake();
    fake = w.fake;
    const before = counts(w.fake);
    const url = eventMediaRef(w.event.id, "clip");
    const all = await Promise.all(["bytes=0-", "bytes=-8", "bytes=4-15", null].map((range) => mediaResponse(get(url, range ? { Range: range } : {}), serve(w.engine))));
    expect(all.map((r) => r.status)).toEqual([206, 206, 206, 200]);
    const after = counts(w.fake);
    expect(after.lists - before.lists).toBe(1);
    expect(after.media - before.media).toBe(1);
    // A thumbnail and its clip asked together share the event lookup too.
    const thumbFirst = counts(w.fake);
    const other = (await w.engine.execute<CameraEvent[]>("event.list", {})) as { ok: true; result: CameraEvent[] };
    const next = other.result.find((e) => e.hasClip && e.id !== w.event.id);
    if (!next) throw new Error("no second event with a clip");
    const listed = counts(w.fake);
    await Promise.all([mediaResponse(get(eventMediaRef(next.id, "thumbnail")), serve(w.engine)), mediaResponse(get(eventMediaRef(next.id, "clip")), serve(w.engine))]);
    expect(counts(w.fake).lists - listed.lists).toBe(1);
    expect(counts(w.fake).media - thumbFirst.media).toBe(2);
  });
});

describe("parseRange", () => {
  it("ignores what it cannot read and refuses what it cannot serve", () => {
    expect(parseRange(null, 10)).toBeNull();
    expect(parseRange("bytes=-", 10)).toBeNull();
    expect(parseRange("items=0-1", 10)).toBeNull();
    expect(parseRange("bytes=0-1,4-5", 10)).toBeNull();
    expect(parseRange("bytes=5-2", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=0-", 0)).toBe("unsatisfiable");
    expect(parseRange("bytes=-50", 10)).toEqual({ start: 0, end: 9 });
  });
});

describe("who may load cam-media://", () => {
  const sub = { resourceType: "media", frameUrl: APP_URL, contentsUrl: APP_URL };
  it("lets the app's own pages load images and video", () => {
    expect(mediaRequestAllowed(sub, isAppUrl)).toBe(true);
    expect(mediaRequestAllowed({ ...sub, resourceType: "image" }, isAppUrl)).toBe(true);
    expect(mediaRequestAllowed({ ...sub, resourceType: "xhr" }, isAppUrl)).toBe(true);
  });
  it("refuses another origin, a gone frame and any navigation", () => {
    expect(mediaRequestAllowed({ ...sub, frameUrl: "https://evil.example/" }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, contentsUrl: "https://evil.example/" }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, frameUrl: "cam-media://event/x/clip" }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, frameUrl: null }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, contentsUrl: null }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, resourceType: "mainFrame" }, isAppUrl)).toBe(false);
    expect(mediaRequestAllowed({ ...sub, resourceType: "subFrame" }, isAppUrl)).toBe(false);
  });
  it("registers the scheme for <video> streaming, without bypassing the page's CSP or opening CORS", () => {
    expect(MEDIA_SCHEME_PRIVILEGES.scheme).toBe("cam-media");
    expect(MEDIA_SCHEME_PRIVILEGES.privileges).toMatchObject({ standard: true, secure: true, stream: true });
    expect(MEDIA_SCHEME_PRIVILEGES.privileges).not.toHaveProperty("bypassCSP");
    expect(MEDIA_SCHEME_PRIVILEGES.privileges).not.toHaveProperty("corsEnabled");
    expect(MEDIA_SCHEME_PRIVILEGES.privileges).not.toHaveProperty("supportFetchAPI");
    expect(MEDIA_URL_FILTER.urls).toEqual(["cam-media://*/*"]);
  });
});

describe("no media URL leaves main, and nothing is written", () => {
  it("keeps brand URLs out of responses, the log, errors and IPC, and off disk", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const backend = demoWithClips();
    const engine = engineFor(backend);
    const event = await clipEvent(backend);
    const seen: string[] = [];

    // The scheme: every outcome's status, headers and body.
    for (const [url, headers] of [
      [eventMediaRef(event, "clip"), {}],
      [eventMediaRef(event, "clip"), { Range: "bytes=10-20" }],
      [eventMediaRef(event, "thumbnail"), {}],
      [eventMediaRef("refused", "clip"), {}],
      [eventMediaRef("careless", "clip"), {}],
      [eventMediaRef("no-such-event", "clip"), {}],
      ["cam-media://event/x/still", {}],
    ] as const) {
      const res = await mediaResponse(get(url, headers), serve(engine));
      seen.push(String(res.status), JSON.stringify([...res.headers]));
      if (!res.headers.get("content-type")?.startsWith("video/")) seen.push(await res.text());
    }

    // IPC: the window bridge running the same reads, payloads cloned as Electron does.
    const handlers = new Map<string, (e: { senderFrame: { url: string } }, ...a: unknown[]) => unknown>();
    const main: IpcMainLike = {
      handle: (c, fn) => void handlers.set(c, fn as never),
      on: () => undefined,
      removeHandler: () => undefined,
      removeAllListeners: () => undefined,
    };
    registerIpc(main, { engine, isAppUrl, broadcast: () => undefined, setTitlebarColors: () => undefined, onWithheld: (w, f) => logged.push(`${w} ${f}`) });
    const execute = handlers.get(IPC.execute);
    if (!execute) throw new Error("no execute handler");
    for (const params of [{ event, kind: "clip" }, { event: "refused", kind: "clip" }, { event: "careless", kind: "clip" }, { event: "nope", kind: "thumbnail" }]) {
      const payload = structuredClone(await execute({ senderFrame: { url: APP_URL } }, "event.media", params));
      const { result, ...rest } = payload as { result?: { data?: unknown } };
      seen.push(JSON.stringify(rest), JSON.stringify(result ? { ...result, data: null } : null));
    }

    const all = [...seen, ...logged].join("\n");
    for (const text of SIGNED_TEXT) expect(all).not.toContain(text);
    // Nothing went to disk: not the user data dir, not temp.
    expect(fs.readdirSync(path.join(tmp, "userData"))).toEqual([]);
    expect(fs.readdirSync(path.join(tmp, "temp"))).toEqual([]);
  });
});
