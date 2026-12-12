import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword, WyzeClient } from "../../src/core/brands/wyze/client";
import { propertyMap } from "../../src/core/brands/wyze/properties";
import { EMPTY, PLAIN, SETTINGS_MAC, settingsFixtures } from "./fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "./server";

const { v4, pan, doorbell, floodlight, limited } = SETTINGS_MAC;
let fake: FakeWyze;
let client: WyzeClient;
let now: number;
const clock = () => now;

async function signIn(account = PLAIN) {
  const result = await client.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: account.email, password: hashPassword(account.password) },
    apiKey: { keyId: account.keyId, apiKey: account.apiKey },
  });
  await client.setTokens({ accessToken: result.access_token, refreshToken: result.refresh_token });
}

async function read(mac: string) {
  const result = await client.app<{ property_list: unknown }>({ path: PATHS.deviceInfo, effect: "query", body: { device_mac: mac } });
  return propertyMap(result.property_list);
}
const write = (mac: string, pid: string, pvalue: string) => client.app({ path: PATHS.setProperty, body: { device_mac: mac, pid, pvalue } });

describe("loopback settings fixtures", () => {
  beforeEach(async () => {
    now = Date.UTC(2026, 11, 11);
    fake = await startFakeWyze({ ...settingsFixtures(), clock });
    client = new WyzeClient({ hosts: fake.hosts, clock });
    await signIn();
  });
  afterEach(async () => { await fake.close(); });

  it("isolates five profiles and refuses changes to the shared camera", async () => {
    expect(fake.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(Object.values(fake.hosts).every((host) => host === fake.origin)).toBe(true);
    await expect(startFakeWyze({ port: Number(new URL(fake.origin).port) })).rejects.toMatchObject({ code: "EADDRINUSE" });
    await expect(startFakeWyze({ signalingOrigin: "ws://example.invalid:80" })).rejects.toThrow("127.0.0.1");
    expect(Object.fromEntries(fake.devicesOf(PLAIN.email).map((d) => [d.mac, d.product_model]))).toEqual({
      [v4]: "HL_CAM4", [pan]: "HL_PAN3", [doorbell]: "HL_DB2", [floodlight]: "HL_CFL2", [limited]: "HL_CAM4",
    });
    expect((await read(limited)).P1).toBe("1");
    await expect(write(limited, "P1", "0")).rejects.toMatchObject({ code: "brand_error" });
    await expect(client.app({ path: PATHS.runAction, body: { instance_id: limited, action_key: "power_off" } })).rejects.toMatchObject({ code: "brand_error" });
    expect(fake.propertiesOf(limited)).toMatchObject({ P1: "1", P3: "1" });
    expect(fake.count(PATHS.runAction, limited)).toBe(1);
    expect(fake.count(PATHS.deviceInfo, v4)).toBe(0);
  });

  it("accepts an unchanged write, then returns exactly one stale read for a different write", async () => {
    fake.settings.nextWrite(v4, "P1", "ignore");
    await write(pan, "P1", "0");
    await write(v4, "P1", "0");
    expect((await read(v4)).P1).toBe("1");
    expect(fake.count(PATHS.setProperty, v4, "P1")).toBe(1);
    fake.settings.nextWrite(v4, "P1", "stale");
    await write(v4, "P1", "0");
    expect(fake.propertiesOf(v4).P1).toBe("0");
    expect((await read(pan)).P1).toBe("0");
    expect((await read(v4)).P1).toBe("1");
    expect((await read(v4)).P1).toBe("0");
    expect(fake.count(PATHS.setProperty, v4, "P1")).toBe(2);
    expect(fake.count(PATHS.deviceInfo, doorbell)).toBe(0);
  });

  it("can begin split, or apply only the first motion write when the second is refused", async () => {
    fake.settings.change(v4, { P1047: "1", P1001: "0" });
    expect(await read(v4)).toMatchObject({ P1047: "1", P1001: "0" });
    expect(fake.count(PATHS.setProperty)).toBe(0);
    fake.settings.reset();
    fake.settings.nextWrite(v4, "P1001", "refuse");
    await write(v4, "P1047", "0");
    await expect(write(v4, "P1001", "0")).rejects.toMatchObject({ code: "brand_error" });
    expect(await read(v4)).toMatchObject({ P1047: "0", P1001: "1" });
    for (const pid of ["P1047", "P1001"]) expect(fake.count(PATHS.setProperty, v4, pid)).toBe(1);
  });

  it("holds a captured read across an external edit without blocking a fresh read", async () => {
    const hold = fake.settings.holdNext(v4);
    const old = read(v4);
    await hold.reached;
    fake.settings.change(v4, { P1: "0" });
    expect((await read(v4)).P1).toBe("0");
    hold.release();
    expect((await old).P1).toBe("1");
    expect(fake.propertiesOf(v4).P1).toBe("0");
    expect(fake.count(PATHS.deviceInfo, v4)).toBe(2);
  });

  it("allows sign-out mid-save and a different account before the old acknowledgement", async () => {
    const hold = fake.settings.holdNext(v4, "P1");
    const saving = write(v4, "P1", "0");
    await hold.reached;
    expect(fake.propertiesOf(v4).P1).toBe("0");
    await client.logout();
    client = new WyzeClient({ hosts: fake.hosts, clock });
    await signIn(EMPTY);
    hold.release();
    await expect(saving).rejects.toMatchObject({ code: "not_signed_in" });
    await expect(read(v4)).rejects.toMatchObject({ code: "brand_error" });
    expect(fake.count(PATHS.setProperty)).toBe(1);
  });

  it("discards a held response on account change even with the same camera on a later sign-in", async () => {
    const hold = fake.settings.holdNext(v4);
    const pending = read(v4);
    await hold.reached;
    await client.logout();
    await signIn(EMPTY);
    await signIn(PLAIN);
    fake.settings.change(v4, { P1: "0" });
    hold.release();
    await expect(pending).rejects.toMatchObject({ code: "not_signed_in" });
    expect((await read(v4)).P1).toBe("0");
    expect(fake.count(PATHS.deviceInfo, v4)).toBe(2);
  });

  it("pauses traffic until the 429 reset and can lose the session on the next read", async () => {
    fake.rateLimit({ path: PATHS.deviceInfo, kind: "http", resetSec: 15 });
    await expect(read(v4)).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 15 } });
    await expect(read(pan)).rejects.toMatchObject({ code: "rate_limited" });
    expect(fake.count(PATHS.deviceInfo)).toBe(1);
    now += 15_000;
    expect((await read(v4)).P1).toBe("1");
    fake.expireAccessTokens();
    fake.revokeRefreshTokens();
    await expect(read(v4)).rejects.toMatchObject({ code: "not_signed_in" });
    expect(fake.count(PATHS.refresh)).toBe(1);
    expect(fake.count(PATHS.deviceInfo)).toBe(3);
  });

  it("resets offline state, missing features and queued faults without touching another instance", async () => {
    fake.settings.offline(v4);
    fake.settings.change(v4, { P1: null });
    fake.settings.nextWrite(v4, "P1", "ignore");
    expect(fake.devicesOf(PLAIN.email).find((d) => d.mac === v4)?.conn_state).toBe(0);
    const offline = await read(v4);
    expect(offline.P5).toBe("0");
    expect(offline).not.toHaveProperty("P1");
    await expect(write(v4, "P1", "0")).rejects.toMatchObject({ code: "brand_error" });
    const other = await startFakeWyze(settingsFixtures());
    try {
      expect(other.count(PATHS.deviceInfo)).toBe(0);
      expect(other.propertiesOf(v4)).toMatchObject({ P1: "1", P5: "1" });
    } finally {
      await other.close();
    }
    fake.settings.reset();
    expect(await read(v4)).toMatchObject({ P1: "1", P5: "1" });
    await write(v4, "P1", "0");
    expect(fake.propertiesOf(v4).P1).toBe("0");
  });
});
