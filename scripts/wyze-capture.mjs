#!/usr/bin/env node
/**
 * Read-only capture of Wyze response shapes (docs/wyze-api/captures.md).
 *
 *   pnpm wyze:capture
 *
 * Run by the maintainer only, on a terminal. Never by tests, CI or agents.
 * It asks for email, password, Key ID and API Key (and a second-factor code
 * when Wyze asks), signs in once, then calls only `get_object_list`;
 * `get_device_Info`, `get_iotc_info` and `get_event_list` (last 24 hours, a
 * few events) for one camera of each model; and `get_device_Info` for every
 * other camera, keeping only its `property_list`. Every response is reduced
 * to its shape: each value becomes its type, except the enums Cam UI maps
 * (product model and type, property ids with small numeric values, error
 * codes, second-factor kinds, event types and tags, media kinds). Tokens,
 * names, MACs, IPs, ids, times and URLs never reach the output. A final
 * check refuses to write anything if anything other than a type or an
 * allowed enum would be written (see checkShape and checkProperties). Shapes
 * go to test/fixtures/wyze/ for the maintainer to review and commit.
 *
 *   pnpm wyze:capture --diff <a> <b>
 *
 * Compares two `properties.json` files (or folders holding one) offline and
 * prints, per camera, which property ids changed value. Each capture also
 * keeps the previous `properties.json` as `properties.before.json` and
 * prints that diff, so two runs with a setting toggled in between show its id.
 *
 * Standalone on purpose: no app code, so a bug elsewhere cannot leak here,
 * and nothing in the app can call this. Written fresh; no AGPL code.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = join(ROOT, "test", "fixtures", "wyze");

const AUTH_HOST = "https://auth-prod.api.wyze.com";
const API_HOST = "https://api.wyzecam.com";
/** The newer host Wyze's app uses for events; requests are signed. */
const APP_CORE_HOST = "https://app-core.cloud.wyze.com";
const APP_NAME = "com.hualai.WyzeCam";
const APP_VERSION = "2.50.0";
// Public constants of the Wyze app that every open client sends; not secrets.
// `sc`/`sv` for the list and P2P calls as go2rtc v1.10.0 sends them;
// get_device_Info has its own pair.
const SC_SV = {
  default: { sc: "9f275790cab94a72bd206c8876429f3c", sv: "9d74946e652647e9b6c9d59326aef104" },
  get_device_Info: { sc: "01dd431d098546f9baf5233724fa2ee2", sv: "0bc2c3bedf6c4be688754c9ad42bbf2e" },
  // The pair wyzeapy sends for the unsigned v2 event list.
  get_event_list: { sc: "9f275790cab94a72bd206c8876429f3c", sv: "782ced6909a44d92a1f70d582bbe88be" },
};
/**
 * Public constants of the Wyze Android app for signed requests, as wyzeapy
 * and wyze-sdk describe them (read for behaviour only): the app id, its
 * app info string, and the signing secret. Not secrets of the account. The
 * same values and scheme as the app's client (src/core/brands/wyze/signing.ts,
 * app version DEFAULT_APP_VERSION), so the capture checks what the app sends.
 */
const SIGNED_APP_ID = "9319141212m2ik";
const SIGNED_APP_INFO = "wyze_android_2.50.6.9";
const SIGNING_SECRET = "wyze_app_secret_key_132";
/** The Wyze app's public key for the auth host; the second-factor calls send it. */
const AUTH_APP_KEY = "RckMFKbsds5p6QY3COEXc2ABwNTYY0q18ziEiSEm";

/** At most this many camera models get the two per-camera calls. */
export const MAX_MODELS = 8;
/** Events asked per camera model, over the last 24 hours. */
export const EVENT_COUNT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Gap between requests: about 20 a minute, under Wyze's ~30. */
const GAP_MS = 3000;

// ---------------------------------------------------------------------------
// Redaction

