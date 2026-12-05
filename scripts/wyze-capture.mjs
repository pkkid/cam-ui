#!/usr/bin/env node
/**
 * Read-only capture of Wyze response shapes (docs/wyze-api/captures.md).
 *
 *   pnpm wyze:capture
 *
 * Run by the maintainer only, on a terminal. Never by tests, CI or agents.
 * It asks for email, password, Key ID and API Key (and a second-factor code
 * when Wyze asks), signs in once, then calls only `get_object_list`, and
 * `get_device_Info` and `get_iotc_info` for one camera of each model. Every
 * response is reduced to its shape: each value becomes its type, except the
 * enums Cam UI maps (product model and type, property ids with small numeric
 * values, error codes, second-factor kinds). Tokens, names, MACs, IPs, ids
 * and URLs never reach the output. A final check refuses to write anything
 * if anything other than a type or an allowed enum would be written
 * (see checkShape). Shapes go to test/fixtures/wyze/ for the maintainer to
 * review and commit.
 *
 * Standalone on purpose: no app code, so a bug elsewhere cannot leak here,
 * and nothing in the app can call this. Written fresh; no AGPL code.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = join(ROOT, "test", "fixtures", "wyze");

const AUTH_HOST = "https://auth-prod.api.wyze.com";
const API_HOST = "https://api.wyzecam.com";
const APP_NAME = "com.hualai.WyzeCam";
const APP_VERSION = "2.50.0";
// Public constants of the Wyze app that every open client sends; not secrets.
// `sc`/`sv` for the list and P2P calls as go2rtc v1.10.0 sends them;
// get_device_Info has its own pair.
const SC_SV = {
  default: { sc: "9f275790cab94a72bd206c8876429f3c", sv: "9d74946e652647e9b6c9d59326aef104" },
  get_device_Info: { sc: "01dd431d098546f9baf5233724fa2ee2", sv: "0bc2c3bedf6c4be688754c9ad42bbf2e" },
};
/** The Wyze app's public key for the auth host; the second-factor calls send it. */
const AUTH_APP_KEY = "RckMFKbsds5p6QY3COEXc2ABwNTYY0q18ziEiSEm";

/** At most this many camera models get the two per-camera calls. */
export const MAX_MODELS = 8;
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

/** True when `value` is kept as is under field `key`. */
export function keepEnum(key, value) {
  const test = Object.hasOwn(ENUM_FIELDS, key) ? ENUM_FIELDS[key] : null;
  return test !== null && test(value);
}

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
 * `blocked` holds those values, lower-cased (see `blockedValues`).
 */
export function safeKey(key, blocked = []) {
  const lower = key.toLowerCase();
  for (const b of blocked) if (b.length >= 4 ? lower.includes(b) : lower === b) return "<key>";
  if (isPropertyId(key)) return key;
  if (!/^[a-z][A-Za-z0-9_]{0,47}$/.test(key) || idLike(key) || /\d\d/.test(key)) return "<key>";
  return key;
}

/** Type markers `typeOf` writes. Any other string in the output must be a kept enum. */
const TYPE_MARKERS = new Set(["null", "boolean", "integer", "number", "string", "string:empty", "string:ipv4", "string:url", "string:digits", "string:hex", "undefined", "bigint", "symbol", "function"]);

/** The type of a value, with a format hint that never carries the value. */
export function typeOf(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "string") {
    if (value === "") return "string:empty";
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return "string:ipv4";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return "string:url";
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
      const shaped = keepEnum(key, item) ? (mine.set(at, item), item) : redact(item, "", blocked, mine, at);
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
      const keep = (isProperty && k === "pid") || (isProperty && k === "value" && isPropertyValue(v)) || keepEnum(k, v);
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
 * Walks a raw response: every string and number value Wyze returned goes in
 * `into` (lower-cased), and those sitting in an enum field (a model, a
 * property id) also go in `enums`.
 */
export function leaves(value, into = new Set(), enums = new Set(), key = "", parent = null) {
  if (Array.isArray(value)) for (const v of value) leaves(v, into, enums, key, null);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) leaves(v, into, enums, k, value);
  } else if (typeof value === "string" || typeof value === "number") {
    const lower = String(value).toLowerCase();
    into.add(lower);
    if (keepEnum(key, value) || (key === "pid" && parent && isPropertyId(value))) enums.add(lower);
  }
  return into;
}

