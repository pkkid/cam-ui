import { describe, expect, it, vi } from "vitest";

import { DEVICES, iotcInfo, PLAIN } from "../../test/fake-wyze/fixtures";
import { PATHS, startFakeWyze } from "../../test/fake-wyze/server";
import type { Backend, BrandSecrets } from "./backend";
import { createWyzeBackend } from "./brands/wyze/backend";
import { cameraId } from "./brands/wyze/cameras";
import { hashPassword, WyzeClient } from "./brands/wyze/client";
import { memorySettings } from "./engine";
import type { CameraId, StreamSource, StreamStatus } from "./model";
import { createLiveStreams, DHCP_HINT, type ListStreamServer, REIMPORT_MS } from "./session";
import type { StreamCamera } from "./streams";

const src = (camera: string, ip: string, key = "k1"): StreamSource => ({ camera, url: `wyze://${ip}?uid=U${camera}&enr=${key}&mac=M&model=X`, path: "tutk" });

/** A brand whose sources the test changes; `cameras()` applies `next` (what the brand would answer after a refresh). */
function fakeBackend(sources: StreamSource[], brand = "wyze") {
  const state = { signedIn: true, sources, next: null as StreamSource[] | null, camerasCalls: 0, sourcesCalls: 0, fresh: [] as CameraId[][] };
  const backend = {
    brand,
    label: brand,
    status: async () => ({ brand, signedIn: state.signedIn, pending: false }),
    cameras: async () => {
      state.camerasCalls++;
      if (state.next) state.sources = state.next;
      return [];
    },
    sources: async (opts?: { fresh?: readonly CameraId[] }) => {
      state.sourcesCalls++;
      state.fresh.push([...(opts?.fresh ?? [])]);
      return state.sources;
    },
  } as unknown as Backend;
  return { backend, state };
}

/** Brand secrets in memory, for the Wyze backend against the fake. */
function memory(): BrandSecrets & { data: Record<string, unknown> | null } {
  const s: BrandSecrets & { data: Record<string, unknown> | null } = {
    data: null,
    load: async () => s.data,
    save: async (d) => {
      s.data = structuredClone(d);
      return "keychain";
    },
    clear: async () => {
      s.data = null;
    },
    storage: async () => "keychain",
  };
  return s;
}

/** A stream server that lists what it was sent, with failures the test injects. */
function fakeServer() {
  const lists: StreamCamera[][] = [];
  const errors = new Map<CameraId, { code: string; at: string }>();
  const calls: string[] = [];
  /** Stream calls that reached the server (a stopped one starts again on any of them). */
  let reached = 0;
  const server: ListStreamServer = {
    setCameras: async (cameras) => {
      lists.push(cameras);
    },
    stop: async () => void calls.push("stop"),
    status: async () => (
      reached++,
      (lists.at(-1) ?? []).map((c): StreamStatus => {
        const e = errors.get(c.id);
        return {
          camera: c.id,
          state: e ? "offline" : "live",
          path: c.path,
          route: null,
          codec: null,
          width: null,
          height: null,
          fps: null,
          kbps: null,
          viewers: 0,
          since: null,
          lastError: e ? { code: e.code, message: "The stream failed.", at: e.at } : null,
        };
      })
    ),
    connect: async (camera) => (calls.push(`connect ${camera}`), "v=0"),
    restart: async (camera) => void calls.push(`restart ${camera}`),
    revive: async () => void calls.push("revive"),
    setQuality: async (camera, q) => void calls.push(`quality ${camera} ${q}`),
    ptz: async (camera, action) => void calls.push(`ptz ${camera} ${action.kind}`),
  };
  return { server, lists, errors, calls, reached: () => reached };
}