/** Second-factor kinds Wyze is known to offer. Any other kind is written as its type. */
export const MFA_KINDS = new Set(["TotpVerificationCode", "PrimaryPhone", "Email"]);

const idLike = (v) => (/[0-9A-Fa-f]{8,}/.test(v) && /\d/.test(v)) || /\d{6,}/.test(v);
const isCode = (v) => (typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 1_000_000) || (typeof v === "string" && /^-?\d{1,6}$/.test(v));
/** Models are Wyze's upper-case codes: WYZEC1-JZ, HL_CAM4, WYZE_CAKP2JFUS. */
const isModel = (v) => typeof v === "string" && /^[A-Z][A-Z0-9_-]{1,23}$/.test(v) && !idLike(v);
/** Product types are one capitalised word: Camera, Doorbell. */
const isTypeWord = (v) => typeof v === "string" && /^[A-Z][A-Za-z]{1,23}$/.test(v);
/** A media type: image/jpeg, video/mp4. */
const isMime = (v) => typeof v === "string" && /^(image|video|audio|application)\/[a-z0-9.+-]{1,24}$/.test(v);

/**
 * The enums Cam UI maps, by field, each with the only values it keeps. These
 * fields are set by Wyze, never typed by the account owner.
 */
const ENUM_FIELDS = {
  product_model: isModel,
  device_model: isModel,
  product_type: isTypeWord,
  code: isCode,
  errorCode: isCode,
  error_code: isCode,
  mfa_options: (v) => MFA_KINDS.has(v),
  mfa_type: (v) => MFA_KINDS.has(v),
};

/**
 * Event enums (get_event_list): type, category and tag codes, the file entry
 * kind (image or video) and its media type. Small numbers or a MIME only, and
 * only inside an `event_list`, so a generic `type` elsewhere stays a type.
 */
const EVENT_FIELDS = {
  event_value: isCode,
  event_category: isCode,
  event_type: isCode,
  event_tag: isCode,
  tag_list: isCode,
  tag: isCode,
  type: isCode,
  file_type: isCode,
  media_type: isCode,
  read_state: isCode,
  content_type: isMime,
  mime_type: isMime,
};

/** True when `value` is kept as is under field `key` (event fields only `inEvent`). */
export function keepEnum(key, value, inEvent = false) {
  const test = Object.hasOwn(ENUM_FIELDS, key) ? ENUM_FIELDS[key] : inEvent && Object.hasOwn(EVENT_FIELDS, key) ? EVENT_FIELDS[key] : null;
  return test !== null && test(value);
}

/** True for a value under an `event_list` (paths from `redact`, or the flag `leaves` carries). */
const underEvents = (path) => path.includes(".event_list[");

/** A property value worth keeping: a small number (1 on, 2 off, 3 auto). */
function isPropertyValue(value) {
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) < 1000;
  return typeof value === "string" && /^-?\d{1,3}$/.test(value);
}

/** A property id: P1, P13, P1047. */
function isPropertyId(value) {
  return typeof value === "string" && /^P\d{1,5}$/.test(value);
}

/** This script's own failures. Their messages are fixed text and safe to print. */
export class CaptureError extends Error {}

/**
 * Object keys are kept when they read like Wyze field names (lower-case
 * start, no digit pairs: `device_list`, `errorCode`, `p2p_id`) or property
 * ids (`P3`), and contain no value Wyze returned outside an enum field (a
 * camera name or group id used in a map key). Anything else becomes `<key>`.
 * `blocked` holds those values, lower-cased (see `leaves`).
 */
export function safeKey(key, blocked = []) {
  const lower = key.toLowerCase();
  // Short values match a whole key part (den in room_den or roomDen); longer ones any substring.
  const parts = new Set(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]+/));
  parts.add(lower);
  for (const b of blocked) if (b.length >= 4 ? lower.includes(b) : parts.has(b)) return "<key>";
  if (isPropertyId(key)) return key;
  if (!/^[a-z][A-Za-z0-9_]{0,47}$/.test(key) || idLike(key) || /\d\d/.test(key)) return "<key>";
  return key;
}

