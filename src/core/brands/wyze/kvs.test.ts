/**
 * Wyze's WebRTC sources: `get-streams` against the fake, mapped to `kvs:`
 * sources streamd takes. Every value here is invented; anything shaped like
 * a credential is built at run time.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEVICES, PLAIN } from "../../../../test/fake-wyze/fixtures";
import { FAKE_CODES, FAKE_STREAM_TTL_SEC, type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { BrandSecrets } from "../../backend";
import { kvsExpiry } from "../../session";
import { createWyzeBackend } from "./backend";
import { cameraId } from "./cameras";
import { hashPassword, type RequestLogEntry, WyzeClient } from "./client";
import { amzDate, EXPIRY_MARGIN_MS, KVS_MESSAGES, GET_STREAMS_PATH, kvsFromAnswer, kvsSourceUrl, MAX_ICE, signalingUrlOk, urlExpiry } from "./kvs";
import { RateLimiter } from "./limiter";
import { modelCapabilities, WYZE_MODELS } from "./models";

const ID_KEY = "11".repeat(32);
const idOf = (mac: string) => cameraId(mac, ID_KEY);
const HALLWAY = "02AA00000003"; // HL_CAM4
const KITCHEN = "02AA00000002"; // WYZE_CAKP2JFUS
const GARAGE = "02AA0000000B"; // WYZE_CAKP2JFUS, offline
const DEN = "02AA00000004"; // WYZEC1-JZ: TUTK only

let wyze: FakeWyze;
let now: number;
const clock = () => now;

beforeEach(async () => {
  now = Date.UTC(2026, 11, 10, 18, 30, 0);
  wyze = await startFakeWyze({ clock });
});
afterEach(async () => {
  await wyze.close();
});

function memory(): BrandSecrets & { data: Record<string, unknown> | null } {
  const s = {
    data: null as Record<string, unknown> | null,
    load: async () => s.data,
    save: async (d: Record<string, unknown>) => {
      s.data = structuredClone(d);
      return "keychain" as const;
    },
    clear: async () => {
      s.data = null;
    },
    storage: async () => "keychain" as const,
  };
  return s;
}

async function backend(extra: { limiter?: RateLimiter } = {}) {
  const c = new WyzeClient({ hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
    apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
  });
  const secrets = memory();
  secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: ID_KEY };
  const logs: RequestLogEntry[] = [];
  const b = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0], onLog: (e) => logs.push(e), ...extra });
  await b.cameras();
  return { b, logs };
}

const parsed = (url: string) => JSON.parse(url.slice("kvs:".length)) as { url: string; clientId: string; ice: { urls: string[]; username?: string; credential?: string }[]; expires: string };

/** A signaling URL with the captured query keys and invented values. */
function signalingUrl(host: string, over: Record<string, string> = {}): string {
  const q = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-ChannelARN": "arn:aws:kinesisvideo:us-west-2:000000000000:channel/invented/1",
    "X-Amz-ClientId": "invented-viewer",
    "X-Amz-Credential": `${["AS", "IA"].join("")}${"X".repeat(16)}/20261210/us-west-2/kinesisvideo/aws4_request`,
    "X-Amz-Date": "20261210T183000Z",
    "X-Amz-Expires": "1800",
    "X-Amz-Security-Token": "invented-token",
    "X-Amz-SignedHeaders": "host",
    "X-Amz-Signature": "ab".repeat(32),
    ...over,
  });
  return `${host}/?${q.toString()}`;
}

const answer = (mac: string, url: string, property: Record<string, number> = { "iot-device::iot-state": 1, "iot-device::iot-power": 1 }) => [
  {
    property,
    device_id: mac,
    provider: "webrtc",
    params: {
      signaling_url: url,
      auth_token: "invented",
      ice_servers: [
        { url: "turn:192.0.2.1:3478?transport=udp", username: "u", credential: "c" },
        { url: "stun:192.0.2.1:3478", username: "", credential: "" },
        { url: "https://not-ice.invalid/", username: "", credential: "" },
      ],
    },
  },
];

