/**
 * The capture script's redaction, run over invented Wyze responses with a
 * planted value in every field that must not survive, and over the fake
 * Wyze's responses. Nothing here reaches Wyze: the capture runs against an
 * in-memory transport or the loopback fake, and test/setup.ts blocks any
 * Wyze host besides. Every value below is invented.
 */
import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { signature as appSignature } from "../src/core/brands/wyze/signing";
import { DEVICES, type FakeAccount, iotcInfo, PLAIN, SMS, TOTP } from "../test/fake-wyze/fixtures";
import { type FakeWyze, startFakeWyze, wyzeHash } from "../test/fake-wyze/server";

// @ts-expect-error: plain .mjs script, no types.
import * as cap from "./wyze-capture.mjs";

const SCRIPT = resolve(__dirname, "wyze-capture.mjs");

/** Values that must never appear in any output file. */
const PLANTED = {
  email: "planted.owner@example.test",
  password: "PlantedPassw0rd!",
  keyId: "planted-keyid-7f3e2a91",
  apiKey: "PLANTEDapikeyQz81vXk2LmN0pRs7TuV9wYz",
  code: "482913",
  accessToken: "planted.access.eyJhbGciOiJIUzI1NiJ9.QUNDRVNT",
  refreshToken: "planted.refresh.eyJhbGciOiJIUzI1NiJ9.UkVGUkVTSA",
  userId: "planted-user-0a9b8c7d6e5f",
  smsSession: "planted-sms-session-33ab",
  smsSession2: "planted-sms-session-verify-91cd",
  totpAppId: "planted-totp-app-5150",
  nickname1: "Planted Front Porch",
  nickname2: "PlantedNursery",
  nickname3: "Planted Garage Bay",
  mac1: "D03F27A1B2C3",
  mac2: "2CAA8E0F1E2D",
  mac3: "7C78B2445566",
  ip1: "192.168.77.41",
  ip2: "10.9.8.77",
  p2p1: "PLNTD8ZXKQ4M7R2VW1EY",
  p2p2: "PLNTDQ9W3E5R7T1Y2U4I",
  enr1: "PlantedEnrKeyA1b2C3d4==",
  enr2: "PlantedEnrKeyZ9y8X7w6==",
  thumb: "https://planted-thumbs.example.test/abc/def.jpg?sig=PLANTEDSIG",
  ssid: "PlantedHomeWifi",
  timezone: "America/Planted_City",
  firmware: "4.36.99.9001",
  propString: "PlantedPropertyText",
  hashKey: "AB12CD34EF56AB78",
  gateway: "planted-gateway-parent-1234",
  msg: "Planted message for owner",
  authKey: "plantedAuthKeyQwErTy123",
  mfaName: "PlantedNurseryCam",
  mapKey: "PlantedKitchen",
  eventId: "plantedevent9f8e7d6c5b4a",
  fileId: "plantedfile1a2b3c4d5e6f",
  eventThumb: "https://planted-media.example.test/thumb/PLNTDTHUMB.jpg?Signature=PLANTEDSIG1&Expires=1764999999",
  eventClip: "https://planted-media.example.test/clip/PLNTDCLIP.mp4?Signature=PLANTEDSIG2&Expires=1764999999",
  eventTs: "1764912345678",
  eventTs2: "1764923456789",
};

/** The signature the stub expects: written here independently of the script. */
function expectedSignature(bodyText: string, token: string) {
  const key = createHash("md5").update(`${token}wyze_app_secret_key_132`).digest("hex");
  return createHmac("md5", key).update(bodyText).digest("hex");
}

function event(mac: string, value: string, tags: number[], ts: string) {
  return {
    event_id: PLANTED.eventId,
    device_mac: mac,
    device_model: "HL_CAM4",
    nickname: PLANTED.nickname1,
    event_ts: Number(ts),
    event_category: 1,
    event_value: value,
    event_params: { beginTime: Number(ts), endTime: Number(PLANTED.eventTs2), PlantedKitchen: 1 },
    tag_list: tags,
    read_state: 0,
    file_list: [
      { file_id: PLANTED.fileId, type: 1, status: 1, url: PLANTED.eventThumb, content_type: "image/jpeg", file_params: { size: 12345 } },
      { file_id: PLANTED.fileId, type: 2, status: 1, url: PLANTED.eventClip, content_type: "video/mp4", file_params: { size: 1234567 } },
    ],
  };
}

function device(n: 1 | 2 | 3, model: string, type: string) {
  const mac = PLANTED[`mac${n}` as const];
  return {
    mac,
    nickname: PLANTED[`nickname${n}` as const],
    product_model: model,
    product_type: type,
    firmware_ver: PLANTED.firmware,
    conn_state: 1,
    enr: n === 1 ? PLANTED.enr1 : PLANTED.enr2,
    parent_device_mac: n === 3 ? PLANTED.gateway : "",
    device_params: {
      ip: n === 1 ? PLANTED.ip1 : PLANTED.ip2,
      p2p_id: n === 1 ? PLANTED.p2p1 : PLANTED.p2p2,
      p2p_type: 4,
      dtls: 1,
      camera_thumbnails: { thumbnails_url: PLANTED.thumb, thumbnails_ts: 1764900000000 },
      timezone_city: PLANTED.timezone,
      ssid: PLANTED.ssid,
      power_switch: 1,
    },
  };
}