/** Type markers `typeOf` writes. Any other string in the output must be a kept enum. */
const TYPE_MARKERS = new Set(["null", "boolean", "integer", "number", "string", "string:empty", "string:ipv4", "string:url", "string:digits", "string:hex", "undefined", "bigint", "symbol", "function"]);
/** File extensions a URL's type keeps (`string:url:mp4`), so the media kind survives without the URL. */
const URL_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif", "mp4", "m3u8", "ts", "mov", "aac", "wav"];
for (const ext of URL_EXTENSIONS) TYPE_MARKERS.add(`string:url:${ext}`);

function urlExtension(value) {
  try {
    const m = /\.([A-Za-z0-9]{1,5})$/.exec(new URL(value).pathname);
    const ext = m ? m[1].toLowerCase() : null;
    return ext && URL_EXTENSIONS.includes(ext) ? ext : null;
  } catch {
    return null;
  }
}

/** The type of a value, with a format hint that never carries the value. */
export function typeOf(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "string") {
    if (value === "") return "string:empty";
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return "string:ipv4";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      const ext = urlExtension(value);
      return ext ? `string:url:${ext}` : "string:url";
    }
    if (/^-?\d+$/.test(value)) return "string:digits";
    if (/^[0-9A-Fa-f]+$/.test(value)) return "string:hex";
    return "string";
  }
  return typeof value;
}

/**
 * Replaces every value with its type, keeping only allowed enums. Arrays keep
 * one entry per distinct shape, so a list of twenty cameras of three models
 * becomes about three entries. `blocked` drops names used in keys; `kept`
 * maps the output path of every value kept as is to that value, for
 * `checkShape`.
 */
export function redact(value, key = "", blocked = [], kept = new Map(), path = "$") {
  if (Array.isArray(value)) {
    const out = [];
    const seen = new Set();
    for (const item of value) {
      const at = `${path}[${out.length}]`;
      const mine = new Map();
      const shaped = keepEnum(key, item, underEvents(at)) ? (mine.set(at, item), item) : redact(item, "", blocked, mine, at);
      const sig = JSON.stringify(shaped);
      if (!seen.has(sig)) {
        seen.add(sig);
        out.push(shaped);
        for (const [k, v] of mine) kept.set(k, v);
      }
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const isProperty = isPropertyId(value.pid);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const name = safeKey(k, blocked);
      const at = `${path}.${name}`;
      const keep = (isProperty && k === "pid") || (isProperty && k === "value" && isPropertyValue(v)) || keepEnum(k, v, underEvents(at));
      if (keep) {
        out[name] = v;
        kept.set(at, v);
      } else out[name] = redact(v, k, blocked, kept, at);
    }
    return out;
  }
  return typeOf(value);
}

/**
 * Walks a raw response and adds to `into` (lower-cased) every string and
 * number value Wyze returned outside an enum field: no key may contain one.
 * Each occurrence counts on its own, so a camera named "camera" is blocked
 * even though `Camera` is also a product type.
 */
export function leaves(value, into = new Set(), key = "", parent = null, inEvent = false) {
  if (Array.isArray(value)) for (const v of value) leaves(v, into, key, null, inEvent || key === "event_list");
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) leaves(v, into, k, value, inEvent);
  } else if (typeof value === "string" || typeof value === "number") {
    const isEnum = keepEnum(key, value, inEvent) || (key === "pid" && parent !== null && isPropertyId(value));
    if (!isEnum) into.add(String(value).toLowerCase());
  }
  return into;
}

/**
 * The output allowlist. Every leaf must be a type marker, or exactly the
 * value redaction kept at that path, still enum-shaped; every key must be
 * `<key>` or a field name that holds no blocked value. Throws otherwise.
 */
