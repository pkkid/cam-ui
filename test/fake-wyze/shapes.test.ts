/**
 * The fake answers in Wyze's shapes: each captured response in
 * test/fixtures/wyze/ (written by `pnpm wyze:capture`, read only here) and
 * the fake's answer to the same request have the same keys and the same
 * value types, all the way down. Arrays compare as the set of their entries'
 * shapes, as the capture keeps one entry per shape. `properties.json` and
 * `properties.before.json` hold every camera's property ids and small
 * values: the fake's `property_list` for a camera of each model has the same
 * ids, each value in the captured form.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { signRequest } from "../../src/core/brands/wyze/signing";
import { DEVICES, PLAIN } from "./fixtures";
import { type FakeWyze, PATHS, startFakeWyze, wyzeHash } from "./server";

const DIR = join(import.meta.dirname, "..", "fixtures", "wyze");

type Capture = { endpoint: string; captured: string; response?: unknown; cameras?: Record<string, Record<string, string>> };

function load(file: string): Capture {
  return JSON.parse(readFileSync(join(DIR, file), "utf8")) as Capture;
}

type Shape = string | { [k: string]: Shape } | { array: string[] };

/** A captured value's shape: the script's type markers, and the enums it kept, become plain types. */
function capturedShape(v: unknown): Shape {
  if (Array.isArray(v)) return { array: [...new Set(v.map((x) => JSON.stringify(capturedShape(x))))].sort() };
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, capturedShape(x)]));
  // Event enums kept as numbers (a file `type`, a tag, `read_state`).
  if (typeof v === "number") return "number";
  if (typeof v !== "string") throw new Error(`unexpected capture value ${JSON.stringify(v)}`);
  if (v === "integer" || v === "number") return "number";
  if (v === "boolean" || v === "null") return v;
  // "string", "string:hex", ... and the enums kept as is ("1", "HL_CAM4", "P3").
  return "string";
}

/** A real value's shape, in the same terms. */
function shapeOf(v: unknown): Shape {
  if (v === null) return "null";
  if (Array.isArray(v)) return { array: [...new Set(v.map((x) => JSON.stringify(shapeOf(x))))].sort() };
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, shapeOf(x)]));
  return typeof v;
}

let wyze: FakeWyze;
let token = "";

async function post(path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const res = await fetch(`${wyze.origin}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return (await res.json()) as Record<string, unknown>;
}

function login(): Promise<Record<string, unknown>> {
  return post(PATHS.login, { email: PLAIN.email, password: wyzeHash(PLAIN.password) }, { keyid: PLAIN.keyId, apikey: PLAIN.apiKey });
}

/** A signed app-core request, as the client sends it (signing.ts). */
async function postSigned(path: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
  const signed = signRequest({ body: fields, accessToken: token, nonce: Date.now(), appVersion: "2.50.6.9", phoneId: "fake-phone" });
  const res = await fetch(`${wyze.origin}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...signed.headers }, body: signed.body });
  return (await res.json()) as Record<string, unknown>;
}

/** True when a fake property value has the form the capture kept: a small number as digits, or the hinted string. */
function sameForm(captured: string, fake: string): boolean {
  if (/^\d{1,6}$/.test(captured)) return /^\d{1,6}$/.test(fake);
  if (captured === "string:empty") return fake === "";
  if (captured === "string:digits") return /^\d+$/.test(fake);
  if (captured === "string") return fake !== "" && !/^\d+$/.test(fake);
  throw new Error(`unexpected captured property value ${captured}`);
}

/** The fields every app host request carries (the fake checks only the token). */
const app = (extra: Record<string, unknown> = {}) => ({ access_token: token, phone_id: "fake-phone", sc: "x", sv: "y", ts: 1, ...extra });

function deviceOf(model: string) {
  const d = DEVICES.find((x) => x.product_model === model && x.conn_state === 1);
  if (!d) throw new Error(`no fake device of model ${model}`);
  return d;
}

