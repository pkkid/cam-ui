/**
 * The app-core signing on its own: a known answer worked out outside Cam UI
 * (Python's hmac and hashlib, the scheme as public clients describe it),
 * sorted bodies, and the headers each request carries.
 */

import { describe, expect, it } from "vitest";

import { requestId, SIGNING_APP_ID, signature, signRequest, sortedJson } from "./signing";

// Worked out with Python: hmac.new(md5("fake-at-token" + secret).hexdigest().encode(), body, md5).
const BODY = '{"count":20,"device_mac_list":["02AA00000001"],"nonce":"1764936000000"}';
const SIGNATURE = "df243e61560dd59475783c0f29e69f54";
const REQUEST_ID = "b4d858073aea5bc648f67404418a91cd";

describe("signing", () => {
  it("matches a known answer", () => {
    expect(signature(BODY, "fake-at-token")).toBe(SIGNATURE);
    expect(requestId("1764936000000")).toBe(REQUEST_ID);
  });

  it("signs a sorted body with the nonce, and puts the token and ids in headers", () => {
    const signed = signRequest({ body: { device_mac_list: ["02AA00000001"], count: 20 }, accessToken: "fake-at-token", nonce: 1764936000000, appVersion: "2.50.6.9", phoneId: "phone-1" });
    expect(signed.body).toBe(BODY);
    expect(signed.headers).toEqual({
      access_token: "fake-at-token",
      appid: SIGNING_APP_ID,
      appinfo: "wyze_android_2.50.6.9",
      phoneid: "phone-1",
      requestid: REQUEST_ID,
      signature2: SIGNATURE,
      "User-Agent": "wyze_android_2.50.6.9",
    });
  });

  it("depends on the token, the body and the secret", () => {
    expect(signature(BODY, "other-token")).not.toBe(SIGNATURE);
    expect(signature(BODY.replace("20", "21"), "fake-at-token")).not.toBe(SIGNATURE);
    expect(signature(BODY, "fake-at-token", "other-secret")).not.toBe(SIGNATURE);
  });

  it("sorts keys at every depth, keeps array order, and drops undefined", () => {
    expect(sortedJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"y":2,"z":1}]},"b":1}');
  });
});