export function checkShape(shape, kept, blocked, path = "$") {
  const fail = () => {
    throw new CaptureError("Refusing to write: a value Wyze returned would appear in the output.");
  };
  if (Array.isArray(shape)) shape.forEach((v, i) => checkShape(v, kept, blocked, `${path}[${i}]`));
  else if (shape !== null && typeof shape === "object") {
    for (const [k, v] of Object.entries(shape)) {
      if (k !== "<key>" && safeKey(k, blocked) !== k) fail();
      checkShape(v, kept, blocked, `${path}.${k}`);
    }
  } else if (TYPE_MARKERS.has(shape)) {
    // A type, never a value.
  } else if (kept.get(path) !== shape || !(isAnyEnum(shape) || isPropertyId(shape) || isPropertyValue(shape))) fail();
}

const isAnyEnum = (t) => isModel(t) || isTypeWord(t) || isCode(t) || MFA_KINDS.has(t) || isMime(t);

/** Throws if anything the maintainer typed, or a token, appears anywhere in `text`. */
export function assertNoSecrets(text, secrets) {
  const lower = text.toLowerCase();
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 4 && lower.includes(s.toLowerCase())) {
      throw new CaptureError("Refusing to write: a sign-in value or token would appear in the output.");
    }
  }
}

// ---------------------------------------------------------------------------
// Properties of every camera, for diffing two runs

/** A camera's label in properties.json: its model (or `unknown`) and its place among that model's cameras. */
const isCameraLabel = (label) => {
  const m = /^(.+)#\d{1,5}$/.exec(label);
  return m !== null && (m[1] === "unknown" || isModel(m[1]));
};

/**
 * Reduces `get_device_Info` answers to `{ "<model>#<n>": { P3: "1", P1612: "string" } }`:
 * property ids, and each value only when it is a small number (else its type).
 * `cameras` is `[{ model, mac, info }]`; cameras of one model are numbered in
 * MAC order, so the same camera has the same label in every run. The MAC is
 * used only for that order and never written. A camera whose answer has no
 * `property_list` (a failed read) is left out, not written as empty. A model
 * that is also a value Wyze returned elsewhere (`blocked`: a camera named
 * like its model) is written as `unknown`.
 */
export function propertySnapshot(cameras, blocked = []) {
  const blockedSet = new Set(blocked);
  const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const sorted = [...cameras].sort((a, b) => order(String(a.model), String(b.model)) || order(a.mac, b.mac));
  const count = new Map();
  const out = {};
  for (const c of sorted) {
    const model = isModel(c.model) && !blockedSet.has(c.model.toLowerCase()) ? c.model : "unknown";
    const n = (count.get(model) ?? 0) + 1;
    count.set(model, n);
    const list = c.info?.data?.property_list;
    if (!Array.isArray(list)) continue;
    const props = {};
    for (const p of list) {
      if (!p || !isPropertyId(p.pid)) continue;
      props[p.pid] = isPropertyValue(p.value) ? p.value : typeOf(p.value);
    }
    out[`${model}#${n}`] = Object.fromEntries(Object.entries(props).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1))));
  }
  return out;
}

/** The allowlist for properties.json: labels, property ids, small numbers and type markers only. */
export function checkProperties(file) {
  const fail = () => {
    throw new CaptureError("Refusing to use: a properties file holds something other than ids and small values.");
  };
  if (!file || typeof file !== "object" || !file.cameras || typeof file.cameras !== "object" || Array.isArray(file.cameras)) fail();
  for (const [label, props] of Object.entries(file.cameras)) {
    if (!isCameraLabel(label) || !props || typeof props !== "object" || Array.isArray(props)) fail();
    for (const [pid, value] of Object.entries(props)) {
      if (!isPropertyId(pid)) fail();
      if (!(isPropertyValue(value) || TYPE_MARKERS.has(value))) fail();
    }
  }
  return file;
}

