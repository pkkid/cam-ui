import { describe, expect, it, vi } from "vitest";

import { DEVICES, iotcInfo, PLAIN } from "../../test/fake-wyze/fixtures";
import { PATHS, startFakeWyze } from "../../test/fake-wyze/server";
import type { Backend, BrandSecrets } from "./backend";
import { createWyzeBackend } from "./brands/wyze/backend";
import { cameraId } from "./brands/wyze/cameras";
import { hashPassword, WyzeClient } from "./brands/wyze/client";
import { memorySettings } from "./engine";
import type { CameraId, StreamErrorCause, StreamSource, StreamStatus } from "./model";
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
  const errors = new Map<CameraId, { code: string; at: string; cause?: StreamErrorCause }>();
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
          lastError: e ? { ...e, message: "The stream failed." } : null,
        };
      })
    ),
    connect: async (camera) => (calls.push(`connect ${camera}`), "v=0"),
    restart: async (camera) => void calls.push(`restart ${camera}`),
    revive: async () => void calls.push("revive"),
    setQuality: async (camera, q) => void calls.push(`quality ${camera} ${q}`),
    ptz: async (camera, action) => void calls.push(`ptz ${camera} ${action.kind}`),
    setting: async (camera, setting) => void calls.push(`setting ${camera} ${setting.name}=${String(setting.value)}`),
  };
  return { server, lists, errors, calls, reached: () => reached };
}

