import { describe, expect, it, vi } from "vitest";
import type { Backend } from "./backend";
import { eventMediaRef } from "./commands/event";
import { createDemoBackend } from "./demo";
import { createEngine } from "./engine";
import { BackendError } from "./errors";
import { createMediaCache, type EventMediaResult, MEDIA_CACHE_BYTES, mediaCacheFor, parseMediaUrl, sniffMime } from "./media";
import type { Surface } from "./spec";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;

/** Invented MP4 bytes: an `ftyp` box and filler. Never a camera's clip. */
function fakeMp4(size = 4096): Uint8Array {
  const data = new Uint8Array(size);
  data.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  for (let i = 12; i < size; i++) data[i] = i % 251;
  return data;
}

/** The demo backend, with invented clips for events that have one (until the demo renders its own). */
function demoWithClips(): Backend {
  const demo = createDemoBackend({ clock });
  const thumbnail = demo.eventMedia?.bind(demo);
  if (!thumbnail) throw new Error("demo has no eventMedia");
  return Object.assign(demo, {
    eventMedia: async (id: string, kind: "thumbnail" | "clip") => {
      if (kind === "thumbnail") return thumbnail(id, kind);
      const ev = (await demo.events?.({}))?.find((e) => e.id === id);
      if (!ev) throw new BackendError("bad_params", "No demo event with that id.");
      return { data: fakeMp4(), mimeType: "video/mp4" };
    },
  });
}

const engineFor = (backend: Backend, surface: Surface = "ui") => createEngine({ backends: [backend], surface, clock, host: { demo: true } });

async function firstEvent(backend: Backend): Promise<string> {
  const events = (await backend.events?.({})) ?? [];
  const ev = events.find((e) => e.hasClip);
  if (!ev) throw new Error("no demo event with a clip");
  return ev.id;
}

describe("cam-media refs", () => {
  it("reads back the refs event.get hands the window, encoding anything unusual", () => {
    for (const id of ["demo-ev-1", "a/b?c#d", "ünï cødé", "%41"]) {
      for (const kind of ["thumbnail", "clip"] as const) {
        const url = eventMediaRef(id, kind);
        expect(url.startsWith("cam-media://event/")).toBe(true);
        expect(parseMediaUrl(url)).toEqual({ event: id, kind });
      }
    }
  });

  it("refuses anything that is not exactly a ref", () => {
    for (const url of [
      "https://media.example.invalid/thumb.jpg",
      "cam-media://camera/x/thumbnail",
      "cam-media://event/x/still",
      "cam-media://event/x/clip/extra",
      "cam-media://event//clip",
      "cam-media://event/x/clip?sig=abc",
      "cam-media://user@event/x/clip",
      "cam-media://event:8080/x/clip",
      "cam-media://event/%E0%A4%A/clip",
      `cam-media://event/${"x".repeat(300)}/clip`,
      "not a url",
    ]) {
      expect(parseMediaUrl(url), url).toBeNull();
    }
  });
});

describe("sniffMime", () => {
  it("reads the type from the bytes", () => {
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "thumbnail")).toBe("image/jpeg");
    expect(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "thumbnail")).toBe("image/png");
    expect(sniffMime(new TextEncoder().encode("<svg xmlns='x'/>"), "thumbnail")).toBe("image/svg+xml");
    expect(sniffMime(fakeMp4(), "clip")).toBe("video/mp4");
    expect(sniffMime(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), "clip")).toBe("video/webm");
  });
  it("falls back to the kind's usual type", () => {
    expect(sniffMime(new Uint8Array([1, 2, 3]), "clip")).toBe("video/mp4");
    expect(sniffMime(new Uint8Array([]), "thumbnail")).toBe("image/jpeg");
  });
});

