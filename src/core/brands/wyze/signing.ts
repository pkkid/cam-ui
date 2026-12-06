/**
 * Signed requests for Wyze's newer app-core host (events). Written fresh from
 * how public MIT clients (wyze-sdk's "dynamic signature") describe the
 * scheme, not from their code:
 *
 * - The body is JSON with a `nonce` (epoch ms, as a string). Cam UI sorts its
 *   keys, so the same request always signs the same way.
 * - `signature2` is HMAC-MD5 over the exact body text, keyed with the hex MD5
 *   of the access token followed by the app's public signing secret.
 * - `requestid` is the hex MD5 of the hex MD5 of the nonce.
 * - The access token, app id, app info and phone id go in headers, not the
 *   body.
 *
 * The app id and secret are the Wyze app's public constants, as every public
 * client ships them. The signature is derived from the access token, so it is
 * treated like one: it lives only in the request headers and never reaches a
 * log, an error or a result. See docs/architecture/wyze-client.md.
 */

import { createHash, createHmac } from "node:crypto";

/** The Wyze app's id for signed services, as public clients send it. */
export const SIGNING_APP_ID = "9319141212m2ik";
/** The public signing secret that goes with `SIGNING_APP_ID`. */
export const SIGNING_SECRET = "wyze_app_secret_key_132";

export type SignInput = {
  /** Request fields; the nonce is added. */
  body: Record<string, unknown>;
  accessToken: string;
  /** Epoch ms; the client's clock. */
  nonce: number;
  /** The app version the client claims (identity.appVersion). */
  appVersion: string;
  phoneId: string;
};

export type SignedRequest = {
  /** The exact text to send; the signature covers it byte for byte. */
  body: string;
  headers: Record<string, string>;
};

/** Builds the body and headers of one signed request. Each attempt signs again (a refresh changes the token). */
export function signRequest(input: SignInput): SignedRequest {
  const nonce = String(input.nonce);
  const body = sortedJson({ ...input.body, nonce });
  const appInfo = `wyze_android_${input.appVersion}`;
  return {
    body,
    headers: {
      access_token: input.accessToken,
      appid: SIGNING_APP_ID,
      appinfo: appInfo,
      phoneid: input.phoneId,
      requestid: requestId(nonce),
      signature2: signature(body, input.accessToken),
      "User-Agent": appInfo,
    },
  };
}

/** HMAC-MD5 of `body`, keyed with MD5(accessToken + secret) in hex. */
export function signature(body: string, accessToken: string, secret: string = SIGNING_SECRET): string {
  return createHmac("md5", md5(accessToken + secret)).update(body, "utf8").digest("hex");
}

/** MD5(MD5(nonce)), hex. */
export function requestId(nonce: string): string {
  return md5(md5(nonce));
}

/** JSON with every object's keys sorted (arrays keep their order), no spaces; undefined values dropped as JSON does. */
export function sortedJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, sortKeys(obj[k])]),
    );
  }
  return value;
}

function md5(text: string): string {
  return createHash("md5").update(text, "utf8").digest("hex");
}