/** Lines naming, per camera, the property ids whose value differs between `a` and `b`. */
export function diffProperties(a, b) {
  checkProperties(a);
  checkProperties(b);
  const labels = [...new Set([...Object.keys(a.cameras), ...Object.keys(b.cameras)])].sort();
  const lines = [];
  for (const label of labels) {
    const pa = a.cameras[label];
    const pb = b.cameras[label];
    if (!pa || !pb) {
      lines.push(`${label}: only in ${pa ? "the first" : "the second"} file`);
      continue;
    }
    const ids = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
    const show = (v) => (v === undefined ? "(none)" : String(v));
    const changed = ids.filter((id) => String(pa[id]) !== String(pb[id])).map((id) => `${id} ${show(pa[id])} -> ${show(pb[id])}`);
    lines.push(`${label}: ${changed.length ? changed.join(", ") : "no change"}`);
  }
  return lines;
}

/** Reads a properties.json (or the one in a folder) and checks it before anything is printed. */
export function readProperties(path) {
  const file = existsSync(path) && statSync(path).isDirectory() ? join(path, "properties.json") : path;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new CaptureError("Could not read a properties file.");
  }
  return checkProperties(parsed);
}

// ---------------------------------------------------------------------------
// Wyze calls (only these kinds)

/** Wyze's login takes the password as MD5 applied three times, in hex. */
export function hashPassword(password) {
  let h = password;
  for (let i = 0; i < 3; i++) h = createHash("md5").update(h).digest("hex");
  return h;
}

function appBody(endpoint, accessToken, phoneId, extra = {}) {
  return {
    access_token: accessToken,
    phone_id: phoneId,
    app_name: APP_NAME,
    app_ver: `${APP_NAME}___${APP_VERSION}`,
    app_version: APP_VERSION,
    phone_system_type: 1,
    ...(SC_SV[endpoint] ?? SC_SV.default),
    ts: Date.now(),
    ...extra,
  };
}

/**
 * The signed-request headers for the app-core host, as public clients
 * describe the Wyze app's: HMAC-MD5 over the exact body text, keyed with the
 * MD5 (hex) of the access token followed by the app's signing secret; the
 * request id is the MD5 of the MD5 of the nonce. Written fresh.
 */
export function signedHeaders(bodyText, accessToken, phoneId, nonce) {
  const md5 = (t) => createHash("md5").update(t).digest("hex");
  const key = md5(`${accessToken}${SIGNING_SECRET}`);
  return {
    appid: SIGNED_APP_ID,
    appinfo: SIGNED_APP_INFO,
    phoneid: phoneId,
    access_token: accessToken,
    requestid: md5(md5(String(nonce))),
    signature2: createHmac("md5", key).update(bodyText).digest("hex"),
    "user-agent": SIGNED_APP_INFO,
  };
}

/** True when an event list answer carries a list (possibly empty). */
const eventsOk = (r) => Array.isArray(r?.data?.event_list);

/** The real transport: one POST, JSON in and out (a string body is sent as is). Errors never include the body or headers. */
export async function httpPost(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "cam-ui-capture", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    // Never replay a request carrying the sign-in somewhere else.
    redirect: "error",
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { _not_json: true, _http_status: res.status };
  }
}

const isCamera = (d) => /cam|doorbell|flood/i.test(`${d.product_type ?? ""}`);

/**
 * The capture itself. `ask(question, { hidden })` reads a line, `post(url,
 * body, headers)` sends one request, `log` prints progress (never values),
 * `wait(ms)` spaces requests. Returns the files to write, already checked.
 */
