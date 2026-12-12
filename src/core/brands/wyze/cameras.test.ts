/**
 * Wyze cameras against the fake Wyze server: every invented model mapped,
 * non-camera devices kept out, connection details stored only in the
 * brand's secrets and never in a Camera.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEVICES, EMPTY, EXPECTATIONS, type FakeAccount, iotcInfo, PLAIN } from "../../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { BrandSecrets } from "../../backend";
import { createWyzeBackend, createWyzeContext, type WyzeContext } from "./backend";
import { createEngine, memorySettings } from "../../engine";
import { cameraId, idKeyOf, isOpaqueId, legacyCameraId, listCameras, toCamera, type WyzeConnection } from "./cameras";
import { hashPassword, WyzeClient } from "./client";
import { listSources } from "./sources";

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

/** A stored section with a session on the fake, as M3.6's sign-in leaves it. */
async function signedIn(account: FakeAccount = PLAIN): Promise<{ secrets: Memory; ctx: WyzeContext }> {
  const c = new WyzeClient({ hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: account.email, password: hashPassword(account.password) },
    apiKey: { keyId: account.keyId, apiKey: account.apiKey },
  });
  const secrets = memory();
  secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: ID_KEY };
  return { secrets, ctx: createWyzeContext({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] }) };
}

/** Every key-like value the fake knows for its devices. */
function deviceKeys(): string[] {
  return DEVICES.flatMap((d) => (d.product_type === "Camera" ? [iotcInfo(d).p2p_id, iotcInfo(d).enr, d.device_params.p2p_id, d.enr] : [])).filter((v): v is string => !!v);
}

