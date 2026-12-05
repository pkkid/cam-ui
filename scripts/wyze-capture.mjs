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
 * if a value it was given or received (other than an allowed enum) shows up
 * in the output. Shapes go to test/fixtures/wyze/ for the maintainer to
 * review and commit.
 *
 * Standalone on purpose: no app code, so a bug elsewhere cannot leak here,
 * and nothing in the app can call this. Written fresh; no AGPL code.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = join(ROOT, "test", "fixtures", "wyze");

const AUTH_HOST = "https://auth-prod.api.wyze.com";
const API_HOST = "https://api.wyzecam.com";
const APP_NAME = "com.hualai.WyzeCam";
const APP_VERSION = "2.50.0";
// Public app constants every open client sends; not secrets.
const SC = "9f275790cab94a72bd206c8876429f3c";
const SV = "9d74946e652647e9b6c9d59326aef104";

/** At most this many camera models get the two per-camera calls. */
export const MAX_MODELS = 8;
/** Gap between requests: about 20 a minute, under Wyze's ~30. */
const GAP_MS = 3000;

// ---------------------------------------------------------------------------
// Redaction

/** Keys whose value is an enum Cam UI maps. Kept only if the value also passes `isEnumValue`. */
const ENUM_KEYS = new Set([
  "product_model",
  "product_type",
  "device_model",
  "code",
  "errorCode",
  "error_code",
  "mfa_options",
  "mfa_type",
]);

/** A short word-like token: models (WYZEC1-JZ, HL_CAM4), types (Camera), MFA kinds, numeric codes. */
export function isEnumValue(value) {
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) < 1_000_000;
  if (typeof value !== "string") return false;
  if (/^-?\d{1,6}$/.test(value)) return true;
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(value)) return false;
  // Anything that looks like an id or a MAC: long hex runs or long digit runs.
  if (/[0-9A-Fa-f]{8,}/.test(value) && /\d/.test(value)) return false;
  if (/\d{6,}/.test(value)) return false;
  if (/^[A-Za-z0-9+/=]{24,}$/.test(value)) return false;
  return true;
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

/** Object keys are kept when they read like field names; anything else (a MAC or id used as a key) becomes `<key>`. */
export function safeKey(key) {
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/.test(key)) return "<key>";
  if (/[0-9A-Fa-f]{8,}/.test(key) && /\d/.test(key)) return "<key>";
  if (/\d{6,}/.test(key)) return "<key>";
  return key;
}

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
 * becomes about three entries.
 */
export function redact(value, key = "") {
  if (Array.isArray(value)) {
    const keepItems = ENUM_KEYS.has(key);
    const out = [];
    const seen = new Set();
    for (const item of value) {
      const shaped = keepItems && isEnumValue(item) ? item : redact(item);
      const sig = JSON.stringify(shaped);
      if (!seen.has(sig)) {
        seen.add(sig);
        out.push(shaped);
      }
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const isProperty = isPropertyId(value.pid);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const name = safeKey(k);
      if (isProperty && k === "pid") out[name] = v;
      else if (isProperty && k === "value" && isPropertyValue(v)) out[name] = v;
      else if (ENUM_KEYS.has(k) && (Array.isArray(v) || isEnumValue(v))) out[name] = Array.isArray(v) ? redact(v, k) : v;
      else out[name] = redact(v, k);
    }
    return out;
  }
  return typeOf(value);
}

/**
 * Every string and number leaf in a value, plus any key that reads like an
 * id rather than a field name, so the final check knows what came back.
 */
export function leaves(value, into = new Set()) {
  if (Array.isArray(value)) for (const v of value) leaves(v, into);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (safeKey(k) !== k) into.add(k);
      leaves(v, into);
    }
  } else if (typeof value === "string" || typeof value === "number") into.add(String(value));
  return into;
}

/**
 * Throws if any secret appears in `text`. `secrets` are values that must
 * never appear (what the maintainer typed, tokens); `received` are every leaf
 * Wyze returned, which may appear only as an allowed enum or field name.
 */