export async function capture({ ask, post, log = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const email = (await ask("Wyze email: ")).trim();
  const password = await ask("Wyze password: ", { hidden: true });
  const keyId = (await ask("Key ID: ", { hidden: true })).trim();
  const apiKey = (await ask("API Key: ", { hidden: true })).trim();
  const phoneId = randomUUID();
  const secrets = [email, password, hashPassword(password), keyId, apiKey, phoneId];
  const blocked = new Set();
  const files = [];
  const record = (name, endpoint, response) => {
    leaves(response, blocked);
    files.push({ name, endpoint, raw: response });
  };

  // Sign in once, as go2rtc v1.10.0 does. Never retried; a second call
  // happens only to send the code Wyze asked for. The second-factor calls
  // follow wyze-sdk: the app key header, and the code goes to /user/login.
  const authHeaders = { keyid: keyId, apikey: apiKey };
  const mfaHeaders = { "x-api-key": AUTH_APP_KEY };
  const loginBody = { email, password: hashPassword(password) };
  log("Signing in...");
  let login = await post(`${AUTH_HOST}/api/user/login`, loginBody, authHeaders);
  record("login.json", "POST /api/user/login", login);

  const options = Array.isArray(login?.mfa_options) ? login.mfa_options : [];
  if (!login?.access_token && options.length > 0) {
    log(`Wyze asks for a second factor: ${options.filter((o) => MFA_KINDS.has(o)).join(", ") || "a kind this script does not know"}.`);
    let verify;
    if (options.includes("TotpVerificationCode")) {
      const appId = login?.mfa_details?.totp_apps?.[0]?.app_id;
      if (appId) secrets.push(String(appId));
      verify = { mfa_type: "TotpVerificationCode", verification_id: appId };
    } else if (options.includes("PrimaryPhone")) {
      await wait(GAP_MS);
      const params = new URLSearchParams({ mfaPhoneType: "Primary", sessionId: login.sms_session_id ?? "", userId: login.user_id ?? "" });
      const sms = await post(`${AUTH_HOST}/user/login/sendSmsCode?${params}`, {}, mfaHeaders);
      record("login-sms.json", "POST /user/login/sendSmsCode", sms);
      verify = { mfa_type: "PrimaryPhone", verification_id: sms?.session_id };
    } else {
      log("No second-factor kind this script knows. The login shape is saved; stopping.");
      return finish(files, secrets, [...blocked]);
    }
    const code = (await ask("Code: ", { hidden: true })).trim();
    secrets.push(code);
    await wait(GAP_MS);
    login = await post(`${AUTH_HOST}/user/login`, { ...loginBody, ...verify, verification_code: code }, mfaHeaders);
    record("login-verified.json", "POST /user/login (with code)", login);
  }

  const accessToken = login?.access_token;
  if (!accessToken) {
    log("Sign-in did not return a token. The response shape is saved; stopping (no retry).");
    return finish(files, secrets, [...blocked]);
  }
  secrets.push(accessToken);
  if (login.refresh_token) secrets.push(login.refresh_token);
  if (login.user_id) secrets.push(String(login.user_id));

  log("Listing devices...");
  await wait(GAP_MS);
  const list = await post(`${API_HOST}/app/v2/home_page/get_object_list`, appBody("get_object_list", accessToken, phoneId));
  record("get_object_list.json", "POST /app/v2/home_page/get_object_list", list);

  const devices = Array.isArray(list?.data?.device_list) ? list.data.device_list : [];
  const byModel = new Map();
  for (const d of devices) {
    if (!isCamera(d) || typeof d.product_model !== "string" || !d.mac) continue;
    if (!byModel.has(d.product_model)) byModel.set(d.product_model, d);
  }
  const picked = [...byModel.values()].slice(0, MAX_MODELS);
  const cameras = devices.filter((d) => isCamera(d) && typeof d.product_model === "string" && d.mac);
  log(`${devices.length} devices, ${cameras.length} cameras, ${byModel.size} camera models; capturing ${picked.length} models.`);

  const infos = new Map();
  for (const d of picked) {
    const model = d.product_model;
    const tag = isModel(model) ? model.replace(/[^A-Za-z0-9_-]/g, "_") : `model${picked.indexOf(d) + 1}`;
    const extra = { device_mac: d.mac, device_model: model };
    await wait(GAP_MS);
    const info = await post(`${API_HOST}/app/v2/device/get_device_Info`, appBody("get_device_Info", accessToken, phoneId, extra));
    record(`get_device_Info.${tag}.json`, "POST /app/v2/device/get_device_Info", info);
    infos.set(d, info);
    await wait(GAP_MS);
    const iotc = await post(`${API_HOST}/app/v2/device/get_iotc_info`, appBody("get_iotc_info", accessToken, phoneId, extra));
    record(`get_iotc_info.${tag}.json`, "POST /app/v2/device/get_iotc_info", iotc);

    // Events over the last 24 hours: first the app-core host, signed, as the
    // Wyze app calls it; if that does not answer a list, the unsigned v2 call
    // public clients use, so the maintainer's one run shows both.
    const end = Date.now();
    const range = { begin_time: end - DAY_MS, end_time: end, count: EVENT_COUNT, order_by: 2, event_value_list: [], event_tag_list: [] };
    const nonce = Date.now();
    // Keys sorted, as the app's client sends them.
    const fields = { device_id_list: [d.mac], device_mac_list: [d.mac], event_type: "", ...range, nonce: String(nonce) };
    const signedBody = JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1))));
    const headers = signedHeaders(signedBody, accessToken, phoneId, nonce);
    secrets.push(headers.signature2, headers.requestid);
    await wait(GAP_MS);
    const events = await post(`${APP_CORE_HOST}/app/v4/device/get_event_list`, signedBody, headers);
    record(`get_event_list.${tag}.json`, "POST app-core /app/v4/device/get_event_list (signed)", events);
    if (!eventsOk(events)) {
      await wait(GAP_MS);
      const v2 = await post(
        `${API_HOST}/app/v2/device/get_event_list`,
        appBody("get_event_list", accessToken, phoneId, { device_mac: "", device_mac_list: [d.mac], event_type: "", ...range }),
      );
      record(`get_event_list_v2.${tag}.json`, "POST /app/v2/device/get_event_list", v2);
    }
    log(`  ${tag}: done`);
  }

  // Every other camera's properties, so two runs can be diffed per camera.
  const rest = cameras.filter((d) => !infos.has(d));
  if (rest.length > 0) log(`Reading properties of ${rest.length} more cameras...`);
  for (const d of rest) {
    await wait(GAP_MS);
    const info = await post(`${API_HOST}/app/v2/device/get_device_Info`, appBody("get_device_Info", accessToken, phoneId, { device_mac: d.mac, device_model: d.product_model }));
    leaves(info, blocked);
    infos.set(d, info);
  }
  const properties = propertySnapshot(cameras.filter((d) => infos.has(d)).map((d) => ({ model: d.product_model, mac: String(d.mac), info: infos.get(d) })), [...blocked]);

  return finish(files, secrets, [...blocked], properties);
}

