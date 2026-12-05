/**
 * The capture script's redaction, run over invented Wyze responses with a
 * planted value in every field that must not survive. Nothing here reaches
 * Wyze: the capture runs against an in-memory transport, and test/setup.ts
 * blocks any Wyze host besides. Every value below is invented.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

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
};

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
function fakeWyze({ mfa }: { mfa: "none" | "totp" | "sms" }) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  let logins = 0;
  const post = async (url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    calls.push({ url, body, headers });
    const u = new URL(url);
    if (u.pathname === "/api/user/login") {
      logins++;
      if (mfa !== "none" && logins === 1) {
        return {
          mfa_options: mfa === "totp" ? ["TotpVerificationCode"] : ["PrimaryPhone"],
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
          device_sort_list: { [PLANTED.mac1]: 1, [PLANTED.hashKey]: 2 },
        },
      };
    }
    if (u.pathname === "/app/v2/device/get_device_Info") {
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

async function run(mfa: "none" | "totp" | "sms") {
  const wyze = fakeWyze({ mfa });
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
      "/user/login/sendSmsCode",
      "/app/v2/home_page/get_object_list",
      "/app/v2/device/get_device_Info",
      "/app/v2/device/get_iotc_info",
    ]);
    for (const p of paths) expect(allowed.has(p)).toBe(true);
    expect(paths.filter((p) => p === "/api/user/login")).toHaveLength(2);
    expect(paths.filter((p) => p === "/app/v2/home_page/get_object_list")).toHaveLength(1);
    // Three camera models (the second HL_CAM4 and the plug are skipped).
    const models = calls.filter((c) => c.url.endsWith("get_device_Info")).map((c) => c.body.device_model);
    expect(models).toEqual(["WYZE_CAKP2JFUS", "HL_CAM4", "WYZEDB3"]);
    // The password goes out hashed, never plain.
    for (const c of calls) expect(JSON.stringify(c.body)).not.toContain(PLANTED.password);
  });

  it("keeps the enums Cam UI maps", async () => {
    const { files } = await run("totp");
    const byName = Object.fromEntries(files.map((f) => [f.name, JSON.parse(f.text)]));
    expect(byName["login.json"].response.mfa_options).toEqual(["TotpVerificationCode"]);
    const list = byName["get_object_list.json"].response;
    expect(list.code).toBe("1");
    const models = list.data.device_list.map((d: { product_model: string }) => d.product_model);
    expect(new Set(models)).toEqual(new Set(["WYZE_CAKP2JFUS", "HL_CAM4", "WYZEDB3", "WLPP1CFH"]));
    expect(list.data.device_list[0].product_type).toBe("Camera");
    expect(list.data.device_list[0].mac).toBe("string:hex");
    expect(list.data.device_list[0].device_params.ip).toBe("string:ipv4");
    expect(list.data.device_list[0].device_params.camera_thumbnails.thumbnails_url).toBe("string:url");
    expect(list.data.device_sort_list).toEqual({ "<key>": "integer" });
    const info = byName["get_device_Info.HL_CAM4.json"].response;
    expect(info.data.property_list).toContainEqual({ pid: "P3", value: "3", ts: "integer" });
    expect(info.data.property_list).toContainEqual({ pid: "P1", value: 2, ts: "integer" });
    expect(info.data.property_list).toContainEqual({ pid: "P1612", value: "string", ts: "integer" });
    expect(byName["get_iotc_info.WYZEDB3.json"].response).toEqual({ code: "2001", msg: "string", data: {} });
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
    expect(() => cap.assertClean(text, [PLANTED.accessToken], new Set())).toThrow(/Refusing to write/);
    const text2 = JSON.stringify({ response: { name: PLANTED.nickname1 } });
    expect(() => cap.assertClean(text2, [], new Set([PLANTED.nickname1]))).toThrow(/Refusing to write/);
    // A kept enum that Wyze returned is fine.
    expect(() => cap.assertClean(JSON.stringify({ product_model: "WYZE_CAKP2JFUS" }), [], new Set(["WYZE_CAKP2JFUS"]))).not.toThrow();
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
