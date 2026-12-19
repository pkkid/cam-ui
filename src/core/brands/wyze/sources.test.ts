/**
 * Wyze sources against the fake: `wyze://` URLs in go2rtc v1.10.0's shape,
 * only for supported cameras, `get_iotc_info` only where the list lacks the
 * details (and again after an hour, or at once for a camera asked fresh).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEVICES, EXPECTATIONS, iotcInfo, PLAIN } from "../../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { BrandSecrets } from "../../backend";
import { createWyzeBackend, createWyzeContext, type WyzeContext } from "./backend";
import { cameraId, type WyzeConnection } from "./cameras";
import { hashPassword, WyzeClient } from "./client";
import { WYZE_MODELS } from "./models";
import { createWyzeStreamSource, IOTC_TTL_MS, listSources, sessionSettings, sourceUrl } from "./sources";
import { WYZE_PROPERTY_MAP } from "./properties";

/** An invented id key, so the expected ids are known. */
const ID_KEY = "00".repeat(32);
const idOf = (mac: string) => cameraId(mac, ID_KEY);

let wyze: FakeWyze;
let now: number;
const clock = () => now;

beforeEach(async () => {
  now = Date.UTC(2026, 11, 5, 12, 0, 0);
  wyze = await startFakeWyze({ clock });
});
afterEach(async () => {
  await wyze.close();
});

type Memory = BrandSecrets & { data: Record<string, unknown> | null };
function memory(): Memory {
  const s: Memory = {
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

async function signedIn(): Promise<{ secrets: Memory; ctx: WyzeContext }> {
  const c = new WyzeClient({ hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
    apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
  });
  const secrets = memory();
  secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: ID_KEY };
  return { secrets, ctx: createWyzeContext({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] }) };
}