describe("Wyze cameras", () => {
  it("maps only documented help topics and never passes through account or stream data", () => {
    const camera = (product_model: string) => {
      const raw = { product_type: "Camera", mac: "02AA00000003", product_model,
        guidance: { app: "rtsp://secret.invalid", topics: ["private@example.invalid"] },
        access_history: ["private@example.invalid"], rtsp_url: "rtsp://secret.invalid" };
      const mapped = toCamera(raw, ID_KEY);
      expect(JSON.stringify(mapped)).not.toMatch(/rtsp:|@|secret/i);
      return mapped;
    };
    expect(camera("HL_CAM4")?.guidance?.topics).toEqual(["firmware_updates", "sharing", "access_history", "reset_services", "sync_time"]);
    expect(camera("WYZE_CAKP2JFUS")?.guidance?.topics).toEqual(["firmware_updates", "sharing", "reset_services", "rtsp", "sync_time"]);
    expect(camera("HL_PAN3")?.guidance?.topics).toContain("rtsp");
    expect(camera("HL_PAN3")?.guidance?.topics).not.toContain("sync_time");
    for (const model of ["WYZE_CAKP2JFUS", "HL_CAM4"]) {
      expect(camera(model)?.guidance?.doorbell).toBeUndefined();
    }
    const topics = ["firmware_updates", "sharing", "reset_services"];
    expect(camera("WYZEDB3")?.guidance).toEqual({ app: "Wyze app", topics, doorbell: ["calls", "quick_responses"] });
    expect(camera("HL_DB2")?.guidance).toEqual({ app: "Wyze app", topics, doorbell: ["calls"] });
    expect(camera("unknown")?.guidance).toBeUndefined();
  });

  it("maps every invented camera model, keeps non-cameras out, and marks unsupported models", async () => {
    const { ctx } = await signedIn();
    const cams = await listCameras(ctx);
    const want = EXPECTATIONS.filter((e) => e.camera);
    expect(cams.map((c) => c.id).sort()).toEqual(want.map((e) => idOf(e.mac)).sort());
    expect(cams.some((c) => c.name === "Lamp" || c.name === "Back door lock")).toBe(false);
    for (const e of want) {
      const cam = cams.find((c) => c.id === idOf(e.mac));
      const d = DEVICES.find((x) => x.mac === e.mac);
      expect(cam, e.mac).toBeDefined();
      expect(cam?.model).toBe(d?.product_model);
      expect(cam?.modelName).not.toBe(d?.product_model);
      expect(cam?.name).toBe(d?.nickname);
      expect(cam?.brand).toBe("wyze");
      expect(cam?.firmware).toBe(d?.firmware_ver);
      if (e.supported) {
        expect(cam?.capabilities.slice(0, 3)).toEqual(["quality", "stream_path", "snapshot"]);
        // WebRTC is offered beside TUTK for the models the path capture shows answering get-streams (models.ts).
        expect(cam?.path).toEqual({ preferred: "tutk", override: null, offered: ["HL_CAM4", "WYZE_CAKP2JFUS"].includes(d?.product_model ?? "") ? ["tutk", "webrtc"] : ["tutk"] });
      } else {
        expect(cam?.capabilities).toEqual(["snapshot"]);
        expect(cam?.path.preferred).toBeNull();
      }
    }
    const byName = Object.fromEntries(cams.map((c) => [c.name, c]));
    expect(byName.Garage).toMatchObject({ online: false, on: true });
    expect(byName.Office).toMatchObject({ online: true, on: false });
    expect(byName.Hallway).toMatchObject({ online: true, on: true, lanIp: "192.0.2.13", modelName: "Cam v4", signalDbm: null });
    expect(byName.Hallway?.thumbnailAt).toMatch(/^2026-11-01T/);
    expect(byName.Gate?.modelName).toBe("Video Doorbell Pro");
  });

  it("stores connection details only in the secrets section, never in a Camera", async () => {
    const { ctx, secrets } = await signedIn();
    const cams = await listCameras(ctx);
    const stored = secrets.data?.cameras as Record<string, WyzeConnection>;
    expect(Object.keys(stored).sort()).toEqual(cams.map((c) => c.id).sort());
    expect(stored[idOf("02AA00000003")]).toEqual({ mac: "02AA00000003", model: "HL_CAM4", ip: "192.0.2.13", p2pId: DEVICES[2]?.device_params.p2p_id, enr: DEVICES[2]?.enr, dtls: true });
    expect(stored[idOf("02AA00000004")]?.dtls).toBe(false);
    // Nursery: the list lacks its p2p details.
    expect(stored[idOf("02AA00000007")]).toMatchObject({ p2pId: null, enr: null });
    const text = JSON.stringify(cams);
    for (const k of deviceKeys()) expect(text).not.toContain(k);
    expect(text).not.toMatch(/enr|p2p|uid=|wyze:\/\//i);
  });

  it("keeps details get_iotc_info found across lists, and drops cameras no longer listed", async () => {
    const { ctx, secrets } = await signedIn();
    await listSources(ctx);
    const nursery = idOf("02AA00000007");
    const filled = (secrets.data?.cameras as Record<string, WyzeConnection>)[nursery];
    expect(filled?.enr).toBeTruthy();
    expect(filled?.iotcAt).toBe(now);

    // Front porch stops being a camera in the list (as if removed from the account).
    const porch = wyze.devicesOf(PLAIN.email).find((d) => d.mac === "02AA00000001");
    if (porch) Object.assign(porch, { product_type: "Plug", product_model: "WLPP1CFH" });
    await listCameras(ctx);
    const after = secrets.data?.cameras as Record<string, WyzeConnection>;
    expect(after[nursery]).toEqual(filled);
    expect(after[idOf("02AA00000001")]).toBeUndefined();
  });

  it("answers an empty list for an account without devices", async () => {
    const { ctx, secrets } = await signedIn(EMPTY);
    expect(await listCameras(ctx)).toEqual([]);
    expect(secrets.data?.cameras).toEqual({});
  });

  it("reads one request per list, through the backend too", async () => {
    const { secrets } = await signedIn();
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    const before = wyze.count(PATHS.objectList);
    expect((await backend.cameras()).length).toBe(EXPECTATIONS.filter((e) => e.camera).length);
    expect(wyze.count(PATHS.objectList) - before).toBe(1);
    expect(wyze.count(PATHS.iotcInfo)).toBe(0);
  });

  it("skips devices without a MAC or model, and reads values defensively", () => {
    expect(toCamera({ product_type: "Camera", product_model: "HL_CAM4" }, ID_KEY)).toBeNull();
    expect(toCamera({ mac: "02aa-00-00-00-99", product_type: "Camera", product_model: "HL_CAM4", device_params: null }, ID_KEY)).toMatchObject({
      id: idOf("02AA00000099"),
      name: "Cam v4",
      online: false,
      on: true,
      lanIp: null,
      thumbnailAt: null,
    });
  });
});

/** Every MAC the fake lists, in the shapes a leak could take. */
const macs = (): string[] => DEVICES.flatMap((d) => [d.mac, d.mac.toLowerCase(), d.mac.match(/../g)?.join(":") ?? d.mac]);

describe("Wyze camera ids", () => {
  it("are opaque: stable across restarts, never the MAC, and different on another install", async () => {
    const { secrets } = await signedIn();
    delete secrets.data?.idKey;
    const first = await listCameras(createWyzeContext({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] }));
    expect(secrets.data?.idKey).toMatch(/^[0-9a-f]{64}$/);
    const ids = first.map((c) => c.id);
    for (const id of ids) expect(isOpaqueId(id), id).toBe(true);
    // A restart: a new context on the same stored section.
    const again = await listCameras(createWyzeContext({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] }));
    expect(again.map((c) => c.id)).toEqual(ids);
    // Another install (its own key) gets other ids for the same cameras.
    const other = await signedIn();
    delete other.secrets.data?.idKey;
    const theirs = (await listCameras(other.ctx)).map((c) => c.id);
    expect(theirs).toHaveLength(ids.length);
    for (const id of theirs) expect(ids).not.toContain(id);
    // Never the MAC, nor the M3 id.
    for (const d of DEVICES) expect(ids).not.toContain(legacyCameraId(d.mac));
    const text = JSON.stringify([ids, theirs]);
    for (const m of macs()) expect(text).not.toContain(m);
  });

  it("make one key when two first reads run at once", async () => {
    const { secrets, ctx } = await signedIn();
    delete secrets.data?.idKey;
    const [a, b] = await Promise.all([idKeyOf(ctx), idKeyOf(ctx)]);
    expect(a).toBe(b);
    expect(secrets.data?.idKey).toBe(a);
    expect((await listCameras(ctx)).map((c) => c.id)).toContain(cameraId("02AA00000001", a));
  });

  it("move stored connection details to the new ids, and a source read on M3 ids reads the list first", async () => {
    const { secrets } = await signedIn();
    const porch = "02AA00000001";
    secrets.data = { ...secrets.data, cameras: { [legacyCameraId(porch)]: { mac: porch, model: "WYZE_CAKP2JFUS", ip: "192.0.2.11", p2pId: "OLDP2P", enr: "OLDENR", dtls: true } } };
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    const before = wyze.count(PATHS.objectList);
    const sources = await backend.sources();
    expect(wyze.count(PATHS.objectList) - before).toBe(1);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every((s) => isOpaqueId(s.camera))).toBe(true);
    expect(Object.keys(secrets.data?.cameras as object).every(isOpaqueId)).toBe(true);
  });

  it("keep their key across a sign-out, so a new sign-in lists the same ids", async () => {
    const { secrets } = await signedIn();
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    const ids = (await backend.cameras()).map((c) => c.id);
    await backend.logout();
    expect(secrets.data).toEqual({ idKey: ID_KEY });
    await backend.login({ email: PLAIN.email, password: PLAIN.password, keyId: PLAIN.keyId, apiKey: PLAIN.apiKey });
    expect((await backend.cameras()).map((c) => c.id)).toEqual(ids);
  });

  it("move saved quality, path, name, group, order and hidden from the M3 id to the new one, once", async () => {
    const { secrets } = await signedIn();
    const porch = "02AA00000001";
    const hallway = "02AA00000003";
    const prefs = { quality: "sd", path: "tutk", name: "Steps", group: "Outside", order: 2, hidden: false } as const;
    const settings = memorySettings({ groups: ["Outside"], cameras: { [legacyCameraId(porch)]: prefs, [legacyCameraId(hallway)]: { order: 1 }, "demo:cam1": { order: 0 } } });
    // Connection details stored by M3 under the old ids.
    secrets.data = { ...secrets.data, cameras: { [legacyCameraId(porch)]: { mac: porch, model: "WYZE_CAKP2JFUS", ip: "192.0.2.11", p2pId: "OLDP2P", enr: "OLDENR", dtls: true, iotcAt: now } } };
    const backend = createWyzeBackend({ secrets, settings, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });

    // The first camera list after the upgrade already shows the moved name, group and order on the new id.
    const engine = createEngine({ backends: [{ ...backend, status: async () => ({ ...(await backend.status()), signedIn: true }) }], settings });
    const list = await engine.execute<{ id: string; displayName: string; group: string | null; order: number | null }[]>("camera.list", { group: "outside" });
    expect(list.ok && list.result.map((c) => c.id)).toEqual([idOf(porch)]);
    expect(list.ok && list.result[0]).toMatchObject({ displayName: "Steps", group: "Outside", order: 2 });
    expect((await settings.get()).cameras).toEqual({ [idOf(porch)]: prefs, [idOf(hallway)]: { order: 1 }, "demo:cam1": { order: 0 } });
    expect(Object.keys(secrets.data?.cameras as object).every(isOpaqueId)).toBe(true);
    expect((secrets.data?.cameras as Record<string, WyzeConnection>)[idOf(porch)]?.p2pId).toBe(DEVICES[0]?.device_params.p2p_id);

    // Once: a later change under the new id is not overwritten by another list.
    await settings.update({ cameras: { ...(await settings.get()).cameras, [idOf(porch)]: { ...prefs, quality: "hd" } } });
    await backend.cameras();
    expect((await settings.get()).cameras[idOf(porch)]?.quality).toBe("hd");
  });

  it("move no prefs while the id key is not kept in a real keychain", async () => {
    const { secrets } = await signedIn();
    delete secrets.data?.idKey;
    const porch = "02AA00000001";
    const settings = memorySettings({ cameras: { [legacyCameraId(porch)]: { name: "Steps" } } });
    // No keychain: the key lives in memory only, so the next start makes another.
    secrets.storage = async () => "memory";
    const ctx = createWyzeContext({ secrets, settings, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    await listCameras(ctx);
    expect((await settings.get()).cameras).toEqual({ [legacyCameraId(porch)]: { name: "Steps" } });
    // A keychain that did not keep the key: still nothing moved.
    secrets.storage = async () => "keychain";
    const load = secrets.load;
    secrets.load = async () => ({ ...(await load()), idKey: "lost" });
    await listCameras(ctx);
    expect(Object.keys((await settings.get()).cameras)).toEqual([legacyCameraId(porch)]);
    // Kept: the move happens.
    secrets.load = load;
    await listCameras(ctx);
    const key = secrets.data?.idKey as string;
    expect((await settings.get()).cameras).toEqual({ [cameraId(porch, key)]: { name: "Steps" } });
  });

  it("leave no MAC in any camera.* or stream.status result", async () => {
    const { secrets } = await signedIn();
    const backend = createWyzeBackend({ secrets, settings: memorySettings(), hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
    const engine = createEngine({ backends: [{ ...backend, status: async () => ({ ...(await backend.status()), signedIn: true }) }] });
    const list = await engine.execute<{ id: string }[]>("camera.list");
    expect(list.ok).toBe(true);
    const first = list.ok ? list.result[0]?.id : undefined;
    const results = [
      list,
      await engine.execute("camera.get", { camera: first }),
      await engine.execute("camera.import"),
      await engine.execute("stream.status"),
    ];
    for (const r of results) expect(r.ok).toBe(true);
    const text = JSON.stringify(results);
    for (const m of macs()) expect(text).not.toContain(m);
  });
});
