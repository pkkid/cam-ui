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
import { cameraId, listCameras, toCamera, type WyzeConnection } from "./cameras";
import { hashPassword, WyzeClient } from "./client";
import { listSources } from "./sources";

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
  secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } };
  return { secrets, ctx: createWyzeContext({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] }) };
}

/** Every key-like value the fake knows for its devices. */
function deviceKeys(): string[] {
  return DEVICES.flatMap((d) => (d.product_type === "Camera" ? [iotcInfo(d).p2p_id, iotcInfo(d).enr, d.device_params.p2p_id, d.enr] : [])).filter((v): v is string => !!v);
}

describe("Wyze cameras", () => {
  it("maps every invented camera model, keeps non-cameras out, and marks unsupported models", async () => {
    const { ctx } = await signedIn();
    const cams = await listCameras(ctx);
    const want = EXPECTATIONS.filter((e) => e.camera);
    expect(cams.map((c) => c.id).sort()).toEqual(want.map((e) => cameraId(e.mac)).sort());
    expect(cams.some((c) => c.name === "Lamp" || c.name === "Back door lock")).toBe(false);
    for (const e of want) {
      const cam = cams.find((c) => c.id === cameraId(e.mac));
      const d = DEVICES.find((x) => x.mac === e.mac);
      expect(cam, e.mac).toBeDefined();
      expect(cam?.model).toBe(d?.product_model);
      expect(cam?.modelName).not.toBe(d?.product_model);
      expect(cam?.name).toBe(d?.nickname);
      expect(cam?.brand).toBe("wyze");
      expect(cam?.firmware).toBe(d?.firmware_ver);
      if (e.supported) {
        expect(cam?.capabilities).toEqual(["quality", "stream_path"]);
        expect(cam?.path).toEqual({ preferred: "tutk", override: null, offered: ["tutk"] });
      } else {
        expect(cam?.capabilities).toEqual([]);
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
    expect(stored[cameraId("02AA00000003")]).toEqual({ mac: "02AA00000003", model: "HL_CAM4", ip: "192.0.2.13", p2pId: DEVICES[2]?.device_params.p2p_id, enr: DEVICES[2]?.enr, dtls: true });
    expect(stored[cameraId("02AA00000004")]?.dtls).toBe(false);
    // Nursery: the list lacks its p2p details.
    expect(stored[cameraId("02AA00000007")]).toMatchObject({ p2pId: null, enr: null });
    const text = JSON.stringify(cams);
    for (const k of deviceKeys()) expect(text).not.toContain(k);
    expect(text).not.toMatch(/enr|p2p|uid=|wyze:\/\//i);
  });

  it("keeps details get_iotc_info found across lists, and drops cameras no longer listed", async () => {
    const { ctx, secrets } = await signedIn();
    await listSources(ctx);
    const nursery = cameraId("02AA00000007");
    const filled = (secrets.data?.cameras as Record<string, WyzeConnection>)[nursery];
    expect(filled?.enr).toBeTruthy();
    expect(filled?.iotcAt).toBe(now);

    // Front porch stops being a camera in the list (as if removed from the account).
    const porch = wyze.devicesOf(PLAIN.email).find((d) => d.mac === "02AA00000001");
    if (porch) Object.assign(porch, { product_type: "Plug", product_model: "WLPP1CFH" });
    await listCameras(ctx);
    const after = secrets.data?.cameras as Record<string, WyzeConnection>;
    expect(after[nursery]).toEqual(filled);
    expect(after[cameraId("02AA00000001")]).toBeUndefined();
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
    expect(toCamera({ product_type: "Camera", product_model: "HL_CAM4" })).toBeNull();
    expect(toCamera({ mac: "02aa-00-00-00-99", product_type: "Camera", product_model: "HL_CAM4", device_params: null })).toMatchObject({
      id: "wyze:02AA00000099",
      name: "Cam v4",
      online: false,
      on: true,
      lanIp: null,
      thumbnailAt: null,
    });
  });
});