describe("Wyze sources", () => {
  it("skips speculative signaling when the request budget is exhausted", async () => {
    const { ctx } = await signedIn();
    await listSources(ctx);
    (await ctx.client()).limiter.pause(10_000);
    expect(await createWyzeStreamSource(ctx)(idOf("02AA00000003"), "webrtc", { ifSpare: true })).toBeNull();
    expect(wyze.count(PATHS.getStreams)).toBe(0);
  });

  it("builds go2rtc's wyze:// URL", () => {
    const url = sourceUrl({ mac: "02AA00000003", model: "HL_CAM4", ip: "192.0.2.13", p2pId: "FAKEP2P", enr: "a+b/c=", dtls: true });
    expect(url).toBe("wyze://192.0.2.13?uid=FAKEP2P&enr=a%2Bb%2Fc%3D&mac=02AA00000003&model=HL_CAM4&dtls=true");
    const u = new URL(url ?? "");
    expect(u.protocol).toBe("wyze:");
    expect(u.host).toBe("192.0.2.13");
    expect(u.searchParams.get("enr")).toBe("a+b/c=");
    // No DTLS: go2rtc's own builder leaves the flag out.
    expect(sourceUrl({ mac: "M", model: "WYZEC1-JZ", ip: "192.0.2.1", p2pId: "P", enr: "E", dtls: false })).not.toContain("dtls");
    for (const missing of ["ip", "p2pId", "enr"] as const) {
      expect(sourceUrl({ mac: "M", model: "X", ip: "192.0.2.1", p2pId: "P", enr: "E", dtls: true, [missing]: null })).toBeNull();
    }
  });

  it("answers a source for every supported camera and none for the rest, with the fake's details", async () => {
    const { ctx } = await signedIn();
    const sources = await listSources(ctx);
    const supported = EXPECTATIONS.filter((e) => e.supported).map((e) => idOf(e.mac));
    expect(sources.map((s) => s.camera).sort()).toEqual(supported.sort());
    for (const s of sources) {
      const d = DEVICES.find((x) => idOf(x.mac) === s.camera);
      if (!d) throw new Error(s.camera);
      const info = iotcInfo(d);
      const u = new URL(s.url);
      expect(s.path).toBe("tutk");
      expect(u.host).toBe(d.device_params.ip);
      expect(Object.fromEntries(u.searchParams)).toEqual({
        uid: info.p2p_id,
        enr: info.enr,
        mac: d.mac,
        model: d.product_model,
        ...(info.dtls === 1 ? { dtls: "true" } : {}),
        // The fake's Cam Pan v3 (Nursery) pans.
        ...(d.product_model === "HL_PAN3" ? { ptz: "true" } : {}),
      });
    }
    // Read the list itself (nothing stored yet), and asked get_iotc_info only for Nursery; its gateway
    // error (as in the capture) sent the client on to get_device_Info, which carries the keys.
    expect(wyze.count(PATHS.objectList)).toBe(1);
    expect(wyze.count(PATHS.iotcInfo)).toBe(1);
    expect(wyze.requests.find((r) => r.path === PATHS.iotcInfo)?.body).toMatchObject({ device_mac: "02AA00000007", device_model: "HL_PAN3" });
    expect(wyze.count(PATHS.deviceInfo)).toBe(1);
    expect(wyze.requests.find((r) => r.path === PATHS.deviceInfo)?.body).toMatchObject({ device_mac: "02AA00000007", device_model: "HL_PAN3" });
  });

  it("marks only Cam Pan v3 sources ptz=true, so the stream server pans no other model", () => {
    const query = (model: string) => new URL(sourceUrl({ mac: "M", model, ip: "192.0.2.1", p2pId: "P", enr: "E", dtls: true }) ?? "wyze://none").searchParams.get("ptz");
    expect(query("HL_PAN3")).toBe("true");
    for (const model of Object.keys(WYZE_MODELS).filter((m) => m !== "HL_PAN3")) expect(query(model), model).toBeNull();
  });

  it("adds settings= only for controls the property map routes over the session (none until M6.8)", () => {
    for (const model of Object.keys(WYZE_MODELS)) {
      expect(sessionSettings(model), model).toEqual([]);
      expect(new URL(sourceUrl({ mac: "M", model, ip: "192.0.2.1", p2pId: "P", enr: "E", dtls: true }) ?? "wyze://none").searchParams.get("settings"), model).toBeNull();
    }
    // A session-routed entry (as M6.8 will add) joins the list, in streamd's order, commas literal.
    const map = WYZE_PROPERTY_MAP as Record<string, Record<string, unknown>>;
    const saved = map.HL_CAM4;
    try {
      map.HL_CAM4 = { ...saved, flip: { via: "session", source: "test" }, night_vision: { via: "session", source: "test" }, power: { via: "action", on: "power_on", source: "test" } };
      expect(sessionSettings("HL_CAM4")).toEqual(["night_vision", "flip"]);
      expect(sourceUrl({ mac: "M", model: "HL_CAM4", ip: "192.0.2.1", p2pId: "P", enr: "E", dtls: true })).toMatch(/&settings=night_vision,flip$/);
    } finally {
      map.HL_CAM4 = saved as Record<string, unknown>;
    }
  });

  it("reuses stored details, and asks get_iotc_info again after an hour", async () => {
    const { ctx } = await signedIn();
    await listSources(ctx);
    await listSources(ctx);
    expect(wyze.count(PATHS.objectList)).toBe(1);
    expect(wyze.count(PATHS.iotcInfo)).toBe(1);
    now += IOTC_TTL_MS;
    await listSources(ctx);
    expect(wyze.count(PATHS.iotcInfo)).toBe(2);
  });

  it("asks get_iotc_info again at once for a camera asked fresh, and only that camera", async () => {
    const { ctx, secrets } = await signedIn();
    const nursery = idOf("02AA00000007");
    await listSources(ctx);
    // Cached keys well inside the hour, which the camera no longer takes.
    const stored = (await ctx.load()).cameras ?? {};
    await ctx.save({ cameras: { ...stored, [nursery]: { ...(stored[nursery] as WyzeConnection), enr: "staleEnr", iotcAt: now } } });
    const enrOf = (list: { camera: string; url: string }[]) => new URL(list.find((s) => s.camera === nursery)?.url ?? "").searchParams.get("enr");

    // A normal read within the hour trusts the cache.
    expect(enrOf(await listSources(ctx))).toBe("staleEnr");
    expect(wyze.count(PATHS.iotcInfo)).toBe(1);

    // Asked fresh: one get_iotc_info, for that camera, and its new keys.
    const fresh = await listSources(ctx, [nursery]);
    expect(wyze.count(PATHS.iotcInfo)).toBe(2);
    expect(wyze.requests.filter((r) => r.path === PATHS.iotcInfo).at(-1)?.body).toMatchObject({ device_mac: "02AA00000007" });
    expect(enrOf(fresh)).toBe(iotcInfo(DEVICES.find((d) => d.mac === "02AA00000007") as (typeof DEVICES)[number]).enr);

    // Through the backend too.
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    await backend.sources();
    expect(wyze.count(PATHS.iotcInfo)).toBe(2);
    await backend.sources({ fresh: [nursery] });
    expect(wyze.count(PATHS.iotcInfo)).toBe(3);
  });

  it("keeps every other source when Wyze refuses one camera's details, and does not ask again within the hour", async () => {
    const { ctx, secrets } = await signedIn();
    // get_iotc_info answers the gateway error, and get_device_Info has no P2P keys for a device the fake does not type as a camera.
    const nursery = wyze.devicesOf(PLAIN.email).find((d) => d.mac === "02AA00000007");
    if (nursery) nursery.product_type = "Doorbell";
    const sources = await listSources(ctx);
    const supported = EXPECTATIONS.filter((e) => e.supported).map((e) => idOf(e.mac));
    expect(sources.map((s) => s.camera).sort()).toEqual(supported.filter((id) => id !== idOf("02AA00000007")).sort());
    expect((secrets.data?.cameras as Record<string, { iotcAt?: number; enr: string | null }>)[idOf("02AA00000007")]).toMatchObject({ iotcAt: now, enr: null });
    await listSources(ctx);
    expect(wyze.count(PATHS.iotcInfo)).toBe(1);
  });

  it("ends the read on a network failure, storing nothing new", async () => {
    const { ctx, secrets } = await signedIn();
    const { listCameras } = await import("./cameras");
    await listCameras(ctx);
    wyze.failNext({ kind: "drop", path: PATHS.iotcInfo, times: 3 });
    await expect(listSources(ctx)).rejects.toMatchObject({ code: expect.any(String) });
    expect((secrets.data?.cameras as Record<string, { iotcAt?: number }>)[idOf("02AA00000007")]?.iotcAt).toBeUndefined();
  });

  it("goes through the backend, and needs a session", async () => {
    const { secrets } = await signedIn();
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    expect((await backend.sources()).length).toBe(EXPECTATIONS.filter((e) => e.supported).length);
    const signedOut = createWyzeBackend({ secrets: memory(), hosts: wyze.hosts, clock });
    await expect(signedOut.sources()).rejects.toMatchObject({ code: "not_signed_in" });
  });
});