describe("the media LRU", () => {
  const item = (n: number) => ({ data: new Uint8Array(n), mimeType: "video/mp4" });

  it("keeps total bytes under the cap, dropping the least recently used", () => {
    const cache = createMediaCache({ maxBytes: 100, maxItemBytes: 100 });
    cache.set("a", item(40));
    cache.set("b", item(40));
    expect(cache.get("a")).toBeDefined(); // a is now newer than b
    cache.set("c", item(40));
    expect(cache.keys()).toEqual(["a", "c"]);
    expect(cache.bytes()).toBe(80);
    expect(cache.bytes()).toBeLessThanOrEqual(100);
  });

  it("serves but never keeps an item over the item cap", () => {
    const cache = createMediaCache({ maxBytes: 100, maxItemBytes: 50 });
    cache.set("small", item(10));
    cache.set("big", item(60));
    expect(cache.keys()).toEqual(["small"]);
    expect(cache.bytes()).toBe(10);
  });

  it("replaces a key without counting it twice, and clears", () => {
    const cache = createMediaCache({ maxBytes: 100 });
    cache.set("a", item(30));
    cache.set("a", item(20));
    expect(cache.bytes()).toBe(20);
    cache.clear();
    expect(cache.bytes()).toBe(0);
    expect(cache.keys()).toEqual([]);
  });

  it("runs one fetch per key at a time and remembers it", async () => {
    const cache = createMediaCache();
    const fetch = vi.fn(async () => item(5));
    const [a, b] = await Promise.all([cache.load("k", fetch), cache.load("k", fetch)]);
    expect(a).toBe(b);
    await cache.load("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never lets a read that started before clear() answer or refill the cache", async () => {
    const cache = createMediaCache();
    let finishOld: (v: { data: Uint8Array; mimeType: string }) => void = () => undefined;
    const old = cache.load("k", () => new Promise((r) => (finishOld = r)));
    cache.clear();
    const fetch = vi.fn(() => new Promise<{ data: Uint8Array; mimeType: string }>(() => undefined));
    void cache.load("k", fetch);
    finishOld(item(5));
    await expect(old).rejects.toThrow();
    expect(cache.keys()).toEqual([]);
    // The newer read still owns the key: a third caller shares it.
    void cache.load("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("forgets an item after its time, so a gone event answers again from the brand", () => {
    let t = 0;
    const cache = createMediaCache({ ttlMs: 1000, now: () => t });
    cache.set("k", item(5));
    t = 999;
    expect(cache.get("k")).toBeDefined();
    t = 1000;
    expect(cache.get("k")).toBeUndefined();
    expect(cache.bytes()).toBe(0);
  });

  it("forgets a failed fetch so the next asks again", async () => {
    const cache = createMediaCache();
    await expect(cache.load("k", async () => Promise.reject(new Error("gone")))).rejects.toThrow("gone");
    await expect(cache.load("k", async () => item(1))).resolves.toBeDefined();
  });

  it("defaults to a cap that holds a few clips, not an archive", () => {
    expect(MEDIA_CACHE_BYTES).toBeLessThanOrEqual(128 * 1024 * 1024);
  });
});

describe("event.media through engine.execute", () => {
  it("answers a demo thumbnail with its type", async () => {
    const demo = createDemoBackend({ clock });
    const event = await firstEvent(demo);
    const res = await engineFor(demo).execute<EventMediaResult>("event.media", { event, kind: "thumbnail" });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.result.mimeType).toBe("image/png");
    expect(res.result.size).toBe(res.result.data.byteLength);
    expect(res.result.size).toBeGreaterThan(0);
  });

  it("answers a clip and reads it from the brand once", async () => {
    const backend = demoWithClips();
    const spy = vi.spyOn(backend, "eventMedia");
    const event = await firstEvent(backend);
    const engine = engineFor(backend);
    for (let i = 0; i < 3; i++) {
      const res = await engine.execute<EventMediaResult>("event.media", { event, kind: "clip" });
      if (!res.ok) throw new Error(res.error.message);
      expect(res.result.mimeType).toBe("video/mp4");
    }
    expect(spy).toHaveBeenCalledTimes(1);
    expect(mediaCacheFor(backend).keys()).toEqual([`clip|${event}`]);
  });

  it("answers bad_params for an unknown event", async () => {
    const res = await engineFor(createDemoBackend({ clock })).execute("event.media", { event: "no-such-event", kind: "thumbnail" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("bad_params");
  });

  it("answers bad_params for bad params", async () => {
    const engine = engineFor(createDemoBackend({ clock }));
    for (const params of [{}, { event: "", kind: "clip" }, { event: "x", kind: "still" }, { event: "x", kind: "clip", url: "https://x" }]) {
      const res = await engine.execute("event.media", params);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("bad_params");
    }
  });

  it("answers not_supported (or bad_params) when no backend has that kind of media", async () => {
    const demo = createDemoBackend({ clock });
    const event = await firstEvent(demo);
    const noClips = Object.assign(demo, { capabilities: demo.capabilities.filter((c) => c !== "event_clips") });
    const res = await engineFor(noClips).execute("event.media", { event, kind: "clip" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(["bad_params", "not_supported"]).toContain(res.error.code);
  });

  it("is window only: the CLI and MCP do not have it", async () => {
    for (const surface of ["cli", "mcp"] as const) {
      const engine = engineFor(createDemoBackend({ clock }), surface);
      expect(engine.commands().some((c) => c.id === "event.media")).toBe(false);
      const res = await engine.execute("event.media", { event: "x", kind: "thumbnail" });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("unknown_command");
    }
  });

  it("reads media again after a demo reset, which reuses event ids", async () => {
    const backend = demoWithClips();
    const event = await firstEvent(backend);
    const engine = engineFor(backend);
    expect((await engine.execute("event.media", { event, kind: "thumbnail" })).ok).toBe(true);
    expect(mediaCacheFor(backend).bytes()).toBeGreaterThan(0);
    expect((await engine.execute("demo.scenario.set", { scenario: "default" })).ok).toBe(true);
    expect(mediaCacheFor(backend).bytes()).toBe(0);
  });

  it("drops a backend's media when it is signed out", async () => {
    const backend = demoWithClips();
    const event = await firstEvent(backend);
    const engine = engineFor(backend);
    expect((await engine.execute("event.media", { event, kind: "clip" })).ok).toBe(true);
    vi.spyOn(backend, "status").mockResolvedValue({ ...(await backend.status()), signedIn: false });
    const res = await engine.execute("event.media", { event, kind: "clip" });
    expect(res.ok).toBe(false);
    expect(mediaCacheFor(backend).bytes()).toBe(0);
  });
});