/**
 * Redacts every response once all of them are in, so a name returned in one
 * response is dropped as a key in another, then checks each file.
 */
function finish(files, secrets, blocked, properties = null) {
  const captured = new Date().toISOString().slice(0, 10);
  const out = files.map(({ name, endpoint, raw }) => {
    const kept = new Map();
    const response = redact(raw, "", blocked, kept);
    checkShape(response, kept, blocked);
    const text = `${JSON.stringify({ endpoint, captured, response }, null, 2)}\n`;
    assertNoSecrets(text, secrets);
    return { name, text };
  });
  if (properties) {
    const file = checkProperties({ endpoint: "POST /app/v2/device/get_device_Info (property_list, every camera)", captured, cameras: properties });
    const text = `${JSON.stringify(file, null, 2)}\n`;
    assertNoSecrets(text, secrets);
    out.push({ name: "properties.json", text });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Terminal

/**
 * Reads one line from the terminal in raw mode, echoing nothing (hidden) or
 * the typed characters. No readline: nothing redraws the input on resize and
 * nothing keeps a history. Ctrl-C and Ctrl-D stop the script.
 */
export function askTty(question, { hidden = false } = {}, stdin = process.stdin, stdout = process.stdout) {
  return new Promise((resolveAnswer, reject) => {
    let line = "";
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    const done = (err) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (err) reject(err);
      else resolveAnswer(line);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003" || ch === "\u0004") return done(new CaptureError("Stopped."));
        if (ch === "\u007f" || ch === "\b") {
          if (line.length > 0) {
            line = line.slice(0, -1);
            if (!hidden) stdout.write("\b \b");
          }
        } else if (ch >= " ") {
          line += ch;
          if (!hidden) stdout.write(ch);
        }
      }
    };
    stdin.on("data", onData);
    stdin.resume();
  });
}