/** An in-memory Wyze: answers only the endpoints the script may call, and records every call. */
function fakeWyze({ mfa, nightVision = "2", v4NoList = false, failInfo = false }: { mfa: "none" | "totp" | "sms"; nightVision?: string; v4NoList?: boolean; failInfo?: boolean }) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string>; raw: string }[] = [];
  let logins = 0;
  const post = async (url: string, sent: Record<string, unknown> | string, headers: Record<string, string> = {}) => {
    const raw = typeof sent === "string" ? sent : JSON.stringify(sent);
    const body = typeof sent === "string" ? (JSON.parse(sent) as Record<string, unknown>) : sent;
    calls.push({ url, body, headers, raw });
    const u = new URL(url);
    if (u.pathname === "/app/v4/device/get_event_list") {
      // The stub checks the signature as Wyze would; WYZEDB3 answers a refusal so the v2 fallback runs.
      if (headers.signature2 !== expectedSignature(raw, PLANTED.accessToken)) return { code: "1001", msg: PLANTED.msg, data: {} };
      const mac = (body.device_mac_list as string[])[0];
      if (mac === PLANTED.mac3) return { code: "2001", msg: PLANTED.msg, data: {} };
      if (v4NoList) return { code: "1", msg: "SUCCESS", data: {} };
      return {
        code: "1",
        msg: "SUCCESS",
        ts: Number(PLANTED.eventTs2),
        data: { event_list: [event(mac, "1", [101], PLANTED.eventTs), event(mac, "13", [101, 102], PLANTED.eventTs2), event(mac, "2", [], PLANTED.eventTs)] },
      };
    }
    if (u.pathname === "/app/v2/device/get_event_list") {
      const mac = (body.device_mac_list as string[])[0];
      return { code: "1", msg: "SUCCESS", data: { event_list: [event(mac, "10", [104], PLANTED.eventTs)] } };
    }
    if (u.pathname === "/api/user/login" || u.pathname === "/user/login") {
      logins++;
      if (mfa !== "none" && logins === 1) {
        return {
          mfa_options: mfa === "totp" ? ["TotpVerificationCode", PLANTED.mfaName] : ["PrimaryPhone"],
          mfa_details: { totp_apps: [{ app_id: PLANTED.totpAppId, app_name: PLANTED.nickname2 }] },
          sms_session_id: PLANTED.smsSession,
          email_session_id: PLANTED.smsSession,
          user_id: PLANTED.userId,
          access_token: "",
          refresh_token: "",
        };
      }
      return { access_token: PLANTED.accessToken, refresh_token: PLANTED.refreshToken, user_id: PLANTED.userId, mfa_options: null, notification: false };
    }
    if (u.pathname === "/user/login/sendSmsCode") return { session_id: PLANTED.smsSession2 };
    if (u.pathname === "/app/v2/home_page/get_object_list") {
      return {
        code: "1",
        msg: "SUCCESS",
        ts: 1764900000123,
        data: {
          device_list: [
            device(1, "WYZE_CAKP2JFUS", "Camera"),
            device(2, "HL_CAM4", "Camera"),
            { ...device(2, "HL_CAM4", "Camera"), mac: PLANTED.mac3, nickname: PLANTED.nickname3 },
            device(3, "WYZEDB3", "Camera"),
            { mac: PLANTED.mac3, nickname: PLANTED.nickname3, product_model: "WLPP1CFH", product_type: "Plug" },
          ],
          device_group_list: [{ group_name: PLANTED.nickname1, device_mac_list: [PLANTED.mac1] }],
          device_sort_list: { [PLANTED.mac1]: 1, [PLANTED.hashKey]: 2, [PLANTED.mapKey]: 3 },
        },
      };
    }
    if (u.pathname === "/app/v2/device/get_device_Info") {
      // The second HL_CAM4 read fails when asked.
      if (failInfo && body.device_mac === PLANTED.mac3 && body.device_model === "HL_CAM4") return { code: "2001", msg: PLANTED.msg, data: {} };
      return {
        code: "1",
        msg: "SUCCESS",
        data: {
          mac: body.device_mac,
          nickname: PLANTED.nickname1,
          product_model: body.device_model,
          ip: PLANTED.ip2,
          property_list: [
            { pid: "P3", value: "3", ts: 1764900000000 },
            { pid: "P13", value: "1", ts: 1764900000000 },
            { pid: "P1", value: 2, ts: 1764900000000 },
            { pid: "P50", value: body.device_mac === PLANTED.mac3 && body.device_model === "HL_CAM4" ? nightVision : "2", ts: 1764900000000 },
            { pid: "P1612", value: PLANTED.propString, ts: 1764900000000 },
            { pid: "P1613", value: PLANTED.ssid, ts: 1764900000000 },
          ],
        },
      };
    }
    if (u.pathname === "/app/v2/device/get_iotc_info") {
      if (body.device_model === "WYZEDB3") return { code: "2001", msg: PLANTED.msg, data: {} };
      return { code: "1", msg: "SUCCESS", data: { p2p_id: PLANTED.p2p1, enr: PLANTED.enr1, mac: body.device_mac, authkey: PLANTED.authKey, ip: PLANTED.ip1 } };
    }
    throw new Error(`unexpected call ${u.pathname}`);
  };
  return { post, calls };
}

function answers() {
  const map: Record<string, string> = {
    "Wyze email: ": PLANTED.email,
    "Wyze password: ": PLANTED.password,
    "Key ID: ": PLANTED.keyId,
    "API Key: ": PLANTED.apiKey,
    "Code: ": PLANTED.code,
  };
  const asked: string[] = [];
  const ask = async (q: string) => {
    asked.push(q);
    if (!(q in map)) throw new Error(`unexpected prompt ${q}`);
    return map[q];
  };
  return { ask, asked };
}

async function run(mfa: "none" | "totp" | "sms", nightVision?: string, opts: { v4NoList?: boolean; failInfo?: boolean } = {}) {
  const wyze = fakeWyze({ mfa, nightVision, ...opts });
  const { ask, asked } = answers();
  const files: { name: string; text: string }[] = await cap.capture({ ask, post: wyze.post, wait: async () => {} });
  return { files, calls: wyze.calls, asked, all: files.map((f) => f.text).join("\n") };
}

function expectNoPlanted(all: string) {
  const lower = all.toLowerCase();
  for (const [field, value] of Object.entries(PLANTED)) {
    expect(lower.includes(value.toLowerCase()), `planted ${field} leaked`).toBe(false);
  }
  // Derived forms of secrets too.
  expect(all).not.toContain(cap.hashPassword(PLANTED.password));
  for (const word of ["Planted", "planted", "PLNTD", "example.test", "192.168", "D03F27"]) expect(all).not.toContain(word);
}

