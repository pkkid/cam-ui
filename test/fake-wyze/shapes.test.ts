/**
 * The fake answers in Wyze's shapes: each captured response in
 * test/fixtures/wyze/ (written by `pnpm wyze:capture`, read only here) and
 * the fake's answer to the same request have the same keys and the same
 * value types, all the way down. Arrays compare as the set of their entries'
 * shapes, as the capture keeps one entry per shape.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEVICES, PLAIN } from "./fixtures";
import { type FakeWyze, PATHS, startFakeWyze, wyzeHash } from "./server";

const DIR = join(import.meta.dirname, "..", "fixtures", "wyze");

type Capture = { endpoint: string; captured: string; response: unknown };

function load(file: string): Capture {
  return JSON.parse(readFileSync(join(DIR, file), "utf8")) as Capture;
}

type Shape = string | { [k: string]: Shape } | { array: string[] };

/** A captured value's shape: the script's type markers, and the enums it kept, become plain types. */
function capturedShape(v: unknown): Shape {
  if (Array.isArray(v)) return { array: [...new Set(v.map((x) => JSON.stringify(capturedShape(x))))].sort() };
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, capturedShape(x)]));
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
    } else {
      throw new Error(`no fake request for ${file}: add one here`);
    }
    expect(shapeOf(fake)).toEqual(capturedShape(cap.response));
  });

  it("the shape helpers tell different shapes apart", () => {
    expect(shapeOf({ a: 1 })).not.toEqual(capturedShape({ a: "string" }));
    expect(shapeOf({ a: 1, b: null })).not.toEqual(capturedShape({ a: "integer" }));
    expect(shapeOf([{ a: "x" }, { a: "y", b: 2 }])).not.toEqual(capturedShape([{ a: "string" }]));
    expect(shapeOf({ code: "1", n: 3, s: "" })).toEqual(capturedShape({ code: "1", n: "integer", s: "string:empty" }));
  });
});
