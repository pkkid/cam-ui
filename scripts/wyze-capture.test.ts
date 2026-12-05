/**
 * The capture script's redaction, run over invented Wyze responses with a
 * planted value in every field that must not survive, and over the fake
 * Wyze's responses. Nothing here reaches Wyze: the capture runs against an
 * in-memory transport or the loopback fake, and test/setup.ts blocks any
 * Wyze host besides. Every value below is invented.
 */
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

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
      "/user/login",
      "/user/login/sendSmsCode",
      "/app/v2/home_page/get_object_list",
      "/app/v2/device/get_device_Info",
      "/app/v2/device/get_iotc_info",
    ]);
    for (const p of paths) expect(allowed.has(p)).toBe(true);
    expect(paths.filter((p) => p === "/api/user/login")).toHaveLength(1);
    expect(paths.filter((p) => p === "/app/v2/home_page/get_object_list")).toHaveLength(1);
    // Three camera models (the second HL_CAM4 and the plug are skipped).
    const models = calls.filter((c) => c.url.endsWith("get_device_Info")).map((c) => c.body.device_model);
    expect(models).toEqual(["WYZE_CAKP2JFUS", "HL_CAM4", "WYZEDB3"]);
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
    expect(list.data.device_list[0].device_params.camera_thumbnails.thumbnails_url).toBe("string:url");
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
      expect(["auth-prod.api.wyze.com", "api.wyzecam.com"]).toContain(u.hostname);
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
        expect(wyze.count("/app/v2/device/get_device_Info")).toBe(cap.MAX_MODELS);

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