/** Values Wyze returned outside enum fields: no key may contain one. */
export function blockedValues(received, enums) {
  return [...received].filter((r) => !enums.has(r));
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

const isAnyEnum = (t) => isModel(t) || isTypeWord(t) || isCode(t) || MFA_KINDS.has(t);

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
// Wyze calls (only these four kinds)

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

/** The real transport: one POST, JSON in and out. Errors never include the body or headers. */
export async function httpPost(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "cam-ui-capture", ...headers },
    body: JSON.stringify(body),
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
  const received = new Set();
  const enums = new Set();
  const files = [];
  const record = (name, endpoint, response) => {
    leaves(response, received, enums);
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
      return finish(files, secrets, blockedValues(received, enums));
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
    return finish(files, secrets, blockedValues(received, enums));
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
  log(`${devices.length} devices, ${byModel.size} camera models; capturing ${picked.length}.`);

  for (const d of picked) {
    const model = d.product_model;
    const tag = isModel(model) ? model.replace(/[^A-Za-z0-9_-]/g, "_") : `model${picked.indexOf(d) + 1}`;
    const extra = { device_mac: d.mac, device_model: model };
    await wait(GAP_MS);
    const info = await post(`${API_HOST}/app/v2/device/get_device_Info`, appBody("get_device_Info", accessToken, phoneId, extra));
    record(`get_device_Info.${tag}.json`, "POST /app/v2/device/get_device_Info", info);
    await wait(GAP_MS);
    const iotc = await post(`${API_HOST}/app/v2/device/get_iotc_info`, appBody("get_iotc_info", accessToken, phoneId, extra));
    record(`get_iotc_info.${tag}.json`, "POST /app/v2/device/get_iotc_info", iotc);
    log(`  ${tag}: done`);
  }

  return finish(files, secrets, blockedValues(received, enums));
}

/**
 * Redacts every response once all of them are in, so a name returned in one
 * response is dropped as a key in another, then checks each file.
 */
function finish(files, secrets, blocked) {
  const captured = new Date().toISOString().slice(0, 10);
  return files.map(({ name, endpoint, raw }) => {
    const kept = new Map();
    const response = redact(raw, "", blocked, kept);
    checkShape(response, kept, blocked);
    const text = `${JSON.stringify({ endpoint, captured, response }, null, 2)}\n`;
    assertNoSecrets(text, secrets);
    return { name, text };
  });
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

async function main() {
  const reason = refuseReason();
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(
    "Read-only Wyze capture. Signs in once, then calls get_object_list, and get_device_Info and\n" +
      `get_iotc_info for one camera of each model (up to ${MAX_MODELS}). Nothing is changed on any camera.\n` +
      `Redacted shapes go to ${OUT_DIR}. The password is not stored.\n\n`,
  );
  try {
    const files = await capture({ ask: askTty, post: httpPost, log: (m) => process.stdout.write(`${m}\n`) });
    mkdirSync(OUT_DIR, { recursive: true });
    for (const f of files) writeFileSync(join(OUT_DIR, f.name), f.text);
    process.stdout.write(`\nWrote ${files.length} files to test/fixtures/wyze/. Review with git diff before committing.\n`);
  } catch (err) {
    // Only this script's own fixed messages; anything else (network, fetch)
    // may quote a header or URL, so it gets a fixed line.
    const message = err instanceof CaptureError ? err.message : "a request or response failed";
    process.stderr.write(`wyze:capture failed: ${message}. Nothing was written.\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