describe("createLiveStreams", () => {
  it("rearms a cached session without brand reads and keeps only six distinct recent transitions", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, calls, errors } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await live.status();
    await live.restart("wyze:A", true);
    expect(calls).toEqual(["revive", "restart wyze:A"]);
    expect(a.state.camerasCalls).toBe(0);
    expect(a.state.sourcesCalls).toBe(1);
    for (let i = 0; i < 4; i++) {
      const at = new Date(10000 * i).toISOString();
      errors.set("wyze:A", { code: "stream_error", cause: "video_stopped", at });
      await live.status();
      const s = (await live.status())[0]!;
      expect(s.history?.[0]).toEqual({ at, event: "video_stopped" });
      errors.clear();
      await live.status();
    }
    expect((await live.status())[0]?.history?.map(e => e.event)).toEqual(Array(3).fill(["recovered", "video_stopped"]).flat());
    a.state.signedIn = false;
    await live.resync();
    a.state.signedIn = true;
    await live.resync();
    expect((await live.status())[0]?.history).toBeUndefined();
  });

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

  it("passes a session setting through to the stream server, and has none when the server has none", async () => {
    const a = fakeBackend([src("wyze:A", "192.0.2.10")]);
    const { server, calls } = fakeServer();
    const live = createLiveStreams({ backends: [a.backend], server, listWaitMs: 50 });
    await expect(live.setting?.("wyze:WEBRTC", { name: "flip", value: true })).rejects.toMatchObject({ code: "not_supported" });
    await live.setting?.("wyze:A", { name: "night_vision", value: "on" });
    await live.setting?.("wyze:A", { name: "logo", value: false });
    expect(calls).toEqual(["setting wyze:A night_vision=on", "setting wyze:A logo=false"]);

    // A stream server without settings: the session has none either, so camera commands answer not_supported.
    const { setting: _none, ...bare } = fakeServer().server;
    const plain = createLiveStreams({ backends: [a.backend], server: bare, listWaitMs: 50 });
    expect(plain.setting).toBeUndefined();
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

describe("fallback and signaling refresh", () => {
  /** A kvs: source (invented values) that expires at `expires`. */
  const kvs = (camera: string, n: number, expires: number): StreamSource => ({
    camera,
    url: `kvs:${JSON.stringify({ url: `wss://v${n}.kinesisvideo.test.amazonaws.com/`, clientId: `viewer-${n}`, ice: [], expires: new Date(expires).toISOString() })}`,
    path: "webrtc",
  });

  /** A brand whose cameras offer `offered`, with a `streamSource` that hands out numbered kvs: sources. */
  function pathBackend(sources: StreamSource[], opts: { offered?: string[]; clock: () => number; ttl?: number }) {
    const fake = fakeBackend(sources);
    const asked: { camera: CameraId; path: string }[] = [];
    let n = 0;
    let gate: Promise<void> | null = null;
    Object.assign(fake.backend, {
      cameras: async () => {
        fake.state.camerasCalls++;
        return fake.state.sources.map((s) => ({ id: s.camera, path: { preferred: s.path, override: null, offered: opts.offered ?? ["tutk", "webrtc"] } }));
      },
      streamSource: async (camera: CameraId, path: string) => {
        asked.push({ camera, path });
        if (gate) await gate;
        return kvs(camera, ++n, opts.clock() + (opts.ttl ?? 5 * 60_000));
      },
    });
    return { ...fake, asked, hold: (p: Promise<void> | null) => void (gate = p) };
  }

  function setup(opts: { onDemand?: boolean; autoRetry?: boolean; offered?: string[]; pin?: string; sources?: StreamSource[]; ttl?: number } = {}) {
    let clock = Date.parse("2026-12-09T12:00:00Z");
    const b = pathBackend(opts.sources ?? [src("wyze:A", "192.0.2.10")], { offered: opts.offered, clock: () => clock, ttl: opts.ttl });
    const s = fakeServer();
    const settings = memorySettings(opts.pin ? { cameras: { "wyze:A": { path: opts.pin } } } : {});
    const lines: string[] = [];
    const live = createLiveStreams({ backends: [b.backend], server: s.server, autoRetry: opts.autoRetry, onDemand: opts.onDemand, settings: () => settings.get(), clock: () => clock, log: (l) => lines.push(l), listWaitMs: 50 });
    let at = 0;
    /** The stream server reports a new failure on wyze:A; the engine reads status and finishes what it started. */
    const fail = async (code = "timeout", camera = "wyze:A") => {
      s.errors.set(camera, { code, at: new Date(Date.parse("2026-12-09T11:00:00Z") + ++at * 1000).toISOString() });
      await live.status();
      await live.idle();
    };
    const sent = (camera = "wyze:A") => s.lists.at(-1)?.find((c) => c.id === camera);
    return { b, s, live, fail, sent, settings, lines, tick: (ms: number) => void (clock += ms), now: () => clock };
  }

  const visible = [{ id: "wyze:A", on: true, path: { preferred: "tutk", override: null, offered: ["tutk", "webrtc"] } }];
  const windowOpts = { autoRetry: true, onDemand: true };

  it("prepares one signaling source without delaying the LAN retry or opening a cloud viewer", async () => {
    const { b, s, live, sent } = setup(windowOpts);
    await live.connect("wyze:A", "offer");
    let release!: () => void;
    b.hold(new Promise<void>(resolve => { release = resolve; }));
    s.errors.set("wyze:A", { code: "timeout", at: "first" });
    await live.status(undefined, visible);
    await vi.waitFor(() => expect(b.asked).toHaveLength(1));
    try {
      // No clock advance. The next poll after the address check re-arms
      // LAN even with the optional signaling request held.
      await vi.waitFor(async () => {
        const [status] = await live.status(undefined, visible);
        expect(status?.lastError?.cause).toBe("stale_ip");
        expect(s.calls).toEqual(["connect wyze:A", "restart wyze:A"]);
      });
      expect(sent()?.path).toBe("tutk");
    } finally {
      release();
    }
    await live.idle();
    s.errors.set("wyze:A", { code: "timeout", at: "second" });
    await live.status(undefined, visible);
    await live.idle();
    expect(sent()?.path).toBe("webrtc");
    expect(b.asked).toHaveLength(1);
    expect(b.state.camerasCalls).toBe(1);
  });

  it.each(["hidden", "off", "pinned", "idle", "unsupported", "headless"])("skips optional signaling when %s", async reason => {
    const { b, s, live, settings } = setup({ ...windowOpts, onDemand: reason !== "headless", pin: reason === "pinned" ? "tutk" : undefined });
    if (reason === "hidden") await settings.update({ cameras: { "wyze:A": { hidden: true } } });
    if (reason !== "idle") await live.connect("wyze:A", "offer");
    s.errors.set("wyze:A", { code: "timeout", at: "first" });
    await live.status(undefined, [{ id: "wyze:A", on: reason !== "off", path: reason === "unsupported" ? undefined : visible[0]!.path }]);
    await live.idle();
    expect(b.asked).toEqual([]);
  });

  it("discards a prepared source on recovery and ignores one near expiry", async () => {
    const { b, live, s, sent, tick } = setup({ ...windowOpts, ttl: 65_000 });
    await live.connect("wyze:A", "offer");
    for (const at of ["initial", "again", "second"]) {
      if (at === "again") {
        s.errors.clear();
        await live.status(undefined, visible);
      }
      tick(6000);
      s.errors.set("wyze:A", { at, code: "stream_error" });
      await live.status(undefined, visible);
      await live.idle();
    }
    expect(b.asked).toHaveLength(3);
    expect(sent()?.source).toContain("viewer-3");
  });

  it("redials a stopped video source once immediately after the worker watchdog", async () => {
    const { s, live } = setup(windowOpts);
    s.errors.set("wyze:A", { at: "stopped", code: "timeout", cause: "video_stopped" });
    await live.status();
    await live.idle();
    await live.status();
    expect(s.calls).toEqual(["restart wyze:A"]);
  });

  it("starts dense walls in SD without overriding a saved quality", async () => {
    const s = fakeServer();
    const { backend } = fakeBackend(Array.from({ length: 6 }, (_, i) => src("wyze:" + i, "192.0.2." + (i + 1))));
    const settings = memorySettings({ cameras: { "wyze:0": { quality: "hd" } } });
    const live = createLiveStreams({ backends: [backend], server: s.server, autoRetry: true, onDemand: true, settings: () => settings.get() });
    await live.status();
    expect(s.lists[0]?.every(c => c.onDemand)).toBe(true);
    expect(s.lists[0]?.map(c => c.quality)).toEqual(["hd", "sd", "sd", "sd", "sd", "sd"]);
  });

  it("keeps powered-off cameras out of automatic recovery", async () => {
    const s = fakeServer();
    let time = 0;
    const { backend } = pathBackend([src("wyze:A", "192.0.2.10")], { clock: () => time });
    const live = createLiveStreams({ backends: [backend], server: s.server, autoRetry: true, clock: () => time });
    s.errors.set("wyze:A", { code: "timeout", at: new Date(time).toISOString() });
    for (time of [0, 3000, 60_000]) {
      const [status] = await live.status(undefined, [{ id: "wyze:A", on: false }]);
      await live.idle();
      expect(status).toMatchObject({ state: "off", lastError: null });
    }
    expect(s.calls).toEqual([]);
  });

  it("redials unchanged failures with backoff and resets after live on a LAN-only camera", async () => {
    let time = 0;
    const s = fakeServer();
    const { backend } = pathBackend([src("wyze:A", "192.0.2.10")], { clock: () => time, offered: ["tutk"] });
    const live = createLiveStreams({ backends: [backend], server: s.server, autoRetry: true, clock: () => time });
    const poll = async (at: number) => {
      time = at;
      await live.status();
      await live.idle();
    };
    const fail = () => s.errors.set("wyze:A", { code: "timeout", at: new Date(time).toISOString() });
    fail();
    await poll(0);
    await poll(1999);
    expect(s.calls).toEqual([]);
    await poll(2000);
    await poll(2000);
    expect(s.calls).toEqual(["restart wyze:A"]);
    fail();
    await poll(2100);
    await poll(6000);
    expect(s.calls).toHaveLength(1);
    await poll(6100);
    expect(s.calls).toHaveLength(2);
    s.errors.clear();
    await poll(6200);
    fail();
    await poll(6300);
    await poll(8300);
    expect(s.calls).toHaveLength(3);
  });

  it("bounds distinct cloud failures and gives manual Retry a fresh budget", async () => {
    const s = fakeServer();
    let time = 0;
    const { backend } = pathBackend([kvs("wyze:A", 1, 1000000)], { clock: () => time });
    const live = createLiveStreams({ backends: [backend], server: s.server, autoRetry: true, clock: () => time });
    for (let i = 1; i <= 5; i++) {
      s.errors.set("wyze:A", { code: "timeout", at: new Date(time).toISOString() });
      const [st] = await live.status();
      expect(st?.recovery?.failures).toBe(i);
      expect(st?.recovery?.next === null).toBe(i === 5);
      time += 5000;
      await live.status();
      await live.idle();
    }
    time += 300000;
    await live.status();
    await live.idle();
    expect(s.calls).toHaveLength(4);
    await live.restart("wyze:A");
    expect((await live.status())[0]?.recovery?.failures).toBe(1);
  });

  it("pauses even when a restart acknowledges but never changes the failure", async () => {
    let time = 0;
    const s = fakeServer();
    const { backend } = pathBackend([src("wyze:A", "192.0.2.10")], { clock: () => time });
    const live = createLiveStreams({ backends: [backend], server: s.server, autoRetry: true, clock: () => time });
    s.errors.set("wyze:A", { code: "timeout", at: new Date(time).toISOString() });
    for (time = 0; time <= 60_000; time += 5000) {
      await live.status();
      await live.idle();
    }
    expect(s.calls).toHaveLength(4);
    expect((await live.status())[0]?.recovery?.next).toBeNull();
    await live.restart("wyze:A");
    expect((await live.status())[0]?.recovery?.next).toBeTruthy();
  });

  it("one failure stays on LAN, the second sends it on webrtc and stream.status says fallback", async () => {
    const { b, s, live, fail, sent } = setup();
    await fail("auth");
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toEqual([]);
    await fail("timeout");
    expect(b.asked).toEqual([{ camera: "wyze:A", path: "webrtc" }]);
    expect(sent()).toMatchObject({ path: "webrtc", source: expect.stringMatching(/^kvs:/) });
    s.errors.clear();
    const [st] = await live.status("wyze:A");
    expect(st).toMatchObject({ path: "webrtc", reason: "fallback" });
    // Nothing secret in the status.
    expect(JSON.stringify(st)).not.toMatch(/kvs:|wss:|viewer-/);
  });

  it("also falls back on repeated generic stream failures", async () => {
    const { fail, sent } = setup();
    for (let i = 0; i < 2; i++) await fail("stream_error");
    expect(sent()?.path).toBe("webrtc");
  });

  it("does not count codes that are not about reaching the camera", async () => {
    const { b, fail, sent } = setup();
    for (let i = 0; i < 6; i++) await fail("unsupported");
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toEqual([]);
  });

  it("a live between failures resets the count", async () => {
    const { b, s, live, fail, sent } = setup();
    await fail();
    s.errors.clear();
    expect((await live.status("wyze:A"))[0]).toMatchObject({ state: "live", reason: "model" });
    await fail();
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toEqual([]);
    await fail();
    expect(sent()?.path).toBe("webrtc");
  });

  it("a pinned camera never moves, and a change to the pin resets the count and ends a fallback", async () => {
    const pinned = setup({ pin: "tutk" });
    for (let i = 0; i < 7; i++) await pinned.fail();
    expect(pinned.sent()?.path).toBe("tutk");
    expect(pinned.b.asked).toEqual([]);
    pinned.s.errors.clear();
    expect((await pinned.live.status("wyze:A"))[0]?.reason).toBe("override");

    const { b, s, live, fail, sent, settings } = setup();
    for (let i = 0; i < 2; i++) await fail();
    expect(sent()?.path).toBe("webrtc");
    // Pinning tutk ends the fallback.
    await settings.update({ cameras: { "wyze:A": { path: "tutk" } } });
    s.errors.clear();
    await live.resync();
    expect(sent()?.path).toBe("tutk");
    expect((await live.status("wyze:A"))[0]?.reason).toBe("override");
    // Back to auto: the count starts from zero, so one more failure does not move it.
    await settings.update({ cameras: { "wyze:A": { path: null } } });
    await live.resync();
    await fail();
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toHaveLength(1);
  });

  it("does not block a healthy viewer on another camera's signaling or move a recovered camera", async () => {
    const { b, s, live, fail, sent } = setup({ sources: [src("wyze:A", "192.0.2.10"), src("wyze:B", "192.0.2.11")] });
    await fail();
    let release!: () => void;
    b.hold(new Promise<void>(resolve => { release = resolve; }));
    s.errors.set("wyze:A", { code: "stream_error", at: "next" });
    await live.status();
    try {
      await vi.waitFor(() => expect(b.asked).toHaveLength(1));
      await expect(live.connect("wyze:B", "v=0")).resolves.toBe("v=0");
      s.errors.clear();
      await live.status();
    } finally {
      release();
    }
    await live.idle();
    expect(sent()?.path).toBe("tutk");
  });

  it("a camera without webrtc stays on tutk and keeps the DHCP hint", async () => {
    const { b, live, fail, sent } = setup({ offered: ["tutk"] });
    for (let i = 0; i < 6; i++) await fail();
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toEqual([]);
    const [st] = await live.status("wyze:A");
    expect(st?.lastError).toMatchObject({ code: "stream_error", message: DHCP_HINT, cause: "stale_ip" });
  });

  it("a brand with no webrtc source for the camera leaves it on tutk", async () => {
    const { b, fail, sent, lines } = setup();
    (b.backend as { streamSource: unknown }).streamSource = async () => null;
    for (let i = 0; i < 2; i++) await fail();
    expect(sent()?.path).toBe("tutk");
    expect(lines.join("\n")).not.toMatch(/wyze:\/\/|kvs:/);
  });

  it("returns from a failed fallback to the updated LAN address, then bounds retries if both paths fail", async () => {
    const { b, s, live, fail, sent, tick } = setup({ autoRetry: true });
    const retry = async () => {
      tick(5000);
      await live.status();
      await live.idle();
    };
    await fail();
    await retry();
    await fail();
    expect(sent()?.path).toBe("webrtc");
    const first = sent()?.source;
    await fail();
    await retry();
    expect(sent()?.path).toBe("webrtc");
    expect(sent()?.source).not.toBe(first);
    b.state.sources = [src("wyze:A", "192.0.2.48")];
    await fail();
    await retry();
    expect(sent()).toMatchObject({ path: "tutk", source: b.state.sources[0]!.url });
    for (let i = 0; i < 5; i++) {
      await fail();
      await retry();
    }
    expect((await live.status())[0]).toMatchObject({ path: "tutk", recovery: { next: null } });
    expect(b.asked).toHaveLength(2);
    // A working session earns a new recovery cycle.
    s.errors.clear();
    await live.status();
    await fail();
    await fail();
    expect(sent()?.path).toBe("webrtc");
  });

  it.each(["signaling", "address"])("ignores a late %s response when cloud playback already recovered", async phase => {
    const { b, s, live, fail, sent, tick } = setup({ autoRetry: true });
    await fail();
    await fail();
    await fail();
    if (phase === "address") {
      tick(2000);
      await live.status();
      await live.idle();
      await fail();
    }
    const active = sent()?.source;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    if (phase === "address") {
      b.backend.cameras = async () => { await gate; return []; };
    } else {
      b.hold(gate);
    }
    tick(5000);
    await live.status();
    // The worker recovered before the next UI poll.
    s.errors.clear();
    release();
    await live.idle();
    expect(sent()?.source).toBe(active);
    expect((await live.status())[0]).toMatchObject({ state: "live", path: "webrtc", reason: "fallback" });
  });

  it("Retry drops a failed automatic cloud route and allows a new fallback", async () => {
    const { b, s, live, fail, sent } = setup({ autoRetry: true });
    await fail();
    await fail();
    await fail();
    await live.restart("wyze:A");
    expect(b.asked).toHaveLength(1);
    expect(sent()?.path).toBe("tutk");
    expect(s.calls).toEqual(["revive"]);
    await fail();
    expect(sent()?.path).toBe("tutk");
    await fail();
    expect(sent()?.path).toBe("webrtc");
  });

  it("a failed cloud refresh cannot trap Retry, even if the account list is unreachable", async () => {
    const { b, live, fail, sent } = setup({ autoRetry: true });
    await fail();
    await fail();
    b.backend.cameras = async () => { throw new Error("offline"); };
    b.backend.streamSource = async () => { throw new Error("offline"); };
    await fail();
    await live.restart("wyze:A");
    expect(sent()?.path).toBe("tutk");
  });

  it("respects an explicit cloud pin through automatic and manual retries", async () => {
    const { live, fail, sent, tick } = setup({ autoRetry: true, pin: "webrtc" });
    for (let i = 0; i < 3; i++) {
      await fail();
      tick(5000);
      await live.status();
      await live.idle();
      expect(sent()?.path).toBe("webrtc");
    }
    await live.restart("wyze:A");
    expect((await live.status())[0]).toMatchObject({ path: "webrtc", reason: "override" });
  });

  it("Retry after a pin to tutk ended the fallback asks for no webrtc source, and a source for another path is ignored", async () => {
    const { b, live, fail, sent, settings } = setup();
    for (let i = 0; i < 2; i++) await fail();
    await settings.update({ cameras: { "wyze:A": { path: "tutk" } } });
    await live.resync();
    await live.restart("wyze:A");
    expect(b.asked).toHaveLength(1);
    expect(sent()?.path).toBe("tutk");

    const other = setup();
    (other.b.backend as { streamSource: unknown }).streamSource = async () => src("wyze:A", "192.0.2.99");
    for (let i = 0; i < 2; i++) await other.fail();
    expect(other.sent()).toMatchObject({ path: "tutk", source: src("wyze:A", "192.0.2.10").url });
  });

  it("an unrelated rebuild keeps an aging fallback source, so a healthy session is not redialed", async () => {
    const { b, live, fail, sent, tick } = setup({ ttl: 60_000 });
    for (let i = 0; i < 2; i++) await fail();
    const first = sent()?.source;
    tick(10 * 60_000);
    await live.resync();
    expect(sent()?.source).toBe(first);
    expect(b.asked).toHaveLength(1);
  });

  it("a signaling refresh is used even when it expires no later than the brand's own source", async () => {
    const until = Date.parse("2026-12-09T13:00:00Z");
    const { b, live, fail, sent } = setup({ sources: [kvs("wyze:A", 0, until)], ttl: 0 });
    await live.status();
    await fail("auth");
    expect(b.asked).toHaveLength(1);
    expect(sent()?.source).toMatch(/viewer-1/);
  });

  it("only counts failures on tutk", async () => {
    const { b, fail, sent } = setup({ sources: [{ ...src("wyze:A", "192.0.2.10"), path: "rtsp" }] });
    for (let i = 0; i < 6; i++) await fail();
    expect(sent()?.path).toBe("rtsp");
    expect(b.asked).toEqual([]);
  });

  it("does not move a camera that went live while the brand was read for the second failure", async () => {
    const { b, s, live, fail, sent } = setup();
    await fail();
    const cameras = b.backend.cameras.bind(b.backend);
    // The second timeout reads the cameras twice: the stale-IP refresh, then the fallback's check of the offered paths.
    let calls = 0;
    b.backend.cameras = async () => {
      const out = await cameras();
      if (++calls === 2) {
        s.errors.clear();
        await live.status();
      }
      return out;
    };
    await fail();
    expect(sent()?.path).toBe("tutk");
    expect(b.asked).toEqual([]);
  });

  it("an expired kvs: source gets exactly one fresh source, however often status is read", async () => {
    const { b, s, live, fail, sent } = setup();
    for (let i = 0; i < 2; i++) await fail();
    const old = sent()?.source;
    await fail("expired");
    for (let i = 0; i < 3; i++) await live.status();
    await live.idle();
    expect(b.asked).toHaveLength(2);
    expect(sent()?.source).not.toBe(old);
    // A signaling auth refusal is refreshed the same way; a signaling timeout waits for Retry.
    await fail("auth");
    expect(b.asked).toHaveLength(3);
    await fail("timeout");
    expect(b.asked).toHaveLength(3);
    expect(sent()?.path).toBe("webrtc");
    s.errors.clear();
  });

  it("refreshes a source near its expiry before a viewer's arrival dials it, never for an open session", async () => {
    const { b, s, live, sent, tick } = setup({ sources: [kvs("wyze:A", 0, Date.parse("2026-12-09T12:10:00Z"))] });
    await live.status();
    // Far from expiry: nothing asked.
    await live.connect("wyze:A", "v=0\r\n");
    expect(b.asked).toEqual([]);
    tick(9.5 * 60_000);
    // Live (a session is open): a joining viewer never refreshes it.
    await live.connect("wyze:A", "v=0\r\n");
    expect(b.asked).toEqual([]);
    // No session open: the dial would use an old source, so one fresh one first.
    s.errors.set("wyze:A", { code: "stream_error", at: "2026-12-09T12:09:00Z" });
    await live.connect("wyze:A", "v=0\r\n");
    expect(b.asked).toEqual([{ camera: "wyze:A", path: "webrtc" }]);
    expect(sent()?.source).toMatch(/viewer-1/);
    expect(s.calls.filter((c) => c.startsWith("connect"))).toHaveLength(3);
  });

  it("keeps refreshes single-flight per camera, so the brand's budget holds", async () => {
    const { b, s, live, sent, tick } = setup({ sources: [kvs("wyze:A", 0, Date.parse("2026-12-09T12:00:30Z"))] });
    await live.status();
    tick(60_000);
    s.errors.set("wyze:A", { code: "expired", at: "2026-12-09T12:00:40Z" });
    let release = () => {};
    b.hold(new Promise<void>((r) => (release = r)));
    const all = Promise.all([live.connect("wyze:A", "v=0\r\n"), live.connect("wyze:A", "v=0\r\n"), live.status(), live.connect("wyze:A", "v=0\r\n")]);
    await new Promise((r) => setTimeout(r, 20));
    release();
    await all;
    await live.idle();
    expect(b.asked).toHaveLength(1);
    expect(sent()?.source).toMatch(/viewer-1/);
  });
});
