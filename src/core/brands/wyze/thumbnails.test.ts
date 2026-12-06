import { afterEach, describe, expect, it } from "vitest";
import { DEVICES, EXPECTATIONS, type FakeDevice, PLAIN } from "../../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { BrandSecrets } from "../../backend";
import { BackendError } from "../../errors";
import { createWyzeBackend, createWyzeContext } from "./backend";
import { cameraId, idKeyOf, OBJECT_LIST_PATH } from "./cameras";
import { hashPassword, WyzeClient } from "./client";
import { imageInfo, MAX_THUMBNAIL_BYTES, wyzeThumbnail } from "./thumbnails";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const clock = () => NOW;
const THUMB_HOST = "fake-wyze.invalid";

/** An invented JPEG header: SOI, an APP0 stub, then SOF0 with height 360 and width 640. Never a camera's picture. */
const FAKE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x68, 0x02, 0x80, 0x03, 0x01, 0x22, 0x00, 0xff, 0xd9]);

let wyze: FakeWyze | null = null;
afterEach(async () => {
  await wyze?.close();
  wyze = null;
});

type ThumbAnswer = { status?: number; body?: Uint8Array; headers?: Record<string, string> };

/**
 * A signed-in Wyze context on the fake, with a fetch that answers the
 * fake's thumbnail URLs itself (the fake's list points them at a host that
 * does not exist) and passes everything else to the fake server.
 */
async function signedIn(opts: { devices?: FakeDevice[]; thumb?: (url: URL) => ThumbAnswer } = {}) {
  wyze = await startFakeWyze({ clock, ...(opts.devices ? { devices: opts.devices } : {}) });
  const c = new WyzeClient({ hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
    apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
  });
  let data: Record<string, unknown> | null = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } };
  const secrets: BrandSecrets = {
    load: async () => data,
    save: async (d) => ((data = structuredClone(d)), "keychain"),
    clear: async () => void (data = null),
    storage: async () => "keychain",
  };
  const fetched: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== THUMB_HOST) return globalThis.fetch(input, init);
    fetched.push(url.href);
    const a = opts.thumb?.(url) ?? {};
    return new Response(new Uint8Array(a.body ?? FAKE_JPEG), { status: a.status ?? 200, headers: { "Content-Type": "image/jpeg", ...a.headers } });
  }) as typeof fetch;
  const deps = { secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0], fetch: fetchFn };
  const ctx = createWyzeContext(deps);
  // The install's id key, made before the backend first reads the section.
  const idKey = await idKeyOf(ctx);
  const id = (mac: string) => cameraId(mac, idKey);
  return { ctx, backend: createWyzeBackend(deps), fetched, wyze, id, firstId: id(first.mac) };
}

const supported = DEVICES.filter((d) => EXPECTATIONS.find((e) => e.mac === d.mac)?.supported && PLAIN.devices.includes(d.mac));
const first = supported[0] as FakeDevice;
const firstTs = (first.device_params.camera_thumbnails as { thumbnails_ts: number }).thumbnails_ts;

describe("Wyze thumbnails", () => {
  it("fetches the camera's latest thumbnail from the device list, dated by thumbnails_ts", async () => {
    const { backend, fetched, wyze: fake, firstId } = await signedIn();
    const before = fake.count(OBJECT_LIST_PATH);
    const pic = await backend.thumbnail?.(firstId);
    expect(pic).toEqual({ data: FAKE_JPEG, mimeType: "image/jpeg", takenAt: firstTs, width: 640, height: 360 });
    // One list read (the URL is short-lived, so it is read fresh) and one picture.
    expect(fake.count(OBJECT_LIST_PATH)).toBe(before + 1);
    expect(fetched).toHaveLength(1);
  });

  it("lists snapshot for supported models and the backend has thumbnail behind it", async () => {
    const { backend, firstId } = await signedIn();
    expect(backend.capabilities).toContain("snapshot");
    const cams = await backend.cameras();
    expect(cams.find((c) => c.id === firstId)?.capabilities).toContain("snapshot");
    expect(typeof backend.thumbnail).toBe("function");
  });

  it("gives a model it cannot stream its cloud thumbnail too", async () => {
    const unsupported = DEVICES.find((d) => EXPECTATIONS.find((e) => e.mac === d.mac && e.camera && !e.supported) && PLAIN.devices.includes(d.mac)) as FakeDevice;
    const { backend, id } = await signedIn();
    const cam = (await backend.cameras()).find((c) => c.id === id(unsupported.mac));
    expect(cam?.capabilities).toEqual(["snapshot"]);
    expect((await backend.thumbnail?.(id(unsupported.mac)))?.mimeType).toBe("image/jpeg");
  });

  it("answers null for a camera with no thumbnail, an http URL or an unknown camera, without fetching", async () => {
    const devices = DEVICES.map((d) => structuredClone(d)) as FakeDevice[];
    const a = devices.find((d) => d.mac === first.mac) as FakeDevice;
    a.device_params.camera_thumbnails = { thumbnails_ts: 0, thumbnails_url: "" };
    const second = supported[1] as FakeDevice;
    const b = devices.find((d) => d.mac === second.mac) as FakeDevice;
    b.device_params.camera_thumbnails = { thumbnails_ts: firstTs, thumbnails_url: `http://${THUMB_HOST}/thumb/x.jpg` };
    const { ctx, fetched, firstId, id } = await signedIn({ devices });
    expect(await wyzeThumbnail(ctx, firstId)).toBeNull();
    expect(await wyzeThumbnail(ctx, id(second.mac))).toBeNull();
    expect(await wyzeThumbnail(ctx, "wyze:0000000000")).toBeNull();
    expect(fetched).toEqual([]);
  });

  it("refuses an answer that is not a picture, too large or an HTTP error, never naming the URL", async () => {
    for (const answer of [{ body: new TextEncoder().encode("<html>") }, { status: 403 }, { headers: { "Content-Length": String(MAX_THUMBNAIL_BYTES + 1) } }] as ThumbAnswer[]) {
      const { ctx, wyze: fake, firstId } = await signedIn({ thumb: () => answer });
      const err = await wyzeThumbnail(ctx, firstId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BackendError);
      expect((err as BackendError).code).toBe("brand_error");
      expect((err as Error).message).not.toContain(THUMB_HOST);
      expect(JSON.stringify((err as BackendError).detail ?? {})).not.toContain(THUMB_HOST);
      await fake.close();
      wyze = null;
    }
  });

  it("reads the size from PNG and JPEG headers", () => {
    expect(imageInfo(FAKE_JPEG)).toEqual({ mimeType: "image/jpeg", width: 640, height: 360 });
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(png.buffer).setUint32(16, 320);
    new DataView(png.buffer).setUint32(20, 180);
    expect(imageInfo(png)).toEqual({ mimeType: "image/png", width: 320, height: 180 });
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toEqual({ mimeType: "image/jpeg", width: null, height: null });
    expect(imageInfo(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});