describe("wyze-capture redaction", () => {
  for (const mfa of ["none", "totp", "sms"] as const) {
    it(`finds no planted value in any file (second factor: ${mfa})`, async () => {
      const { files, all } = await run(mfa);
      expect(files.length).toBeGreaterThan(4);
      expectNoPlanted(all);
    });
  }

  it("calls only sign-in and the three read endpoints, one camera per model", async () => {
    const { calls } = await run("sms");
    const paths = calls.map((c) => new URL(c.url).pathname);
    const allowed = new Set([
      "/api/user/login",
      "/user/login",
      "/user/login/sendSmsCode",
      "/app/v2/home_page/get_object_list",
      "/app/v2/device/get_device_Info",
      "/app/v2/device/get_iotc_info",
      "/app/v4/device/get_event_list",
      "/app/v2/device/get_event_list",
    ]);
    for (const p of paths) expect(allowed.has(p)).toBe(true);
    expect(paths.filter((p) => p === "/api/user/login")).toHaveLength(1);
    expect(paths.filter((p) => p === "/app/v2/home_page/get_object_list")).toHaveLength(1);
    // Three camera models, then the second HL_CAM4's properties; the plug is skipped.
    const models = calls.filter((c) => c.url.endsWith("get_device_Info")).map((c) => c.body.device_model);
    expect(models).toEqual(["WYZE_CAKP2JFUS", "HL_CAM4", "WYZEDB3", "HL_CAM4"]);
    expect(calls.filter((c) => c.url.endsWith("get_iotc_info"))).toHaveLength(3);
    // One signed event call per model, on the app-core host; the v2 fallback only where it refused.
    const v4 = calls.filter((c) => c.url.endsWith("/v4/device/get_event_list"));
    expect(v4.map((c) => new URL(c.url).hostname)).toEqual(["app-core.cloud.wyze.com", "app-core.cloud.wyze.com", "app-core.cloud.wyze.com"]);
    expect(calls.filter((c) => c.url.endsWith("/v2/device/get_event_list")).map((c) => c.body.device_mac_list)).toEqual([[PLANTED.mac3]]);
    // Sign-in sends the developer keys; the second-factor calls send only the app key (as wyze-sdk).
    const login = calls.find((c) => c.url.endsWith("/api/user/login"))!;
    expect(login.headers).toMatchObject({ keyid: PLANTED.keyId, apikey: PLANTED.apiKey });
    for (const c of calls.filter((c) => /\/user\/login(\/sendSmsCode)?(\?|$)/.test(new URL(c.url).pathname + new URL(c.url).search) && !c.url.includes("/api/"))) {
      expect(Object.keys(c.headers)).toEqual(["x-api-key"]);
    }
    const verify = calls.find((c) => new URL(c.url).pathname === "/user/login")!;
    expect(verify.body).toMatchObject({ mfa_type: "PrimaryPhone", verification_id: PLANTED.smsSession2, verification_code: PLANTED.code });
    // get_device_Info has its own sc/sv pair; the others share go2rtc's.
    const sc = (name: string) => calls.find((c) => c.url.endsWith(name))!.body.sc;
    expect(sc("get_device_Info")).toBe("01dd431d098546f9baf5233724fa2ee2");
    expect(sc("get_object_list")).toBe("9f275790cab94a72bd206c8876429f3c");
    expect(sc("get_iotc_info")).toBe("9f275790cab94a72bd206c8876429f3c");
    // The password goes out hashed, never plain.
    for (const c of calls) expect(JSON.stringify(c.body)).not.toContain(PLANTED.password);
  });

  it("keeps the enums Cam UI maps", async () => {
    const { files } = await run("totp");
    const byName = Object.fromEntries(files.map((f) => [f.name, JSON.parse(f.text)]));
    expect(byName["login.json"].response.mfa_options).toEqual(["TotpVerificationCode", "string"]);
    const list = byName["get_object_list.json"].response;
    expect(list.code).toBe("1");
    const models = list.data.device_list.map((d: { product_model: string }) => d.product_model);
    expect(new Set(models)).toEqual(new Set(["WYZE_CAKP2JFUS", "HL_CAM4", "WYZEDB3", "WLPP1CFH"]));
    expect(list.data.device_list[0].product_type).toBe("Camera");
    expect(list.data.device_list[0].mac).toBe("string:hex");
    expect(list.data.device_list[0].device_params.ip).toBe("string:ipv4");
    expect(list.data.device_list[0].device_params.camera_thumbnails.thumbnails_url).toBe("string:url:jpg");
    expect(list.data.device_sort_list).toEqual({ "<key>": "integer" });
    expect(byName["login.json"].response.mfa_options).not.toContain(PLANTED.mfaName);
    const info = byName["get_device_Info.HL_CAM4.json"].response;
    expect(info.data.property_list).toContainEqual({ pid: "P3", value: "3", ts: "integer" });
    expect(info.data.property_list).toContainEqual({ pid: "P1", value: 2, ts: "integer" });
    expect(info.data.property_list).toContainEqual({ pid: "P1612", value: "string", ts: "integer" });
    expect(byName["get_iotc_info.WYZEDB3.json"].response).toEqual({ code: "2001", msg: "string", data: {} });
  });

  it("keeps a model that contains another model (WYZEC1 and WYZEC1-JZ)", async () => {
    const post = async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/api/user/login") return { access_token: PLANTED.accessToken };
      if (path.endsWith("get_object_list")) {
        return { code: "1", data: { device_list: [
          { mac: PLANTED.mac1, nickname: PLANTED.nickname1, product_model: "WYZEC1", product_type: "Camera" },
          { mac: PLANTED.mac2, nickname: PLANTED.nickname2, product_model: "WYZEC1-JZ", product_type: "Camera" },
        ] } };
      }
      return { code: "1", data: { mac: PLANTED.mac1 } };
    };
    const files = await cap.capture({ ask: answers().ask, post, wait: async () => {} });
    expect(files.map((f: { name: string }) => f.name)).toContain("get_device_Info.WYZEC1-JZ.json");
    expectNoPlanted(files.map((f: { text: string }) => f.text).join("\n"));
  });

  it("blocks a returned value in keys even when it is also an enum elsewhere", () => {
    const raw = {
      device_list: [{ nickname: "camera", product_type: "Camera", property_list: [{ pid: "P3", value: 1 }] }],
      group_list: [{ group_id: "P3" }],
      sort: { room_camera: 1, P3: 2 },
    };
    const blocked = [...cap.leaves(raw)];
    expect(cap.redact(raw, "", blocked).sort).toEqual({ "<key>": "integer" });
    // A short name blocks a whole key part, not a substring of a field name.
    const den = { device_list: [{ nickname: "Den" }], sort: { room_den: 1, roomDen: 2, golden_hour: 3 } };
    expect(cap.redact(den, "", [...cap.leaves(den)]).sort).toEqual({ "<key>": "integer", golden_hour: "integer" });
  });

  it("does not keep a name as an enum, key or file name", () => {
    expect(cap.redact({ mfa_options: ["SageNursery"], product_model: "SageNursery", product_type: "Sage Nursery" })).toEqual({
      mfa_options: ["string"],
      product_model: "string",
      product_type: "string",
    });
    expect(cap.redact({ SageNursery: 1, P3: 1 })).toEqual({ "<key>": "integer", P3: "integer" });
  });

  it("dedupes array entries with the same shape", () => {
    expect(cap.redact([{ a: "x" }, { a: "y" }, { a: 1 }])).toEqual([{ a: "string" }, { a: "integer" }]);
  });

  it("does not keep id-like values even under an enum key", () => {
    expect(cap.redact({ product_model: PLANTED.mac1 })).toEqual({ product_model: "string:hex" });
    expect(cap.redact({ code: "123456789" })).toEqual({ code: "string:digits" });
    expect(cap.redact({ mfa_type: PLANTED.apiKey })).toEqual({ mfa_type: "string" });
    expect(cap.redact({ pid: "P3", value: PLANTED.ssid })).toEqual({ pid: "P3", value: "string" });
  });

  it("refuses to write when a secret would leak", () => {
    const text = JSON.stringify({ response: { token: PLANTED.accessToken } });
    expect(() => cap.assertNoSecrets(text, [PLANTED.accessToken])).toThrow(/Refusing to write/);
    const none = new Map<string, unknown>();
    const kept = new Map<string, unknown>([["$.product_model", "WYZEC1"]]);
    // Any leaf that is not a type marker must be exactly the value kept at that path.
    expect(() => cap.checkShape({ nickname: PLANTED.nickname1 }, none, [])).toThrow(/Refusing to write/);
    expect(() => cap.checkShape({ nickname: "WYZEC1" }, kept, [])).toThrow(/Refusing to write/);
    expect(() => cap.checkShape({ product_model: "WYZEC1" }, kept, [])).not.toThrow();
    expect(() => cap.checkShape({ product_model: "123456" }, kept, [])).toThrow(/Refusing to write/);
    // A key holding a value Wyze returned outside an enum field.
    expect(() => cap.checkShape({ room_nurserycam: "integer" }, none, ["nurserycam"])).toThrow(/Refusing to write/);
    expect(() => cap.checkShape({ device_list: ["string"], "<key>": "integer" }, none, [])).not.toThrow();
  });

  it("drops names, group ids and short ids used in map keys", () => {
    const raw = {
      device_list: [{ nickname: "nurseryCam", product_model: "HL_CAM4", property_list: [{ pid: "P3", value: 1 }] }],
      group_list: [{ group_id: "P42" }],
      device_sort_list: { nurseryCam: 1, room_nurserycam: 2, shortId42: 3, P42: 4, P3: 5, p2p_id: "x" },
    };
    const blocked = [...cap.leaves(raw)];
    const kept = new Map();
    const shape = cap.redact(raw, "", blocked, kept);
    expect(shape.device_sort_list).toEqual({ "<key>": "integer", P3: "integer", p2p_id: "string" });
    expect(shape.device_list[0].product_model).toBe("HL_CAM4");
    expect(() => cap.checkShape(shape, kept, blocked)).not.toThrow();
  });

  it("stops without a token and never retries sign-in", async () => {
    const calls: string[] = [];
    const { ask } = answers();
    const files = await cap.capture({
      ask,
      wait: async () => {},
      post: async (url: string) => {
        calls.push(url);
        return { errorCode: 1000, description: PLANTED.msg };
      },
    });
    expect(calls).toHaveLength(1);
    expect(files.map((f: { name: string }) => f.name)).toEqual(["login.json"]);
    expect(JSON.parse(files[0].text).response).toEqual({ errorCode: 1000, description: "string" });
  });
});