describe("Wyze get-streams mapping", () => {
  const AWS = "wss://v-1234abcd.kinesisvideo.us-west-2.amazonaws.com";

  it("maps the captured shape to a kvs: source: the URL's client id, its own expiry less the margin, ICE as urls lists", () => {
    const url = signalingUrl(AWS);
    const k = kvsFromAnswer(answer("02aa00000003", url), "02AA00000003", false);
    expect(k.url).toBe(url);
    expect(k.clientId).toBe("invented-viewer");
    expect(k.expiresAt).toBe(Date.UTC(2026, 11, 10, 18, 30, 0) + 1800_000 - EXPIRY_MARGIN_MS);
    expect(k.expires).toBe("2026-12-10T18:59:00.000Z");
    expect(k.ice).toEqual([{ urls: ["turn:192.0.2.1:3478?transport=udp"], username: "u", credential: "c" }, { urls: ["stun:192.0.2.1:3478"] }]);
    const src = kvsSourceUrl(k);
    expect(Object.keys(parsed(src)).sort()).toEqual(["clientId", "expires", "ice", "url"]);
    // The engine reads the same expiry back.
    expect(kvsExpiry(src)).toBe(k.expiresAt);
  });

  it("takes only AWS Kinesis signaling hosts over wss, and loopback literals only for a fake", () => {
    const ok = (u: string, loop = false) => signalingUrlOk(new URL(u), loop);
    expect(ok(AWS + "/")).toBe(true);
    expect(ok("ws://v-1.kinesisvideo.us-west-2.amazonaws.com/")).toBe(false);
    expect(ok("wss://kinesisvideo.evil.invalid/")).toBe(false);
    expect(ok("wss://amazonaws.com.evil.invalid/")).toBe(false);
    // streamd's pattern: kinesisvideo, then exactly one region label.
    expect(ok("wss://kinesisvideo.a.b.amazonaws.com/")).toBe(false);
    expect(ok("wss://v_1.kinesisvideo.us-west-2.amazonaws.com/")).toBe(false);
    expect(ok("wss://user:pw@v-1.kinesisvideo.us-west-2.amazonaws.com/")).toBe(false);
    expect(ok("wss://v-1.kinesisvideo.us-west-2.amazonaws.com/#x")).toBe(false);
    expect(ok("ws://127.0.0.1:9/")).toBe(false);
    expect(ok("ws://127.0.0.1:9/", true)).toBe(true);
    expect(ok("ws://[::1]:9/", true)).toBe(true);
    expect(ok("ws://localhost:9/", true)).toBe(false);
    expect(ok("ws://192.0.2.1:9/", true)).toBe(false);
  });

  it("refuses an answer without the camera, a URL, a client id or an expiry, as brand_error with no secret in it", () => {
    const refused = (data: unknown) => {
      try {
        kvsFromAnswer(data, "02AA00000003", false);
      } catch (err) {
        expect(String((err as Error).message)).not.toMatch(/amazonaws|invented|X-Amz/);
        return (err as { code: string }).code;
      }
      return "accepted";
    };
    expect(refused([])).toBe("brand_error");
    expect(refused(null)).toBe("brand_error");
    expect(refused(answer("02AA00000009", signalingUrl(AWS)))).toBe("brand_error");
    // Two ids with no hex digits never match each other.
    expect(() => kvsFromAnswer(answer("", signalingUrl(AWS)), "", false)).toThrow(KVS_MESSAGES.missing);
    expect(refused(answer("02AA00000003", ""))).toBe("brand_error");
    expect(refused(answer("02AA00000003", "not a url"))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl("wss://signal.invalid")))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl(AWS, { "X-Amz-ClientId": "" })))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl(AWS, { "X-Amz-ClientId": "has space" })))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl(AWS, { "X-Amz-Date": "yesterday" })))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl(AWS, { "X-Amz-Expires": "" })))).toBe("brand_error");
    expect(refused(answer("02AA00000003", signalingUrl(AWS), { "iot-device::iot-state": 0, "iot-device::iot-power": 1 }))).toBe("camera_offline");
    expect(refused(answer("02AA00000003", signalingUrl(AWS), { "iot-device::iot-state": 1, "iot-device::iot-power": 0 }))).toBe("camera_offline");
    // No IoT state at all says nothing: the URL decides.
    expect(refused(answer("02AA00000003", signalingUrl(AWS), {}))).toBe("accepted");
  });

  it("keeps at most MAX_ICE servers and reads the AWS date", () => {
    const many = answer("02AA00000003", signalingUrl(AWS));
    (many[0] as { params: { ice_servers: unknown[] } }).params.ice_servers = Array.from({ length: 12 }, (_, i) => ({ url: `stun:192.0.2.${i}:3478`, username: "", credential: "" }));
    expect(kvsFromAnswer(many, "02AA00000003", false).ice).toHaveLength(MAX_ICE);
    expect(amzDate("20261210T183000Z")).toBe(Date.UTC(2026, 11, 10, 18, 30, 0));
    expect(amzDate("2026-12-10T18:30:00Z")).toBeNull();
    expect(urlExpiry(new URL(signalingUrl(AWS, { "X-Amz-Expires": "60" })))).toBe(Date.UTC(2026, 11, 10, 18, 31, 0));
  });
});