export function assertClean(text, secrets, received) {
  const lower = text.toLowerCase();
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 4 && lower.includes(s.toLowerCase())) {
      throw new Error("Refusing to write: a sign-in value or token appears in the output.");
    }
  }
  const allowed = leaves(JSON.parse(text));
  for (const r of received) {
    if (r.length < 6) continue; // Short values (1, "on", "Camera") collide with field names and types.
    if (!lower.includes(r.toLowerCase())) continue;
    // Present: allowed only when it is itself a kept enum value in the output.
    if (!allowed.has(r) || !isEnumValue(r)) {
      throw new Error("Refusing to write: a value Wyze returned appears in the output.");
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

function appBody(accessToken, phoneId, extra = {}) {
  return {
    access_token: accessToken,
    phone_id: phoneId,
    app_name: APP_NAME,
    app_ver: `${APP_NAME}___${APP_VERSION}`,
    app_version: APP_VERSION,
    phone_system_type: 1,
    sc: SC,
    sv: SV,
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
  const files = [];
  const record = (name, endpoint, response) => {
    leaves(response, received);
    files.push({ name, data: { endpoint, captured: new Date().toISOString().slice(0, 10), response: redact(response) } });
  };

  // Sign in once. Never retried; a second call happens only to send the code Wyze asked for.
  const authHeaders = { keyid: keyId, apikey: apiKey };
  const loginBody = { email, password: hashPassword(password) };
  log("Signing in...");
  let login = await post(`${AUTH_HOST}/api/user/login`, loginBody, authHeaders);
  record("login.json", "POST /api/user/login", login);

  const options = Array.isArray(login?.mfa_options) ? login.mfa_options : [];
  if (!login?.access_token && options.length > 0) {
    log(`Wyze asks for a second factor: ${options.filter(isEnumValue).join(", ") || "unknown kind"}.`);
    let verify;
    if (options.includes("TotpVerificationCode")) {
      const appId = login?.mfa_details?.totp_apps?.[0]?.app_id;
      if (appId) secrets.push(String(appId));
      verify = { mfa_type: "TotpVerificationCode", verification_id: appId };
    } else if (options.includes("PrimaryPhone")) {
      await wait(GAP_MS);
      const params = new URLSearchParams({ mfaPhoneType: "Primary", sessionId: login.sms_session_id ?? "", userId: login.user_id ?? "" });
      const sms = await post(`${AUTH_HOST}/user/login/sendSmsCode?${params}`, {}, authHeaders);
      record("login-sms.json", "POST /user/login/sendSmsCode", sms);
      verify = { mfa_type: "PrimaryPhone", verification_id: sms?.session_id };
    } else {
      log("No second-factor kind this script knows. The login shape is saved; stopping.");
      return finish(files, secrets, received);
    }
    const code = (await ask("Code: ", { hidden: true })).trim();
    secrets.push(code);
    await wait(GAP_MS);
    login = await post(`${AUTH_HOST}/api/user/login`, { ...loginBody, ...verify, verification_code: code }, authHeaders);
    record("login-verified.json", "POST /api/user/login (with code)", login);
  }

  const accessToken = login?.access_token;
  if (!accessToken) {
    log("Sign-in did not return a token. The response shape is saved; stopping (no retry).");
    return finish(files, secrets, received);
  }
  secrets.push(accessToken);
  if (login.refresh_token) secrets.push(login.refresh_token);
  if (login.user_id) secrets.push(String(login.user_id));

  log("Listing devices...");
  await wait(GAP_MS);
  const list = await post(`${API_HOST}/app/v2/home_page/get_object_list`, appBody(accessToken, phoneId));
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
    const tag = isEnumValue(model) ? model.replace(/[^A-Za-z0-9_-]/g, "_") : `model${picked.indexOf(d) + 1}`;
    const extra = { device_mac: d.mac, device_model: model };
    await wait(GAP_MS);
    const info = await post(`${API_HOST}/app/v2/device/get_device_Info`, appBody(accessToken, phoneId, extra));
    record(`get_device_Info.${tag}.json`, "POST /app/v2/device/get_device_Info", info);
    await wait(GAP_MS);
    const iotc = await post(`${API_HOST}/app/v2/device/get_iotc_info`, appBody(accessToken, phoneId, extra));
    record(`get_iotc_info.${tag}.json`, "POST /app/v2/device/get_iotc_info", iotc);
    log(`  ${tag}: done`);
  }

  return finish(files, secrets, received);
}

function finish(files, secrets, received) {
  return files.map(({ name, data }) => {
    const text = `${JSON.stringify(data, null, 2)}\n`;
    assertClean(text, secrets, received);
    return { name, text };
  });
}

// ---------------------------------------------------------------------------
// Terminal

/** Reads one line; hidden input is not echoed. */
function makeAsk(rl) {
  return (question, { hidden = false } = {}) =>
    new Promise((resolveAnswer) => {
      if (!hidden) return rl.question(question, resolveAnswer);
      const write = rl._writeToOutput;
      rl._writeToOutput = (s) => {
        if (s.includes(question)) write.call(rl, s);
      };
      rl.question(question, (answer) => {
        rl._writeToOutput = write;
        process.stdout.write("\n");
        resolveAnswer(answer);
      });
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
    process.exit(2);
  }
  process.stdout.write(
    "Read-only Wyze capture. Signs in once, then calls get_object_list, and get_device_Info and\n" +
      `get_iotc_info for one camera of each model (up to ${MAX_MODELS}). Nothing is changed on any camera.\n` +
      `Redacted shapes go to ${OUT_DIR}. The password is not stored.\n\n`,
  );
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    const files = await capture({ ask: makeAsk(rl), post: httpPost, log: (m) => process.stdout.write(`${m}\n`) });
    mkdirSync(OUT_DIR, { recursive: true });
    for (const f of files) writeFileSync(join(OUT_DIR, f.name), f.text);
    process.stdout.write(`\nWrote ${files.length} files to test/fixtures/wyze/. Review with git diff before committing.\n`);
  } catch (err) {
    // Only the message: never a stack with request bodies.
    process.stderr.write(`wyze:capture failed: ${err instanceof Error ? err.message : "unknown error"}\n`);
    process.exitCode = 1;
  } finally {
    rl.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