describe("wyze-capture events", () => {
  it("signs the app-core call as the stub expects and keeps the token out of the body", async () => {
    const { calls } = await run("none");
    for (const c of calls.filter((x) => x.url.endsWith("/v4/device/get_event_list"))) {
      expect(c.headers.signature2).toBe(expectedSignature(c.raw, PLANTED.accessToken));
      expect(c.headers.appid).toBe("9319141212m2ik");
      // The same signature, keys order and user agent as the app's own client.
      expect(c.headers.signature2).toBe(appSignature(c.raw, PLANTED.accessToken));
      expect(Object.keys(JSON.parse(c.raw))).toEqual(Object.keys(JSON.parse(c.raw)).sort());
      expect(c.headers["user-agent"]).toBe(c.headers.appinfo);
      expect(c.headers.access_token).toBe(PLANTED.accessToken);
      expect(c.headers.requestid).toBe(createHash("md5").update(createHash("md5").update(String(c.body.nonce)).digest("hex")).digest("hex"));
      expect(c.raw).not.toContain(PLANTED.accessToken);
      // The last 24 hours, a few events.
      expect(Number(c.body.end_time) - Number(c.body.begin_time)).toBe(24 * 60 * 60 * 1000);
      expect(c.body.count).toBe(cap.EVENT_COUNT);
      expect(cap.EVENT_COUNT).toBeLessThanOrEqual(20);
    }
  });

  it("keeps event types, tags and media kinds; drops URLs, ids, names and times", async () => {
    const { files, all } = await run("none");
    const byName = Object.fromEntries(files.map((f) => [f.name, JSON.parse(f.text)]));
    const ev = byName["get_event_list.HL_CAM4.json"].response.data.event_list;
    expect(ev.map((e: { event_value: string }) => e.event_value)).toEqual(["1", "13", "2"]);
    expect(ev.map((e: { tag_list: number[] }) => e.tag_list)).toEqual([[101], [101, 102], []]);
    expect(ev[0].event_category).toBe(1);
    expect(ev[0].event_id).toBe("string");
    expect(ev[0].event_ts).toBe("integer");
    expect(ev[0].event_params).toEqual({ beginTime: "integer", endTime: "integer", "<key>": "integer" });
    expect(ev[0].file_list).toEqual([
      { file_id: "string", type: 1, status: "integer", url: "string:url:jpg", content_type: "image/jpeg", file_params: { size: "integer" } },
      { file_id: "string", type: 2, status: "integer", url: "string:url:mp4", content_type: "video/mp4", file_params: { size: "integer" } },
    ]);
    // The refused signed call is kept, and the v2 answer beside it.
    expect(byName["get_event_list.WYZEDB3.json"].response).toEqual({ code: "2001", msg: "string", data: {} });
    expect(byName["get_event_list_v2.WYZEDB3.json"].response.data.event_list[0].tag_list).toEqual([104]);
    expect(byName["get_event_list_v2.HL_CAM4.json"]).toBeUndefined();
    expectNoPlanted(all);
    for (const t of [PLANTED.eventTs, PLANTED.eventTs2, "1764999999", "Signature", "Expires", "planted-media"]) expect(all).not.toContain(t);
  });

  it("falls back to v2 when the signed call answers success without a list", async () => {
    const { calls, files } = await run("none", undefined, { v4NoList: true });
    expect(calls.filter((c) => c.url.endsWith("/v2/device/get_event_list"))).toHaveLength(3);
    expect(files.map((f) => f.name)).toContain("get_event_list_v2.HL_CAM4.json");
  });

  it("keeps event enums only inside an event list", () => {
    const raw = { data: { type: 123456, tag: "654321", event_list: [{ type: 2, tag_list: [101] }] } };
    const kept = new Map();
    const shape = cap.redact(raw, "", [...cap.leaves(raw)], kept);
    expect(shape).toEqual({ data: { type: "integer", tag: "string:digits", event_list: [{ type: 2, tag_list: [101] }] } });
    expect(() => cap.checkShape(shape, kept, [])).not.toThrow();
  });

  it("does not keep a name or URL in a MIME or tag field", () => {
    const raw = { event_list: [{ content_type: PLANTED.nickname1, tag_list: [PLANTED.nickname2, 101, Number(PLANTED.eventTs)], type: PLANTED.eventThumb }] };
    expect(cap.redact(raw).event_list[0]).toEqual({
      content_type: "string",
      tag_list: ["string", 101, "integer"],
      type: "string:url:jpg",
    });
  });
});