describe("Wyze streamSource against the fake", () => {
  it("offers webrtc beside tutk only for the models the path capture shows answering", () => {
    const both = Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).path.offered?.includes("webrtc"));
    expect(both.sort()).toEqual(["HL_CAM4", "WYZE_CAKP2JFUS"]);
    for (const m of both) expect(modelCapabilities(m).path).toEqual({ preferred: "tutk", override: null, offered: ["tutk", "webrtc"] });
    // Gwell models stay unsupported.
    for (const m of ["HL_PAN4", "GW_GC1", "GW_BE1"]) expect(modelCapabilities(m).path.offered, m).toEqual([]);
  });

  it("asks get-streams signed on app-core with the capture's body and answers a kvs: source on the webrtc path", async () => {
    const { b } = await backend();
    const src = await b.streamSource?.(idOf(HALLWAY), "webrtc");
    expect(src).toMatchObject({ camera: idOf(HALLWAY), path: "webrtc" });
    const k = parsed(src?.url ?? "");
    const u = new URL(k.url);
    expect(u.protocol).toBe("ws:");
    expect(u.hostname).toBe("127.0.0.1");
    expect(k.clientId).toBe(u.searchParams.get("X-Amz-ClientId"));
    expect(Date.parse(k.expires)).toBe(now + FAKE_STREAM_TTL_SEC * 1000 - EXPIRY_MARGIN_MS);
    expect(k.ice.map((s) => s.urls[0]?.split(":")[0])).toEqual(["turn", "turn", "stun", "stun", "stun"]);
    expect(k.ice.filter((s) => s.urls[0]?.startsWith("stun:")).every((s) => !("username" in s) && !("credential" in s))).toBe(true);
    const req = wyze.requests.filter((r) => r.path === GET_STREAMS_PATH);
    expect(req).toHaveLength(1);
    expect(req[0]?.headers.signature2).toMatch(/^[0-9a-f]{32}$/);
    expect(req[0]?.body).toMatchObject({ device_list: [{ device_id: HALLWAY, device_model: "HL_CAM4", provider: "webrtc", parameters: { use_trickle: true } }] });
    // A fresh answer every time it is asked: nothing is cached.
    const again = await b.streamSource?.(idOf(HALLWAY), "webrtc");
    expect(wyze.count(PATHS.getStreams)).toBe(2);
    expect(again?.url).not.toBe(src?.url);
  });

  it("shares one request between callers for the same camera while it is in flight", async () => {
    const { b } = await backend();
    const [one, two] = await Promise.all([b.streamSource?.(idOf(KITCHEN), "webrtc"), b.streamSource?.(idOf(KITCHEN), "webrtc")]);
    expect(one?.url).toBe(two?.url);
    expect(wyze.count(PATHS.getStreams)).toBe(1);
    await Promise.all([b.streamSource?.(idOf(KITCHEN), "webrtc"), b.streamSource?.(idOf(HALLWAY), "webrtc")]);
    expect(wyze.count(PATHS.getStreams)).toBe(3);
  });

  it("answers camera_offline for a camera Wyze reports offline, and for one turned off", async () => {
    const { b } = await backend();
    await expect(b.streamSource?.(idOf(GARAGE), "webrtc")).rejects.toMatchObject({ code: "camera_offline", message: "Wyze reports this camera offline." });
    const kitchen = wyze.devicesOf(PLAIN.email).find((d) => d.mac === KITCHEN);
    if (kitchen) kitchen.device_params.power_switch = 2;
    await expect(b.streamSource?.(idOf(KITCHEN), "webrtc")).rejects.toMatchObject({ code: "camera_offline", message: "This camera is turned off." });
  });

  it("answers brand_error when Wyze refuses, and the next call asks again", async () => {
    const { b } = await backend();
    wyze.refuseNext({ code: FAKE_CODES.device, path: PATHS.getStreams });
    await expect(b.streamSource?.(idOf(HALLWAY), "webrtc")).rejects.toMatchObject({ code: "brand_error" });
    wyze.refuseNext({ code: "9999", path: PATHS.getStreams });
    await expect(b.streamSource?.(idOf(HALLWAY), "webrtc")).rejects.toMatchObject({ code: "brand_error", message: "Wyze refused the request (code 9999)." });
    await expect(b.streamSource?.(idOf(HALLWAY), "webrtc")).resolves.toMatchObject({ path: "webrtc" });
    expect(wyze.count(PATHS.getStreams)).toBe(3);
  });

  it("asks once more when an answer has already expired, and gives up after a second", async () => {
    const { b } = await backend();
    // 90 s of life, less the margin, is inside the engine's near-expiry window: asked again.
    wyze.streamTtlSec.push(90);
    const src = await b.streamSource?.(idOf(HALLWAY), "webrtc");
    expect(wyze.count(PATHS.getStreams)).toBe(2);
    expect(Date.parse(parsed(src?.url ?? "").expires)).toBeGreaterThan(now);
    wyze.streamTtlSec.push(30, 30);
    await expect(b.streamSource?.(idOf(HALLWAY), "webrtc")).rejects.toMatchObject({ code: "brand_error", message: expect.stringContaining("clock") });
    expect(wyze.count(PATHS.getStreams)).toBe(4);
    // Later, once the first source has expired, the engine asks again and gets a new one.
    now += FAKE_STREAM_TTL_SEC * 1000;
    const later = await b.streamSource?.(idOf(HALLWAY), "webrtc");
    expect(Date.parse(parsed(later?.url ?? "").expires)).toBeGreaterThan(now);
    expect(wyze.count(PATHS.getStreams)).toBe(5);
  });

  it("stays inside the shared request budget: same limiter, and Wyze's pause stops every other request too", async () => {
    const limiter = new RateLimiter({ clock });
    const acquire = vi.spyOn(limiter, "acquire");
    const { b } = await backend({ limiter });
    const before = acquire.mock.calls.length;
    await b.streamSource?.(idOf(HALLWAY), "webrtc");
    expect(acquire.mock.calls.length).toBe(before + 1);
    wyze.rateLimit({ kind: "http", resetSec: 30, path: PATHS.getStreams });
    await expect(b.streamSource?.(idOf(HALLWAY), "webrtc")).rejects.toMatchObject({ code: "rate_limited" });
    const seen = wyze.requests.length;
    await expect(b.sources()).rejects.toMatchObject({ code: "rate_limited" });
    await expect(b.streamSource?.(idOf(KITCHEN), "webrtc")).rejects.toMatchObject({ code: "rate_limited" });
    expect(wyze.requests.length).toBe(seen);
  });

  it("answers null for a model without webrtc, an unknown camera or another path; tutk is the camera's wyze:// source", async () => {
    const { b } = await backend();
    await expect(b.streamSource?.(idOf(DEN), "webrtc")).resolves.toBeNull();
    await expect(b.streamSource?.("wyze:0000000000", "webrtc")).resolves.toBeNull();
    await expect(b.streamSource?.(idOf(HALLWAY), "relay")).resolves.toBeNull();
    const tutk = await b.streamSource?.(idOf(HALLWAY), "tutk");
    expect(tutk?.url).toMatch(/^wyze:\/\//);
    expect(wyze.count(PATHS.getStreams)).toBe(0);
  });

  it("needs a session", async () => {
    const signedOut = createWyzeBackend({ secrets: memory(), hosts: wyze.hosts, clock });
    await expect(signedOut.streamSource?.(idOf(HALLWAY), "webrtc")).rejects.toMatchObject({ code: "not_signed_in" });
  });

  it("refuses a loopback signaling URL when the client is not pointed at a fake", async () => {
    const { b: fake } = await backend();
    expect(await fake.streamSource?.(idOf(HALLWAY), "webrtc")).toBeTruthy();
    // The same fake behind https host names (as real Wyze is reached): its loopback URL is refused.
    const HOST = "https://wyze.example.invalid";
    const viaHttps = createWyzeBackend({
      secrets: memory(),
      hosts: { auth: HOST, app: HOST, appCore: HOST },
      clock,
      retryBackoffMs: [0, 0],
      fetch: (input, init) => fetch(String(input).replace(HOST, wyze.origin), init),
    });
    await viaHttps.login({ email: PLAIN.email, password: PLAIN.password, keyId: PLAIN.keyId, apiKey: PLAIN.apiKey });
    const hallway = (await viaHttps.cameras()).find((c) => c.name === "Hallway");
    await expect(viaHttps.streamSource?.(hallway?.id ?? "", "webrtc")).rejects.toMatchObject({ code: "brand_error", message: "Wyze sent WebRTC stream details Cam UI cannot use." });
  });

  it("puts no signaling URL, client id, ICE credential or token in any log, error or camera list", async () => {
    const { b, logs } = await backend();
    const errors: unknown[] = [];
    await b.streamSource?.(idOf(HALLWAY), "webrtc");
    await b.streamSource?.(idOf(GARAGE), "webrtc").catch((e: unknown) => errors.push(e));
    wyze.refuseNext({ code: "9999", path: PATHS.getStreams });
    await b.streamSource?.(idOf(KITCHEN), "webrtc").catch((e: unknown) => errors.push(e));
    wyze.streamTtlSec.push(1, 1);
    await b.streamSource?.(idOf(KITCHEN), "webrtc").catch((e: unknown) => errors.push(e));
    expect(errors).toHaveLength(3);
    const cameras = await b.cameras();
    const sources = await b.sources();
    const text = JSON.stringify([logs, errors.map((e) => ({ message: (e as Error).message, ...(e as object) })), cameras, sources]);
    const secrets = wyze.issued.filter((s) => s.length > 0);
    expect(secrets.length).toBeGreaterThan(5);
    for (const s of secrets) expect(text.includes(s), "a secret leaked").toBe(false);
    expect(text).not.toMatch(/X-Amz|kvs:|ws:\/\/|turn:|fake-viewer|fake-session/);
    expect(logs.filter((l) => l.path === GET_STREAMS_PATH).length).toBeGreaterThan(0);
  });
});

// Keep the fixtures honest: the captured models are in the fake.
it("the fake has an online camera of each captured model", () => {
  for (const m of ["HL_CAM4", "WYZE_CAKP2JFUS"]) expect(DEVICES.some((d) => d.product_model === m && d.conn_state === 1), m).toBe(true);
});