beforeAll(async () => {
  wyze = await startFakeWyze();
  token = String((await login()).access_token);
});
afterAll(async () => {
  await wyze.close();
});

const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
/** The paths capture (2026-12-10): `<model label>.get-streams.<form>.json` and `summary.json`. */
const PATHS_DIR = join(DIR, "paths");
const pathFiles = readdirSync(PATHS_DIR).filter((f) => f.endsWith(".json") && f !== "summary.json").sort();
const loadPaths = (file: string): Capture => JSON.parse(readFileSync(join(PATHS_DIR, file), "utf8")) as Capture;

describe("fake Wyze shapes match the capture", () => {
  it("has a capture for every endpoint the capture script calls", () => {
    expect(files).toEqual(expect.arrayContaining(["login.json", "get_object_list.json"]));
    expect(files.some((f) => f.startsWith("get_device_Info."))).toBe(true);
    expect(files.some((f) => f.startsWith("get_iotc_info."))).toBe(true);
    for (const f of files) expect(load(f).captured).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each(files)("%s", async (file) => {
    const cap = load(file);
    const [name, model] = file.replace(/\.json$/, "").split(".");
    let fake: Record<string, unknown>;
    if (name === "login") {
      expect(cap.endpoint).toBe(`POST ${PATHS.login}`);
      fake = await login();
    } else if (name === "get_object_list") {
      expect(cap.endpoint).toBe(`POST ${PATHS.objectList}`);
      fake = await post(PATHS.objectList, app());
      // The captured account holds only cameras; the fake's plug and lock have no captured shape.
      const data = fake.data as { device_list: { product_type: string }[] };
      data.device_list = data.device_list.filter((d) => d.product_type === "Camera");
    } else if (name === "get_device_Info" && model) {
      expect(cap.endpoint).toBe(`POST ${PATHS.deviceInfo}`);
      const d = deviceOf(model);
      fake = await post(PATHS.deviceInfo, app({ device_mac: d.mac, device_model: d.product_model }));
    } else if (name === "get_iotc_info" && model) {
      expect(cap.endpoint).toBe(`POST ${PATHS.iotcInfo}`);
      const d = deviceOf(model);
      fake = await post(PATHS.iotcInfo, app({ device_mac: d.mac, device_model: d.product_model }));
    } else if (name === "get_event_list" && model) {
      expect(cap.endpoint).toBe(`POST app-core ${PATHS.eventList} (signed)`);
      const d = deviceOf(model);
      // The capture's request: the MAC as both lists, the last 24 hours, 10 newest first.
      const now = Date.now();
      fake = await postSigned(PATHS.eventList, {
        begin_time: now - 86_400_000,
        count: 10,
        device_id_list: [d.mac],
        device_mac_list: [d.mac],
        end_time: now,
        event_tag_list: [],
        event_type: "",
        event_value_list: [],
        order_by: 2,
      });
      expect(fake.code).toBe("1");
    } else if (name === "properties" && (!model || model === "before")) {
      expect(cap.endpoint).toMatch(/^POST \/app\/v2\/device\/get_device_Info /);
      const cameras = Object.entries(cap.cameras ?? {});
      expect(cameras.length).toBeGreaterThan(0);
      for (const [label, captured] of cameras) {
        const d = deviceOf(label.split("#")[0] as string);
        const info = await post(PATHS.deviceInfo, app({ device_mac: d.mac, device_model: d.product_model }));
        const list = (info.data as { property_list: { pid: string; value: string }[] }).property_list;
        const got = Object.fromEntries(list.map((p) => [p.pid, p.value]));
        expect(Object.keys(got).sort(), label).toEqual(Object.keys(captured).sort());
        for (const [pid, value] of Object.entries(captured)) expect(sameForm(value, got[pid] ?? "\u0000"), `${label} ${pid}: ${value} vs ${got[pid]}`).toBe(true);
      }
      return;
    } else {
      throw new Error(`no fake request for ${file}: add one here`);
    }
    expect(shapeOf(fake)).toEqual(capturedShape(cap.response));
  });

  it("has a get-streams capture for each model of the paths summary, answered on the Android form", () => {
    const summary = loadPaths("summary.json") as unknown as { models: Record<string, { product_model: string; streams: { form: string | null } }> };
    expect(Object.keys(summary.models).length).toBeGreaterThan(0);
    for (const [label, m] of Object.entries(summary.models)) {
      expect(m.streams.form, label).toBe("android");
      expect(pathFiles).toContain(`${label}.get-streams.android.json`);
    }
  });

  it.each(pathFiles)("paths/%s", async (file) => {
    const cap = loadPaths(file);
    const label = file.split(".")[0] as string;
    const summary = loadPaths("summary.json") as unknown as { models: Record<string, { product_model: string }> };
    const model = summary.models[label]?.product_model;
    if (!model) throw new Error(`no model for ${file} in paths/summary.json`);
    expect(cap.endpoint).toBe(`POST app-core ${PATHS.getStreams} (android signed)`);
    const d = deviceOf(model);
    // The capture's request: one device, provider webrtc, trickle ICE.
    const fake = await postSigned(PATHS.getStreams, { device_list: [{ device_id: d.mac, device_model: d.product_model, provider: "webrtc", parameters: { use_trickle: true } }] });
    expect(fake.code).toBe("1");
    expect(shapeOf(fake)).toEqual(capturedShape(cap.response));
    // The same IoT keys, an AWS-style signed URL (loopback here), and the captured mix of TURN and STUN.
    const entry = (fake.data as { property: Record<string, number>; params: { signaling_url: string; ice_servers: { url: string; username: string }[] } }[])[0];
    const captured = (cap.response as { data: { property: Record<string, number> }[] }).data[0];
    expect(Object.keys(entry?.property ?? {}).sort()).toEqual(Object.keys(captured?.property ?? {}).sort());
    const u = new URL(entry?.params.signaling_url ?? "");
    const keys = (loadPaths("summary.json") as unknown as { models: Record<string, { streams: { amzQueryKeys: string[]; iceSchemes: Record<string, number> } }> }).models[label]?.streams;
    expect([...u.searchParams.keys()].sort()).toEqual(keys?.amzQueryKeys);
    const schemes = entry?.params.ice_servers.map((x) => x.url.split(":")[0]) ?? [];
    expect({ turn: schemes.filter((x) => x === "turn").length, stun: schemes.filter((x) => x === "stun").length }).toEqual(keys?.iceSchemes);
    expect(entry?.params.ice_servers.filter((x) => x.url.startsWith("stun:")).every((x) => x.username === "")).toBe(true);
  });

  it("the shape helpers tell different shapes apart", () => {
    expect(shapeOf({ a: 1 })).not.toEqual(capturedShape({ a: "string" }));
    expect(shapeOf({ a: 1, b: null })).not.toEqual(capturedShape({ a: "integer" }));
    expect(shapeOf([{ a: "x" }, { a: "y", b: 2 }])).not.toEqual(capturedShape([{ a: "string" }]));
    expect(shapeOf({ code: "1", n: 3, s: "" })).toEqual(capturedShape({ code: "1", n: "integer", s: "string:empty" }));
    expect(shapeOf({ tag_list: [101], type: 2 })).toEqual(capturedShape({ tag_list: [103], type: 1 }));
    expect(shapeOf({ tag_list: [] })).not.toEqual(capturedShape({ tag_list: [103] }));
    expect(sameForm("13", "7")).toBe(true);
    expect(sameForm("13", "")).toBe(false);
    expect(sameForm("string:empty", "x")).toBe(false);
    expect(sameForm("string:digits", "fake")).toBe(false);
  });
});