describe("wyze-capture properties", () => {
  it("writes every camera's property ids and small values, labelled by model", async () => {
    const { files } = await run("none");
    const props = JSON.parse(files.find((f) => f.name === "properties.json")!.text);
    expect(Object.keys(props.cameras).sort()).toEqual(["HL_CAM4#1", "HL_CAM4#2", "WYZEDB3#1", "WYZE_CAKP2JFUS#1"]);
    expect(props.cameras["HL_CAM4#1"]).toEqual({ P1: 2, P3: "3", P13: "1", P50: "2", P1612: "string", P1613: "string" });
    expect(() => cap.checkProperties(props)).not.toThrow();
  });

  it("labels a model that is also a returned name as unknown", () => {
    const info = { data: { property_list: [{ pid: "P3", value: "1" }] } };
    const snap = cap.propertySnapshot([{ model: "GARAGE", mac: "a", info }, { model: "HL_CAM4", mac: "b", info }], ["garage"]);
    expect(Object.keys(snap)).toEqual(["unknown#1", "HL_CAM4#1"]);
    expect(() => cap.checkProperties({ cameras: { "HL_CAM4#1000": {} } })).not.toThrow();
  });

  it("leaves out a camera whose read failed, keeping the others' labels", async () => {
    const { files } = await run("none", undefined, { failInfo: true });
    const props = JSON.parse(files.find((f) => f.name === "properties.json")!.text);
    expect(Object.keys(props.cameras).sort()).toEqual(["HL_CAM4#1", "WYZEDB3#1", "WYZE_CAKP2JFUS#1"]);
  });

  it("names the changed id per camera with --diff (a planted change)", async () => {
    const a = JSON.parse((await run("none", "2")).files.find((f) => f.name === "properties.json")!.text);
    const b = JSON.parse((await run("none", "1")).files.find((f) => f.name === "properties.json")!.text);
    const lines: string[] = cap.diffProperties(a, b);
    expect(lines).toEqual(["HL_CAM4#1: no change", "HL_CAM4#2: P50 2 -> 1", "WYZEDB3#1: no change", "WYZE_CAKP2JFUS#1: no change"]);

    const dir = mkdtempSync(join(tmpdir(), "cam-ui-M5.1-diff-"));
    try {
      writeFileSync(join(dir, "a.json"), JSON.stringify(a));
      writeFileSync(join(dir, "b.json"), JSON.stringify(b));
      const ok = spawnSync(process.execPath, [SCRIPT, "--diff", join(dir, "a.json"), join(dir, "b.json")], { encoding: "utf8", timeout: 20_000 });
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain("HL_CAM4#2: P50 2 -> 1");
      // A file holding anything but ids and small values is refused before anything is printed.
      writeFileSync(join(dir, "bad.json"), JSON.stringify({ cameras: { "HL_CAM4#1": { P50: PLANTED.nickname1 } } }));
      const bad = spawnSync(process.execPath, [SCRIPT, "--diff", join(dir, "a.json"), join(dir, "bad.json")], { encoding: "utf8", timeout: 20_000 });
      expect(bad.status).toBe(1);
      expect(`${bad.stdout}${bad.stderr}`).not.toContain(PLANTED.nickname1);
      expect(() => cap.checkProperties({ cameras: { [PLANTED.nickname1]: {} } })).toThrow(/Refusing/);
      expect(() => cap.checkProperties({ cameras: { "HL_CAM4#1": { nickname: "1" } } })).toThrow(/Refusing/);
      expect(() => cap.checkProperties({ cameras: { [`${PLANTED.mac1}#1`]: {} } })).toThrow(/Refusing/);
      expect(() => cap.checkProperties({ cameras: { "unknown#1": {} } })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("wyze-capture against a stub server", () => {
  it("sends every call over HTTP to the stub and writes no planted value", async () => {
    const wyze = fakeWyze({ mfa: "sms" });
    const server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => (raw += c));
      req.on("end", async () => {
        const host = String(req.headers["x-stub-host"]);
        const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
        const answer = await wyze.post(`https://${host}${req.url}`, raw, headers);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const post = (url: string, body: unknown, headers: Record<string, string> = {}) => {
        const u = new URL(url);
        return cap.httpPost(`${origin}${u.pathname}${u.search}`, body, { ...headers, "x-stub-host": u.hostname });
      };
      const files: { name: string; text: string }[] = await cap.capture({ ask: answers().ask, post, wait: async () => {} });
      const names = files.map((f) => f.name);
      expect(names).toContain("get_event_list.HL_CAM4.json");
      expect(names).toContain("properties.json");
      // The signature survived the wire: the stub answered the list, not a refusal.
      expect(JSON.parse(files.find((f) => f.name === "get_event_list.HL_CAM4.json")!.text).response.code).toBe("1");
      const all = files.map((f) => f.text).join("\n");
      expectNoPlanted(all);
      for (const t of [PLANTED.eventTs, PLANTED.eventTs2, "Signature", "planted-media"]) expect(all).not.toContain(t);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("wyze-capture refuses to run", () => {
  it("without a TTY", () => {
    const env = { ...process.env };
    delete env.VITEST;
    delete env.CI;
    const res = spawnSync(process.execPath, [SCRIPT], { env, input: "", encoding: "utf8", timeout: 20_000 });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/needs a terminal/);
    expect(res.stdout).not.toMatch(/email/i);
  });

  it("under tests or CI, even with a TTY", () => {
    const tty = { isTTY: true };
    expect(cap.refuseReason({ VITEST: "true" }, tty, tty)).toMatch(/never runs/);
    expect(cap.refuseReason({ CI: "1" }, tty, tty)).toMatch(/never runs/);
    expect(cap.refuseReason({}, { isTTY: false }, tty)).toMatch(/terminal/);
    expect(cap.refuseReason({}, tty, tty)).toBeNull();
  });
});

describe("wyze-capture terminal input", () => {
  function fakeTty() {
    const stdin = Object.assign(new EventEmitter(), { setRawMode: () => {}, setEncoding: () => {}, resume: () => {}, pause: () => {} });
    let written = "";
    const stdout = { write: (s: string) => (written += s) };
    return { stdin, stdout, written: () => written };
  }

  it("echoes nothing for hidden answers, even on a redraw", async () => {
    const t = fakeTty();
    const p = cap.askTty("API Key: ", { hidden: true }, t.stdin, t.stdout);
    t.stdin.emit("data", PLANTED.apiKey.slice(0, 10));
    t.stdin.emit("data", "x\u007f");
    t.stdin.emit("data", `${PLANTED.apiKey.slice(10)}\r`);
    await expect(p).resolves.toBe(PLANTED.apiKey);
    expect(t.written()).toBe("API Key: \n");
  });

  it("stops on Ctrl-C", async () => {
    const t = fakeTty();
    const p = cap.askTty("Wyze password: ", { hidden: true }, t.stdin, t.stdout);
    t.stdin.emit("data", "abc\u0003");
    await expect(p).rejects.toThrow("Stopped.");
  });
});

describe("wyze-capture sign-in from the environment", () => {
  const ENV = { WYZE_EMAIL: PLANTED.email, WYZE_PASSWORD: PLANTED.password, WYZE_KEY_ID: PLANTED.keyId, WYZE_API_KEY: PLANTED.apiKey };

  async function envRun(env: Record<string, string> | undefined, mfa: "none" | "totp" | "sms" = "sms") {
    const wyze = fakeWyze({ mfa });
    const { ask, asked } = answers();
    const logs: string[] = [];
    const opts = { ask, post: wyze.post, log: (m: string) => logs.push(m), wait: async () => {}, ...(env ? { env } : {}) };
    const files: { name: string; text: string }[] = await cap.capture(opts);
    return { files, calls: wyze.calls, asked, logs, all: files.map((f) => f.text).join("\n") };
  }

  it("uses all four values from the environment and asks only for the code", async () => {
    const r = await envRun(ENV);
    expect(r.asked).toEqual(["Code: "]);
    const login = r.calls[0];
    expect(login.body).toMatchObject({ email: PLANTED.email, password: cap.hashPassword(PLANTED.password) });
    expect(login.headers).toMatchObject({ keyid: PLANTED.keyId, apikey: PLANTED.apiKey });
    expect(r.logs).toEqual(expect.arrayContaining(cap.ENV_NAMES.map((n: string) => `Using ${n} from the environment.`)));
    expectNoPlanted(r.all);
    expectNoPlanted(r.logs.join("\n"));
  });

  it("asks only for the values the environment lacks (empty counts as missing)", async () => {
    const r = await envRun({ WYZE_EMAIL: PLANTED.email, WYZE_KEY_ID: PLANTED.keyId, WYZE_PASSWORD: "" }, "none");
    expect(r.asked).toEqual(["Wyze password: ", "API Key: "]);
    expect(r.calls[0].body).toMatchObject({ email: PLANTED.email, password: cap.hashPassword(PLANTED.password) });
    expect(r.logs.filter((l) => l.startsWith("Using "))).toEqual(["Using WYZE_EMAIL from the environment.", "Using WYZE_KEY_ID from the environment."]);
    expectNoPlanted(r.logs.join("\n"));
  });

  it("reads nothing from process.env unless main passes it", async () => {
    const saved = Object.fromEntries(cap.ENV_NAMES.map((n: string) => [n, process.env[n]]));
    Object.assign(process.env, ENV);
    try {
      const r = await envRun(undefined, "none");
      expect(r.asked).toEqual(["Wyze email: ", "Wyze password: ", "Key ID: ", "API Key: "]);
    } finally {
      for (const [n, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });

  it("still refuses without a TTY or under tests and CI with every value set, printing none", () => {
    const base = { ...process.env, ...ENV };
    delete base.VITEST;
    delete base.CI;
    const cases: [Record<string, string | undefined>, RegExp][] = [
      [base, /needs a terminal/],
      [{ PATH: process.env.PATH, ...ENV, VITEST: "true" }, /never runs/],
      [{ PATH: process.env.PATH, ...ENV, CI: "1" }, /never runs/],
    ];
    for (const [env, reason] of cases) {
      for (const args of [[], ["--paths"]]) {
        const res = spawnSync(process.execPath, [SCRIPT, ...args], { env, input: "", encoding: "utf8", timeout: 20_000 });
        expect(res.status).toBe(2);
        expect(res.stderr).toMatch(reason);
        expectNoPlanted(`${res.stdout}\n${res.stderr}`);
        expect(`${res.stdout}${res.stderr}`).not.toMatch(/WYZE_/);
      }
    }
  });
});

describe("wyze-capture against the fake Wyze", () => {
  /**
   * The capture's requests, sent over loopback to test/fake-wyze. The fake
   * takes the second-factor code at /api/user/login with the developer keys,
   * while the script sends it as wyze-sdk does (/user/login, app key); this
   * adapter maps that one call. Which is right is for the real capture to
   * show (M3.11).
   */
  function toFake(wyze: FakeWyze, account: FakeAccount) {
    return (url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
      const u = new URL(url);
      expect(["auth-prod.api.wyze.com", "api.wyzecam.com", "app-core.cloud.wyze.com"]).toContain(u.hostname);
      if (u.pathname === "/user/login") {
        u.pathname = "/api/user/login";
        headers = { ...headers, keyid: account.keyId, apikey: account.apiKey };
      }
      return cap.httpPost(`${wyze.origin}${u.pathname}${u.search}`, body, headers);
    };
  }

  for (const account of [PLAIN, TOTP, SMS]) {
    it(`finds no account or device value in any file (${account.secondFactor})`, async () => {
      const wyze = await startFakeWyze();
      try {
        const map: Record<string, string> = {
          "Wyze email: ": account.email,
          "Wyze password: ": account.password,
          "Key ID: ": account.keyId,
          "API Key: ": account.apiKey,
          "Code: ": account.code,
        };
        const files: { name: string; text: string }[] = await cap.capture({ ask: async (q: string) => map[q], post: toFake(wyze, account), wait: async () => {} });
        const all = files.map((f) => f.text).join("\n");
        expect(files.map((f) => f.name)).toContain("get_iotc_info.HL_PAN3.json");
        // One per camera: the models' own reads plus every other camera's properties.
        expect(wyze.count("/app/v2/device/get_device_Info")).toBe(DEVICES.filter((d) => d.product_type === "Camera").length);
        expect(files.map((f) => f.name)).toContain("properties.json");
        // The fake (M5.5) checks the signature: the signed call is accepted, so no v2 fallback.
        expect(JSON.parse(files.find((f) => f.name === "get_event_list.HL_CAM4.json")!.text).response.data.event_list).toBeInstanceOf(Array);
        expect(files.some((f) => f.name.startsWith("get_event_list_v2."))).toBe(false);

        const secrets = [account.email, account.password, account.keyId, account.apiKey, account.userId, account.nickname, wyzeHash(account.password), ...wyze.issued, "fake-totp-app"];
        if (account.code) secrets.push(account.code);
        for (const d of DEVICES) {
          const io = iotcInfo(d);
          secrets.push(d.mac, d.nickname, d.firmware_ver, d.hardware_ver, io.p2p_id, io.enr);
          if (io.ip) secrets.push(io.ip);
          if (d.device_params.camera_thumbnails) secrets.push(d.device_params.camera_thumbnails.thumbnails_url);
        }
        const lower = all.toLowerCase();
        for (const s of secrets) expect(lower.includes(String(s).toLowerCase()), `leaked ${s}`).toBe(false);
        expect(lower).not.toContain("fake");
        expect(lower).not.toContain("example.com");
        // The models the fake lists survive.
        const list = JSON.parse(files.find((f) => f.name === "get_object_list.json")!.text);
        const models = new Set(list.response.data.device_list.map((d: { product_model: string }) => d.product_model));
        for (const m of ["WYZEDB3", "HL_CAM4", "WYZEC1-JZ", "GW_BE1"]) expect(models.has(m)).toBe(true);
      } finally {
        await wyze.close();
      }
    });
  }
});

describe("wyze-capture --paths against a stub server", () => {
  /** Values the paths capture must never write. All invented. */
  const P = {
    email: "planted.paths@example.test",
    password: "PlantedPathsPassw0rd!",
    keyId: "planted-paths-keyid-91ab",
    apiKey: "PLANTEDpathsApiKey7Qz81vXk2LmN0",
    accessToken: "planted.paths.access.eyJhbGciOiJIUzI1NiJ9",
    userId: "planted-paths-user-4c3d",
    mac1: "D03F27A1B2C3",
    mac2: "2CAA8E0F1E2D",
    mac3: "7C78B2445566",
    mac4: "A4DA22AABBCC",
    mac5: "E8D1FB010203",
    nickname1: "Planted Back Door",
    nickname2: "PlantedBabyRoom",
    ip: "192.168.77.41",
    publicIp: "203.0.113.77",
    p2p: "PLNTD8ZXKQ4M7R2VW1EY",
    enr: "PlantedEnrPaths1b2C3d4==",
    endpointPrefix: "v-1a2b3c4d",
    channelArn: "arn:aws:kinesisvideo:us-west-2:123456789012:channel/PlantedChannel/1764900000000",
    credential: "AS" + "IA" + "PLANTEDCREDENTIAL7", // built at runtime: no key-shaped literal for secret scanners
    amzSignature: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0",
    securityToken: "PlantedSecurityTokenFwoGZXIvYXdzEJr",
    clientId: "planted-viewer-client-77aa",
    turnHost: "35-90-12-34.t-4f5e6d7c.kinesisvideo.us-west-2.amazonaws.com",
    turnUser: "1764999999:planted-turn-user-aabbcc",
    turnPass: "PlantedTurnPasswordZZ9+/=",
    authToken: "planted-signaling-auth-token-55",
    firmwareBuild: "9001",
  };
  const now = Date.now();
  const signalingUrl =
    `wss://${P.endpointPrefix}.kinesisvideo.us-west-2.amazonaws.com/?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
    `&X-Amz-ChannelARN=${encodeURIComponent(P.channelArn)}&X-Amz-ClientId=${P.clientId}` +
    `&X-Amz-Credential=${P.credential}%2F20261209%2Fus-west-2%2Fkinesisvideo%2Faws4_request&X-Amz-Date=20261209T120000Z` +
    `&X-Amz-Expires=300&X-Amz-Security-Token=${P.securityToken}&X-Amz-SignedHeaders=host&X-Amz-Signature=${P.amzSignature}`;
  const streamInfo = (mac: string, model: string, state = 1) => ({
    code: "1",
    msg: "SUCCESS",
    data: [
      {
        device_id: mac,
        device_model: model,
        provider: "webrtc",
        property: { "iot-device::iot-state": state, "iot-device::iot-power": 1, "iot-device::iot-plantedbabyroom": 1 },
        params: {
          signaling_url: `${signalingUrl}&X-Amz-PlantedBabyRoom=1`,
          client_id: P.clientId,
          auth_token: P.authToken,
          signal_expire_time: Math.floor(now / 1000) + 300,
          ice_servers: [
            { url: `stun:stun.kinesisvideo.us-west-2.amazonaws.com:443`, username: "", credential: "" },
            { url: `turn:${P.turnHost}:443?transport=udp`, username: P.turnUser, credential: P.turnPass },
            { url: `turns:${P.turnHost}:443?transport=tcp`, username: P.turnUser, credential: P.turnPass },
          ],
        },
      },
    ],
  });

  const md5 = (t: string) => createHash("md5").update(t).digest("hex");
  const sig = (body: string, secret: string) => createHmac("md5", md5(`${P.accessToken}${secret}`)).update(body).digest("hex");

  function cam(mac: string, model: string, name: string, conn = 1) {
    return {
      mac,
      nickname: name,
      product_model: model,
      product_type: model === "WYZEDB3" ? "Doorbell" : "Camera",
      firmware_ver: `4.36.11.${P.firmwareBuild}`,
      conn_state: conn,
      enr: P.enr,
      device_params: { ip: P.ip, p2p_id: P.p2p, p2p_type: 4, dtls: 1, main_device_dtls: 0, public_ip: model === "HL_CAM4" ? P.publicIp : "" },
    };
  }

  async function runPaths(opts: { rateLimitAndroid?: boolean; http429Android?: boolean | "null"; listFails?: boolean } = {}) {
    const calls: { host: string; path: string; headers: Record<string, string>; body: string }[] = [];
    let upgrades = 0;
    const answer = (host: string, path: string, headers: Record<string, string>, raw: string): unknown => {
      if (path === "/api/user/login") return { access_token: P.accessToken, refresh_token: "", user_id: P.userId, mfa_options: null };
      if (path === "/app/v2/home_page/get_object_list") {
        if (opts.listFails) return { code: "1015", msg: P.nickname1, data: {} };
        return {
          code: "1",
          data: {
            device_list: [
              cam(P.mac1, "HL_CAM4", P.nickname1, 0),
              cam(P.mac2, "HL_CAM4", P.nickname2),
              cam(P.mac3, "WYZE_CAKP2JFUS", P.nickname1),
              cam(P.mac4, "WYZEDB3", P.nickname2),
              cam(P.mac5, "GW_BE1", P.nickname1),
            ],
          },
        };
      }
      if (path === "/app/v2/device/get_device_Info") {
        const b = JSON.parse(raw);
        return { code: "1", data: { mac: b.device_mac, nickname: P.nickname1, ip: P.ip, p2p_id: P.p2p, dtls: 1, public_ip: b.device_model === "HL_CAM4" ? P.publicIp : "", property_list: [] } };
      }
      if (path === "/app/v4/camera/get-streams") {
        const b = JSON.parse(raw);
        const { device_id: mac, device_model: model } = b.device_list[0];
        const android = host === "app-core.cloud.wyze.com";
        const web = host === "app.wyzecam.com";
        // The stub checks each form's signature as Wyze would, with the secrets written here independently.
        if (android && headers.signature2 !== sig(raw, "wyze_app_secret_key_132")) return { code: "1001", msg: P.nickname1 };
        if (web && headers.signature2 !== sig(raw, "gbJojEBViLklgwyyDikx5ztSvKBXI5oU")) return { code: "1001", msg: P.nickname1 };
        if (!android && !web) throw new Error(`unexpected host ${host}`);
        if (opts.rateLimitAndroid && android) return { code: "1015", msg: "rate limited" };
        if (opts.http429Android && android) return { status: 429, body: opts.http429Android === "null" ? null : { message: "Too Many Requests" } };
        // WYZE_CAKP2JFUS refuses the Android form; GW_BE1 refuses both.
        if (model === "GW_BE1" || (model === "WYZE_CAKP2JFUS" && android)) return { code: "1003", msg: `refused ${P.nickname2}`, data: {} };
        return streamInfo(mac, model, model === "WYZEDB3" ? 0 : 1);
      }
      throw new Error(`unexpected call ${path}`);
    };
    const server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const host = String(req.headers["x-stub-host"]);
        const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
        calls.push({ host, path: String(req.url).split("?")[0], headers, body: raw });
        const a = answer(host, String(req.url).split("?")[0], headers, raw) as { status?: number; body?: unknown };
        res.statusCode = a.status ?? 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(a.status ? a.body : a));
      });
    });
    // A websocket would arrive as an upgrade: count it and refuse it.
    server.on("upgrade", (_req, socket) => {
      upgrades++;
      socket.destroy();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const logs: string[] = [];
    try {
      const post = (url: string, body: unknown, headers: Record<string, string> = {}) => {
        const u = new URL(url);
        return cap.httpPost(`${origin}${u.pathname}${u.search}`, body, { ...headers, "x-stub-host": u.hostname });
      };
      const map: Record<string, string> = { "Wyze email: ": P.email, "Wyze password: ": P.password, "Key ID: ": P.keyId, "API Key: ": P.apiKey };
      const files: { name: string; text: string }[] = await cap.capturePaths({ ask: async (q: string) => map[q], post, log: (m: string) => logs.push(m), wait: async () => {} });
      return { files, calls, logs, upgrades, all: files.map((f) => f.text).join("\n") };
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  it("writes no planted signaling URL, AWS credential, TURN secret, client id, MAC, IP or name", async () => {
    const { all, logs } = await runPaths();
    const out = `${all}\n${logs.join("\n")}`.toLowerCase();
    for (const [field, value] of Object.entries(P)) expect(out.includes(value.toLowerCase()), `planted ${field} leaked`).toBe(false);
    for (const word of ["planted", "plntd", "arn:", "x-amz-signature=", "asia", "203.0.113", "192.168", "t-4f5e6d7c", "35-90-12-34", "example.test", "?"]) {
      expect(out, word).not.toContain(word);
    }
    expect(out).not.toContain(md5(md5(P.password)));
  });

  it("keeps only the URL scheme and Kinesis suffix, ICE schemes and counts, expiry, online and power", async () => {
    const { files } = await runPaths();
    const summary = JSON.parse(files.find((f) => f.name === "summary.json")!.text);
    const byModel = Object.fromEntries(Object.values(summary.models as Record<string, { product_model: string }>).map((m) => [m.product_model, m])) as Record<string, any>;
    const cam4 = byModel.HL_CAM4;
    expect(cam4).toMatchObject({ cameras: 2, online: 1, p2p: { p2p_type: 4, dtls: 1, main_device_dtls: 0, conn_state: 1, public_ip: true, firmware: "4.36.11" } });
    expect(cam4.streams).toMatchObject({
      form: "android",
      tried: [{ form: "android", code: "1", answered: true }],
      online: 1,
      power: 1,
      iceServers: 3,
      iceSchemes: { stun: 1, turn: 1, turns: 1 },
      signaling: ["wss:kinesisvideo.us-west-2.amazonaws.com"],
      urlExpiresSeconds: 300,
    });
    expect(cam4.streams.expiresInMinutes).toBeGreaterThanOrEqual(4);
    expect(cam4.streams.expiresInMinutes).toBeLessThanOrEqual(6);
    expect(cam4.streams.amzQueryKeys).toEqual(expect.arrayContaining(["X-Amz-ChannelARN", "X-Amz-ClientId", "X-Amz-Credential", "X-Amz-Signature", "X-Amz-Expires"]));
    expect(byModel.WYZE_CAKP2JFUS.p2p.public_ip).toBe(false);
    expect(byModel.WYZE_CAKP2JFUS.streams.form).toBe("web");
    expect(byModel.WYZE_CAKP2JFUS.streams.tried).toEqual([
      { form: "android", code: "1003", answered: false },
      { form: "web", code: "1", answered: true },
    ]);
    expect(byModel.WYZEDB3.streams).toMatchObject({ form: "android", online: 0 });
    expect(byModel.GW_BE1.streams).toMatchObject({ form: null, iceServers: 0, signaling: [], online: null });
    expect(byModel.GW_BE1.streams.tried.map((t: { form: string }) => t.form)).toEqual(["android", "web"]);

    const shape = JSON.parse(files.find((f) => f.name === "model1.get-streams.android.json")!.text).response;
    const params = shape.data[0].params;
    expect(shape.data[0].property).toEqual({ "iot-device::iot-state": 1, "iot-device::iot-power": 1, "<key>": "integer" });
    expect(params.signaling_url).toBe("string:url:wss:kinesisvideo.us-west-2.amazonaws.com");
    expect(params.client_id).toBe("string");
    expect(params.signal_expire_time).toBe("integer:epoch_s");
    expect(params.ice_servers.map((s: { url: string }) => s.url)).toEqual(["string:ice:stun", "string:ice:turn:udp", "string:ice:turns:tcp"]);
    expect(params.ice_servers[1]).toMatchObject({ username: "string", credential: "string" });
  });

  it("names files and progress lines by index, never by model", async () => {
    const { files, logs } = await runPaths();
    const names = files.map((f) => f.name);
    expect(names).toContain("summary.json");
    expect(names).toContain("model2.get-streams.web.json");
    for (const n of names) expect(n).toMatch(/^(summary|model\d+\.get-streams\.(android|web))\.json$/);
    for (const model of ["HL_CAM4", "WYZE_CAKP2JFUS", "WYZEDB3", "GW_BE1"]) {
      for (const n of names) expect(n).not.toContain(model);
      for (const l of logs) expect(l).not.toContain(model);
    }
  });

  it("calls only sign-in, the list, get_device_Info and get-streams; never a websocket", async () => {
    const { calls, upgrades } = await runPaths();
    expect(upgrades).toBe(0);
    expect(new Set(calls.map((c) => `${c.host}${c.path}`))).toEqual(
      new Set([
        "auth-prod.api.wyze.com/api/user/login",
        "api.wyzecam.com/app/v2/home_page/get_object_list",
        "api.wyzecam.com/app/v2/device/get_device_Info",
        "app-core.cloud.wyze.com/app/v4/camera/get-streams",
        "app.wyzecam.com/app/v4/camera/get-streams",
      ]),
    );
    expect(calls.filter((c) => c.path === "/api/user/login")).toHaveLength(1);
    const streams = calls.filter((c) => c.path === "/app/v4/camera/get-streams");
    // One Android request per model, and a web request only after a refusal.
    expect(streams.filter((c) => c.host === "app-core.cloud.wyze.com")).toHaveLength(4);
    expect(streams.filter((c) => c.host === "app.wyzecam.com").map((c) => JSON.parse(c.body).device_list[0].device_model)).toEqual(["WYZE_CAKP2JFUS", "GW_BE1"]);
    // The online HL_CAM4 is the one asked, and the body asks for trickle WebRTC only.
    const first = JSON.parse(streams[0].body);
    expect(first.device_list).toEqual([{ device_id: P.mac2, device_model: "HL_CAM4", parameters: { use_trickle: true }, provider: "webrtc" }]);
    for (const c of streams) expect(c.body).not.toMatch(/sdp|offer/i);
  });

  it("refuses to write a planted value in a get-streams shape or the summary", () => {
    const kept = new Map();
    const shaped = cap.redactStreams({ "iot-device::iot-state": P.nickname1, region: "us-west-2", url: `https://${P.endpointPrefix}.example.test/x` }, "", [], kept);
    expect(shaped).toEqual({ "iot-device::iot-state": "string", region: "string", url: "string:url:https:other" });
    expect(() => cap.checkStreamsShape({ client_id: P.clientId }, new Map(), [])).toThrow(/Refusing/);
    expect(() => cap.checkStreamsShape({ url: "string:url:wss:kinesisvideo.planted.amazonaws.com" }, new Map(), [])).toThrow(/Refusing/);
    const ok = { models: { model1: { product_model: "HL_CAM4", cameras: 1, online: 1, p2p: { p2p_type: 4, dtls: 1, main_device_dtls: 0, conn_state: 1, public_ip: false, firmware: "4.36.11" }, streams: { form: null, tried: [], online: null, power: null, iceServers: 0, iceSchemes: {}, signaling: [], amzQueryKeys: [], urlExpiresSeconds: null, expiresInMinutes: null } } } };
    expect(() => cap.checkPathsSummary(ok)).not.toThrow();
    const bad = (patch: (m: any) => void) => {
      const copy = structuredClone(ok);
      patch(copy.models.model1);
      return () => cap.checkPathsSummary(copy);
    };
    expect(bad((m) => (m.product_model = P.nickname2))).toThrow(/Refusing/);
    expect(bad((m) => (m.p2p.firmware = `4.36.11.${P.firmwareBuild}`))).toThrow(/Refusing/);
    expect(bad((m) => (m.streams.signaling = [`wss:${P.endpointPrefix}.kinesisvideo.us-west-2.amazonaws.com`]))).toThrow(/Refusing/);
    expect(bad((m) => (m.streams.amzQueryKeys = [P.credential]))).toThrow(/Refusing/);
    expect(bad((m) => (m.streams.iceSchemes = { [P.turnUser]: 1 }))).toThrow(/Refusing/);
    expect(bad((m) => (m.p2p.public_ip = P.publicIp))).toThrow(/Refusing/);
  });

  it("stops on a rate limit instead of trying the other form, and writes nothing without a device list", async () => {
    const { calls, files } = await runPaths({ rateLimitAndroid: true });
    expect(calls.filter((c) => c.host === "app.wyzecam.com")).toHaveLength(0);
    const summary = JSON.parse(files.find((f) => f.name === "summary.json")!.text);
    for (const m of Object.values(summary.models) as { streams: { form: null; tried: unknown[] } }[]) {
      expect(m.streams.form).toBeNull();
      expect(m.streams.tried).toEqual([{ form: "android", code: "1015", answered: false }]);
    }
    // An HTTP 429 with a JSON body stops the same way.
    const http = await runPaths({ http429Android: true });
    expect(http.calls.filter((c) => c.host === "app.wyzecam.com")).toHaveLength(0);
    expect(http.calls.filter((c) => c.host === "app-core.cloud.wyze.com")).toHaveLength(4);
    const nullBody = await runPaths({ http429Android: "null" });
    expect(nullBody.calls.filter((c) => c.host === "app.wyzecam.com")).toHaveLength(0);
    await expect(runPaths({ listFails: true })).rejects.toThrow(/device list did not answer/);
  });

  it("still refuses without a TTY", () => {
    const env = { ...process.env };
    delete env.VITEST;
    delete env.CI;
    const res = spawnSync(process.execPath, [SCRIPT, "--paths"], { env, input: "", encoding: "utf8", timeout: 20_000 });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/needs a terminal/);
    expect(res.stdout).not.toMatch(/email/i);
  });

  it("still refuses under tests or CI", () => {
    for (const env of [{ VITEST: "true" }, { CI: "1" }]) {
      const res = spawnSync(process.execPath, [SCRIPT, "--paths"], { env: { PATH: process.env.PATH, ...env }, input: "", encoding: "utf8", timeout: 20_000 });
      expect(res.status).toBe(2);
      expect(res.stderr).toMatch(/never runs/);
    }
  });
});