export function refuseReason(env = process.env, stdin = process.stdin, stdout = process.stdout) {
  if (env.VITEST || env.CI) return "wyze:capture never runs under tests or CI.";
  if (!stdin.isTTY || !stdout.isTTY) return "wyze:capture needs a terminal: it asks for the sign-in interactively.";
  return null;
}

/** `--diff <a> <b>`: offline, reads two checked properties files. Exit code 2 on bad use. */
function diffMain(args) {
  if (args.length !== 2) {
    process.stderr.write("usage: pnpm wyze:capture --diff <a> <b>\n");
    process.exitCode = 2;
    return;
  }
  try {
    const lines = diffProperties(readProperties(args[0]), readProperties(args[1]));
    process.stdout.write(`${lines.join("\n")}\n`);
  } catch (err) {
    process.stderr.write(`wyze:capture --diff failed: ${err instanceof CaptureError ? err.message : "could not compare the files"}\n`);
    process.exitCode = 1;
  }
}

async function main(argv = process.argv.slice(2)) {
  const at = argv.indexOf("--diff");
  if (at !== -1) return diffMain(argv.slice(at + 1));
  const reason = refuseReason();
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(
    "Read-only Wyze capture. Signs in once, then calls get_object_list; get_device_Info, get_iotc_info\n" +
      `and get_event_list for one camera of each model (up to ${MAX_MODELS}); and get_device_Info for every\n` +
      `other camera, keeping only property ids and small values. Nothing is changed on any camera.\n` +
      `Redacted shapes go to ${OUT_DIR}. The password is not stored.\n\n`,
  );
  try {
    const files = await capture({ ask: askTty, post: httpPost, log: (m) => process.stdout.write(`${m}\n`) });
    mkdirSync(OUT_DIR, { recursive: true });
    const current = join(OUT_DIR, "properties.json");
    const before = join(OUT_DIR, "properties.before.json");
    const hadPrevious = existsSync(current) && files.some((f) => f.name === "properties.json");
    if (hadPrevious) renameSync(current, before);
    for (const f of files) writeFileSync(join(OUT_DIR, f.name), f.text);
    process.stdout.write(`\nWrote ${files.length} files to test/fixtures/wyze/. Review with git diff before committing.\n`);
    if (hadPrevious) {
      try {
        const lines = diffProperties(readProperties(before), readProperties(current));
        process.stdout.write(`\nProperty changes since the previous run (properties.before.json):\n${lines.join("\n")}\n`);
      } catch {
        process.stdout.write("\nThe previous properties.json could not be compared.\n");
      }
    }
  } catch (err) {
    // Only this script's own fixed messages; anything else (network, fetch)
    // may quote a header or URL, so it gets a fixed line.
    const message = err instanceof CaptureError ? err.message : "a request or response failed";
    process.stderr.write(`wyze:capture failed: ${message}. Nothing was written.\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