describe("createLiveStreams", () => {
  it("sends nothing until a stream call, then every signed-in backend's sources with saved path and quality", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10"), src("wyze:B", "192.0.2.11")]);
    const off = fakeBackend([src("other:C", "192.0.2.12")], "other");
    off.state.signedIn = false;
    const { server, lists } = fakeServer();
    const settings = memorySettings({ cameras: { "wyze:B": { quality: "sd", path: "webrtc" } } });
    const live = createLiveStreams({ backends: [a.backend, off.backend], server, settings: () => settings.get(), listWaitMs: 50 });
    expect(lists).toHaveLength(0);
    expect(a.state.sourcesCalls).toBe(0);

    const all = await live.status();
    expect(all.map((s) => s.camera)).toEqual(["wyze:A", "wyze:B"]);
    expect(lists).toHaveLength(1);
    expect(lists[0]).toEqual([
      { id: "wyze:A", source: src("wyze:A", "192.0.2.10").url, path: "tutk", quality: "hd" },
      { id: "wyze:B", source: src("wyze:B", "192.0.2.11").url, path: "webrtc", quality: "sd" },
    ]);
    expect(off.state.sourcesCalls).toBe(0);

    // Unchanged: no resend, sources are not read again until something changes.
    await live.status();
    expect(lists).toHaveLength(1);
    expect(a.state.sourcesCalls).toBe(1);
  });

  it("answers which cameras have a source without reading the brand again, and null when a brand failed", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();
    expect(await live.served?.()).toEqual(["wyze:A"]);
    expect(a.state.sourcesCalls).toBe(1);
    // A brand whose sources cannot be read: its cameras' details are not known.
    let failing = 0;
    a.backend.sources = async () => (failing++, Promise.reject(new Error("network")));
    await live.resync();
    expect(await live.served?.()).toBeNull();
    // served never reads the failing brand itself: only the list's own (re)builds do.
    const before = failing;
    await live.served?.();
    expect(failing).toBe(before);
  });

  it("resends after import, sign-in and sign-out, and ignores other commands", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, lists } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();

    a.state.sources = [src("wyze:A", "192.0.2.10"), src("wyze:B", "192.0.2.11")];
    live.afterExecute("camera.list");
    await live.status();
    expect(lists).toHaveLength(1);

    live.afterExecute("camera.import");
    await live.resync();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A", "wyze:B"]);

    a.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(lists.at(-1)).toEqual([]);
    expect(await live.status()).toEqual([]);

    a.state.signedIn = true;
    live.afterExecute("auth.login.verify");
    await live.resync();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A", "wyze:B"]);
  });

  it("stops the server when the last account signs out, never touches it while signed out, and sends the list again on sign-in", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, lists, calls, reached } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();
    expect(calls).toEqual([]);

    a.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(calls).toEqual(["stop"]);
    expect(lists.at(-1)).toEqual([]);
    // The wall polling while signed out starts nothing.
    const before = reached();
    expect(await live.status()).toEqual([]);
    expect(await live.status("wyze:A")).toEqual([]);
    await expect(live.connect("wyze:A", "v=0")).rejects.toMatchObject({ code: "not_supported" });
    expect(reached()).toBe(before);
    expect(calls).toEqual(["stop"]);

    a.state.signedIn = true;
    live.afterExecute("auth.login.verify");
    await live.resync();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A"]);
    expect(reached()).toBeGreaterThan(before);
    expect((await live.status()).map((s) => s.camera)).toEqual(["wyze:A"]);
    expect(calls).toEqual(["stop"]);
  });

  it("stops the server on sign-out even when the first list failed to show in status", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, lists, calls } = fakeServer();
    const status = server.status;
    server.status = async () => {
      throw new Error("The stream server did not answer.");
    };
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await expect(live.status()).rejects.toThrow();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A"]);
    server.status = status;

    a.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(calls).toEqual(["stop"]);
  });

  it("stops the server even when the empty list cannot be sent", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, calls } = fakeServer();
    const setCameras = server.setCameras;
    server.setCameras = async (cameras) => (cameras.length ? setCameras(cameras) : Promise.reject(new Error("settings unreadable")));
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();
    a.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(calls).toEqual(["stop"]);
  });

  it("a sign-out during the first list's build still stops the server it starts", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, lists, calls } = fakeServer();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const sources = a.backend.sources.bind(a.backend);
    let building = false;
    a.backend.sources = async (o) => ((building = true), await gate, sources(o));
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    const first = live.status();
    await vi.waitFor(() => expect(building).toBe(true));
    a.state.signedIn = false;
    const out = live.resync();
    release();
    await first;
    await out;
    expect(lists[0]?.map((c) => c.id)).toEqual(["wyze:A"]);
    expect(calls).toEqual(["stop"]);
  });

  it("a sign-out while another account stays signed in resends the shorter list and keeps the server", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const b = fakeBackend([src("other:B", "192.0.2.20")], "other");
    const { server, lists, calls } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend, b.backend], server, listWaitMs: 50 });
    await live.status();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A", "other:B"]);

    a.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["other:B"]);
    expect(calls).not.toContain("stop");

    b.state.signedIn = false;
    live.afterExecute("auth.logout");
    await live.resync();
    expect(calls).toEqual(["stop"]);
  });

  it("does not stop the server while a brand cannot say whether it is signed in", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, calls } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();
    a.backend.status = async () => {
      throw new Error("offline");
    };
    live.afterExecute("auth.logout");
    await live.resync();
    expect(calls).not.toContain("stop");
  });

  it("answers not_supported for a camera with no source, and passes calls through for one with a source", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, calls } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await expect(live.connect("wyze:WEBRTC", "v=0")).rejects.toMatchObject({ code: "not_supported" });
    expect(await live.connect("wyze:A", "v=0")).toBe("v=0");
    await live.restart("wyze:A");
    await live.setQuality("wyze:A", "sd");
    await expect(live.ptz?.("wyze:WEBRTC", { kind: "ptz_home" })).rejects.toMatchObject({ code: "not_supported" });
    await live.ptz?.("wyze:A", { kind: "ptz_move", direction: "up", steps: 1 });
    expect(calls).toEqual(["connect wyze:A", "revive", "restart wyze:A", "quality wyze:A sd", "ptz wyze:A ptz_move"]);
  });

  it("rewrites sources for dev:fake and never logs one", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10"), src("wyze:B", "192.0.2.11")]);
    const failing = { ...fakeBackend([]).backend, label: "Broken", sources: async () => Promise.reject(new Error(`no ${src("x", "192.0.2.99").url}`)) } as Backend;
    const { server, lists } = fakeServer();
    const log = vi.fn();
    const live = createLiveStreams({ backends: [failing, a.backend], server, log, rewriteSource: (_s, i) => `demo:clip${i}`, listWaitMs: 50 });
    await live.status();
    expect(lists[0]?.map((c) => c.source)).toEqual(["demo:clip0", "demo:clip1"]);
    expect(log).toHaveBeenCalledWith("[cam-ui] Broken stream sources could not be read");
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/wyze:\/\//);
  });

  it("applies prefs a brand moved to new camera ids while reading its sources, on the first list", async () => {
    const a = fakeBackend([src("wyze:new", "192.0.2.10")]);
    const { server, lists } = fakeServer();
    const settings = memorySettings({ cameras: { "wyze:OLD": { quality: "sd", path: "webrtc" } } });
    const sources = a.backend.sources;
    a.backend.sources = async (opts) => {
      await settings.update({ cameras: { "wyze:new": { quality: "sd", path: "webrtc" } } });
      return sources(opts);
    };
    const live = createLiveStreams({ backends: [a.backend], server, settings: () => settings.get(), listWaitMs: 50 });
    await live.status();
    expect(lists[0]?.[0]).toMatchObject({ id: "wyze:new", quality: "sd", path: "webrtc" });
  });

  it("keeps a brand's cameras when its sources fail to read, and reads again on the next call", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, lists, errors } = fakeServer();
    const settings = memorySettings();
    const live = createLiveStreams({ backends: [a.backend], server, settings: () => settings.get(), listWaitMs: 50 });
    await live.status();
    const sources = a.backend.sources;
    a.backend.sources = async () => Promise.reject(new Error("network"));
    await live.resync();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A"]);
    // A quality saved meanwhile still reaches the server.
    await settings.update({ cameras: { "wyze:A": { quality: "sd" } } });
    await live.resync();
    expect(lists.at(-1)?.[0]?.quality).toBe("sd");
    // A timeout while sources cannot be read gives no DHCP hint (nothing fresh to compare).
    errors.set("wyze:A", { code: "timeout", at: "t1" });
    await live.status();
    await live.idle();
    expect((await live.status("wyze:A"))[0]?.lastError?.code).toBe("timeout");
    errors.delete("wyze:A");
    a.backend.sources = sources;
    a.state.sources = [src("wyze:A", "192.0.2.10"), src("wyze:B", "192.0.2.11")];
    await live.status();
    expect(lists.at(-1)?.map((c) => c.id)).toEqual(["wyze:A", "wyze:B"]);
  });

  describe("a TUTK timeout", () => {
    it("refreshes the camera once and sends a changed address", async () => {
      const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
      const { server, lists, errors } = fakeServer();
      const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
      await live.status();
      a.state.next = [src("wyze:A", "192.0.2.77")];
      errors.set("wyze:A", { code: "timeout", at: "2026-12-05T10:00:00Z" });
      await live.status();
      await live.idle();
      expect(a.state.camerasCalls).toBe(1);
      expect(lists.at(-1)?.[0]?.source).toContain("192.0.2.77");
      // The same failure is acted on once.
      await live.status();
      await live.idle();
      expect(a.state.camerasCalls).toBe(1);
      // Not a stale IP: no hint.
      expect((await live.status("wyze:A"))[0]?.lastError).toMatchObject({ code: "timeout" });
    });

    it("reports stream_error with the DHCP hint when the address is unchanged", async () => {
      const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
      const { server, lists, errors } = fakeServer();
      const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
      await live.status();
      errors.set("wyze:A", { code: "timeout", at: "2026-12-05T10:00:00Z" });
      await live.status();
      await live.idle();
      expect(a.state.camerasCalls).toBe(1);
      expect(lists).toHaveLength(1);
      expect((await live.status("wyze:A"))[0]?.lastError).toEqual({ code: "stream_error", message: DHCP_HINT, at: "2026-12-05T10:00:00Z", cause: "stale_ip" });
      // Live again: the hint goes.
      errors.delete("wyze:A");
      expect((await live.status("wyze:A"))[0]?.lastError).toBeNull();
    });
  });

  describe("Retry (restart)", () => {
    it("after the once-only refresh gave the DHCP hint, reads the camera afresh and always redials at the same address", async () => {
      const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
      const { server, lists, errors, calls } = fakeServer();
      const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
      await live.status();
      errors.set("wyze:A", { code: "timeout", at: "2026-12-05T10:00:00Z" });
      await live.status();
      await live.idle();
      expect((await live.status("wyze:A"))[0]?.lastError).toMatchObject({ code: "stream_error", cause: "stale_ip" });
      // The engine acted once on that failure: polling again never asks the brand or redials.
      await live.status();
      await live.idle();
      expect(a.state.camerasCalls).toBe(1);
      expect(calls).toEqual([]);

      await live.restart("wyze:A");
      // A fresh lookup: the camera list and that camera's own details, then a redial though nothing changed.
      expect(a.state.camerasCalls).toBe(2);
      expect(a.state.fresh.at(-1)).toEqual(["wyze:A"]);
      expect(lists).toHaveLength(1);
      expect(calls).toEqual(["revive", "restart wyze:A"]);
      // The hint is not shown for the old failure once Retry ran.
      expect((await live.status("wyze:A"))[0]?.lastError).toMatchObject({ code: "timeout" });
    });

    it("sends a changed address and lets that redial, without a second one", async () => {
      const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
      const { server, lists, calls } = fakeServer();
      const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
      await live.status();
      a.state.next = [src("wyze:A", "192.0.2.77")];
      await live.restart("wyze:A");
      expect(lists.at(-1)?.[0]?.source).toContain("192.0.2.77");
      // The stream server redials a camera whose source changed by itself.
      expect(calls).toEqual(["revive"]);
    });

    it("still redials with what it has when the brand cannot be read", async () => {
      const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
      const { server, calls } = fakeServer();
      const log = vi.fn();
      const live = createLiveStreams({ backends: [a.backend], server, log, listWaitMs: 50 });
      await live.status();
      a.backend.cameras = async () => Promise.reject(new Error("rate limited"));
      await live.restart("wyze:A");
      expect(calls).toEqual(["revive", "restart wyze:A"]);
      expect(log).toHaveBeenCalledWith("[cam-ui] a camera refresh failed");
      // The failed Retry leaves no fresh read queued for an unrelated rebuild.
      await live.resync();
      expect(a.state.fresh.at(-1)).toEqual([]);
    });

    it("against the fake Wyze: a new list read and get_device_Info for that camera, then a redial", async () => {
      const now = Date.UTC(2026, 11, 5, 12, 0, 0);
      const wyze = await startFakeWyze({ clock: () => now });
      try {
        const secrets = memory();
        const c = new WyzeClient({ hosts: wyze.hosts, clock: () => now, retryBackoffMs: [0, 0] });
        const r = await c.auth<{ access_token: string; refresh_token: string }>({
          path: PATHS.login,
          body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
          apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
        });
        secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: "00".repeat(32) };
        const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock: () => now, retryBackoffMs: [0, 0] });
        const nursery = cameraId("02AA00000007", "00".repeat(32));
        const { server, errors, calls } = fakeServer();
        const live = createLiveStreams({ backends: [backend], server, clock: () => now, listWaitMs: 50 });
        await live.status();
        errors.set(nursery, { code: "timeout", at: "t1" });
        await live.status();
        await live.idle();
        const list = wyze.count(PATHS.objectList);
        const info = wyze.count(PATHS.iotcInfo) + wyze.count(PATHS.deviceInfo);

        await live.restart(nursery);
        expect(wyze.count(PATHS.objectList)).toBe(list + 1);
        const asked = wyze.requests.filter((x) => x.path === PATHS.iotcInfo || x.path === PATHS.deviceInfo);
        expect(asked.slice(info).every((x) => x.body.device_mac === "02AA00000007")).toBe(true);
        expect(asked.slice(info).length).toBeGreaterThan(0);
        expect(calls).toEqual(["revive", `restart ${nursery}`]);
      } finally {
        await wyze.close();
      }
    });
  });

  it("re-imports a camera after an auth failure at most once an hour", async () => {
    let now = 1_000_000;
    const a = fakeBackend([src("wyze:A", "192.0.2.10", "old")]);
    const { server, lists, errors } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, clock: () => now, listWaitMs: 50 });
    await live.status();
    a.state.next = [src("wyze:A", "192.0.2.10", "new")];
    errors.set("wyze:A", { code: "auth", at: "t1" });
    await live.status();
    await live.idle();
    expect(a.state.camerasCalls).toBe(1);
    expect(lists.at(-1)?.[0]?.source).toContain("enr=new");
    // The re-import asks for that camera's details afresh; the first read did not.
    expect(a.state.fresh).toEqual([[], ["wyze:A"]]);

    // Another auth failure inside the hour: no second re-import.
    now += REIMPORT_MS - 1;
    errors.set("wyze:A", { code: "auth", at: "t2" });
    await live.status();
    await live.idle();
    expect(a.state.camerasCalls).toBe(1);

    // After the hour: once more.
    now += 1;
    errors.set("wyze:A", { code: "auth", at: "t3" });
    await live.status();
    await live.idle();
    expect(a.state.camerasCalls).toBe(2);
  });

  it("after an auth failure, reads that camera's Wyze keys afresh even within the hour and resends them", async () => {
    const now = Date.UTC(2026, 11, 5, 12, 0, 0);
    const wyze = await startFakeWyze({ clock: () => now });
    try {
      const secrets = memory();
      const c = new WyzeClient({ hosts: wyze.hosts, clock: () => now, retryBackoffMs: [0, 0] });
      const r = await c.auth<{ access_token: string; refresh_token: string }>({
        path: PATHS.login,
        body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
        apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
      });
      secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: "00".repeat(32) };
      const nursery = cameraId("02AA00000007", "00".repeat(32));
      await createWyzeBackend({ secrets, hosts: wyze.hosts, clock: () => now, retryBackoffMs: [0, 0] }).sources();
      // Keys cached inside the hour that the camera no longer takes.
      const stored = secrets.data?.cameras as Record<string, Record<string, unknown>>;
      stored[nursery] = { ...stored[nursery], enr: "staleEnr", iotcAt: now };
      const iotcBefore = wyze.count(PATHS.iotcInfo);
      const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock: () => now, retryBackoffMs: [0, 0] });

      const { server, lists, errors } = fakeServer();
      const live = createLiveStreams({ backends: [backend], server, clock: () => now, listWaitMs: 50 });
      const enrSent = () => new URL(lists.at(-1)?.find((x) => x.id === nursery)?.source ?? "").searchParams.get("enr");
      await live.status();
      expect(enrSent()).toBe("staleEnr");
      // A normal read within the hour: no get_iotc_info.
      expect(wyze.count(PATHS.iotcInfo)).toBe(iotcBefore);

      errors.set(nursery, { code: "auth", at: "t1" });
      await live.status();
      await live.idle();
      // One get_iotc_info, for that camera only, and its new keys sent.
      expect(wyze.count(PATHS.iotcInfo)).toBe(iotcBefore + 1);
      expect(wyze.requests.filter((x) => x.path === PATHS.iotcInfo).at(-1)?.body).toMatchObject({ device_mac: "02AA00000007" });
      expect(enrSent()).toBe(iotcInfo(DEVICES.find((d) => d.mac === "02AA00000007") as (typeof DEVICES)[number]).enr);
    } finally {
      await wyze.close();
    }
  });
});
