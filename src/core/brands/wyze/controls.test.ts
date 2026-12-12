/**
 * Wyze controls against the fake Wyze server: every property and action of
 * every model the fake has, refused writes, no retry on any write, settings
 * read back after a write, and nothing sent for a control a model lacks.
 * Writes run only here, against the fake; never against Wyze.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEVICES, type FakeAccount, type FakeDevice, PLAIN, TOTP } from "../../../../test/fake-wyze/fixtures";
import { echoOnly, lamps } from "../../../../test/fake-wyze/lights";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { Backend, BrandSecrets } from "../../backend";
import { createEngine } from "../../engine";
import { BackendError } from "../../errors";
import type * as M from "../../model";
import { createWyzeBackend } from "./backend";
import { cameraId } from "./cameras";
import { hashPassword, WyzeClient } from "./client";
import { RUN_ACTION_PATH, SET_PROPERTY_PATH, SETTINGS_TTL_MS } from "./controls";
import { RateLimiter } from "./limiter";
import { isSupportedModel } from "./models";
import { type ControlSpec, modelControls, WYZE_PROPERTY_MAP } from "./properties";

/** A fixed id key, so tests can name cameras by MAC. */
const ID_KEY = "fake-id-key-m42";
const idOf = (mac: string) => cameraId(mac, ID_KEY);

let wyze: FakeWyze;
let now: number;
const clock = () => now;

beforeEach(async () => {
  now = Date.UTC(2026, 11, 5, 12, 0, 0);
  wyze = await startFakeWyze({ clock });
});
afterEach(async () => {
  await wyze.close();
});

function memory(): BrandSecrets & { data: Record<string, unknown> | null } {
  const s = {
    data: null as Record<string, unknown> | null,
    load: async () => s.data,
    save: async (d: Record<string, unknown>) => {
      s.data = structuredClone(d);
      return "keychain" as const;
    },
    clear: async () => {
      s.data = null;
    },
    storage: async () => "keychain" as const,
  };
  return s;
}

/** A signed-in secrets section on the fake. */
async function signedInSecrets(account: FakeAccount = PLAIN): Promise<{ secrets: ReturnType<typeof memory> }> {
  const c = new WyzeClient({ hosts: wyze.hosts, clock, retryBackoffMs: [0, 0] });
  const r = await c.auth<{ access_token: string; refresh_token: string }>({
    path: PATHS.login,
    body: { email: account.email, password: hashPassword(account.password) },
    apiKey: { keyId: account.keyId, apiKey: account.apiKey },
  });
  const secrets = memory();
  secrets.data = { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token }, idKey: ID_KEY };
  return { secrets };
}

/** A signed-in secrets section on the fake, and a backend factory over it. */
async function signedIn(account: FakeAccount = PLAIN, perWindow?: number): Promise<{ backend: () => Backend }> {
  const { secrets } = await signedInSecrets(account);
  const limiter = () => (perWindow ? { limiter: new RateLimiter({ clock, perWindow }) } : {});
  return { backend: () => createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0], ...limiter() }) };
}

async function failure(p: Promise<unknown>): Promise<BackendError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BackendError);
  return err as BackendError;
}

const writes = () => wyze.count(PATHS.setProperty) + wyze.count(PATHS.runAction);

/** The setting a capability reads back on a Camera, or undefined when Camera has no field for it. */
function readBack(cam: M.Camera | undefined, capability: M.Capability): boolean | null | undefined {
  if (capability === "power") return cam?.on;
  if (capability === "motion_detection") return cam?.settings.motionDetection;
  if (capability === "notifications") return cam?.settings.notifications;
  if (capability === "floodlight") return cam?.settings.floodlight;
  if (capability === "spotlight") return cam?.settings.spotlight;
  return undefined;
}

const READABLE = new Set<M.Capability>(["power", "motion_detection", "notifications", "floodlight", "spotlight"]);

/** Calls the backend method behind a capability, on or off. */
async function apply(b: Backend, id: M.CameraId, capability: M.Capability, on: boolean): Promise<void> {
  if (capability === "restart") return b.runAction?.(id, { kind: "restart" });
  if (capability === "siren") return b.runAction?.(id, { kind: "siren", on });
  return b.setProperty?.(id, capability as M.CameraProperty, on);
}

/** The fake's devices plus the two mapped models it lacks (Pan Pro, Outdoor v2), cloned from the Hallway camera. */
const hallway = DEVICES.find((d) => d.mac === "02AA00000003") as FakeDevice;
const EXTRA: FakeDevice[] = [
  { ...structuredClone(hallway), mac: "02AA000000F1", nickname: "Pan Pro", product_model: "HL_PANP" },
  { ...structuredClone(hallway), mac: "02AA000000F2", nickname: "Yard", product_model: "HL_WCO2" },
];
const ALL_DEVICES = [...DEVICES, ...EXTRA];
const playable = ALL_DEVICES.filter((d) => d.product_type === "Camera" && isSupportedModel(d.product_model) && d.conn_state === 1);

describe("Wyze controls", () => {
  it("writes each property and action of every model the fake has, as the map says, and reads it back", async () => {
    // Many writes in one test: budgets above Wyze's 30 a minute (the limiter has its own tests).
    await wyze.close();
    const account = { ...PLAIN, devices: ALL_DEVICES.map((d) => d.mac) };
    wyze = await startFakeWyze({ clock, budget: 5000, devices: ALL_DEVICES, accounts: [account] });
    const { backend } = await signedIn(PLAIN, 1000);
    const b = backend();
    await b.cameras();
    let tested = 0;
    const models = new Set<string>();
    for (const d of playable) {
      const id = idOf(d.mac);
      for (const [cap, spec] of Object.entries(modelControls(d.product_model)) as [M.Capability, ControlSpec][]) {
        for (const on of spec.via === "action" && !spec.off ? [true] : [false, true]) {
          const sent = wyze.requests.length;
          await apply(b, id, cap, on);
          const reqs = wyze.requests.slice(sent);
          if (spec.via === "property") {
            expect(reqs.map((r) => r.path)).toEqual(spec.pids.map(() => PATHS.setProperty));
            expect(reqs.map((r) => [r.body.pid, r.body.pvalue])).toEqual(spec.pids.map((pid) => [pid, on ? spec.on : spec.off]));
            for (const r of reqs) expect(r.body).toMatchObject({ device_mac: d.mac, device_model: d.product_model });
          } else if (spec.via === "action") {
            expect(reqs.map((r) => r.path)).toEqual([PATHS.runAction]);
            expect(reqs[0]?.body).toMatchObject({ provider_key: d.product_model, instance_id: d.mac, action_key: on ? spec.on : spec.off, action_params: {} });
          }
          // The fake applied it, and both this backend (cache) and a new one (Wyze) read it back.
          if (spec.read) expect(wyze.propertiesOf(d.mac)[spec.read.pid], `${d.product_model} ${cap}`).toBe(on ? spec.read.on : spec.read.off);
          if (READABLE.has(cap)) {
            // The write dropped this camera's cached settings: the same backend asks Wyze again.
            const asked = () => wyze.requests.filter((r) => r.path === PATHS.deviceInfo && r.body.device_mac === d.mac).length;
            const before = asked();
            expect(readBack((await b.cameras()).find((c) => c.id === id), cap), `${d.product_model} ${cap} same backend`).toBe(on);
            expect(asked()).toBe(before + 1);
            expect(readBack((await backend().cameras()).find((c) => c.id === id), cap), `${d.product_model} ${cap} fresh`).toBe(on);
          }
          tested++;
          models.add(d.product_model);
        }
      }
    }
    expect(wyze.actions[DEVICES[1]?.mac ?? ""]).toContain("siren_on");
    expect(tested).toBeGreaterThan(40);
    // Every model in the property map was exercised.
    expect([...models].sort()).toEqual(Object.keys(WYZE_PROPERTY_MAP).sort());
  });

  it("sends nothing for a control the model has no map entry for", async () => {
    const { backend } = await signedIn();
    const b = backend();
    const cams = await b.cameras();
    const before = writes();
    const v2 = idOf("02AA00000004"); // WYZEC1-JZ: no siren, no floodlight
    const v4 = idOf("02AA00000003"); // HL_CAM4
    const kitchen = idOf("02AA00000002"); // WYZE_CAKP2JFUS: none of them
    const doorbell = idOf("02AA00000001"); // WYZEDB3: no power
    const gate = idOf("02AA0000000C"); // GW_BE1: not played, no controls
    for (const [id, run] of [
      [v2, () => b.runAction?.(v2, { kind: "siren", on: true })],
      [v2, () => b.setProperty?.(v2, "floodlight", true)],
      [v4, () => b.setProperty?.(v4, "night_vision", "auto")],
      [v4, () => b.setProperty?.(v4, "status_light", true)],
      [v4, () => b.setProperty?.(v4, "flip", true)],
      [kitchen, () => b.setProperty?.(kitchen, "spotlight", true)],
      [kitchen, () => b.setProperty?.(kitchen, "night_vision", "auto")],
      [kitchen, () => b.setProperty?.(kitchen, "status_light", true)],
      [kitchen, () => b.setProperty?.(kitchen, "flip", true)],
      [v4, () => b.setProperty?.(v4, "name", "x")],
      [v4, () => b.runAction?.(v4, { kind: "firmware_update" })],
      [doorbell, () => b.setProperty?.(doorbell, "power", false)],
      [gate, () => b.runAction?.(gate, { kind: "restart" })],
    ] as const) {
      expect((await failure(Promise.resolve(run()))).code, id).toBe("not_supported");
      expect(cams.find((c) => c.id === id)?.capabilities).toBeDefined();
    }
    expect(writes()).toBe(before);
    // The capability lists match: none of those is granted.
    expect(cams.find((c) => c.id === v2)?.capabilities).not.toContain("siren");
    // A property changing after a mobile action does not establish a write command.
    for (const cap of ["night_vision", "status_light", "flip"] as const) {
      expect(cams.find((c) => c.id === v4)?.capabilities).not.toContain(cap);
      expect(cams.find((c) => c.id === kitchen)?.capabilities).not.toContain(cap);
    }
    expect(cams.find((c) => c.id === v4)?.capabilities).not.toContain("spotlight");
    expect(cams.find((c) => c.id === kitchen)?.capabilities).not.toContain("spotlight");
    expect(cams.find((c) => c.id === doorbell)?.capabilities).not.toContain("power");
    expect(cams.find((c) => c.id === gate)?.capabilities).toEqual(["snapshot"]);
  });

  it("never sends a session-routed control to the cloud, and reads it as null", async () => {
    const map = WYZE_PROPERTY_MAP as Record<string, Record<string, unknown>>;
    const saved = map.HL_CAM4;
    try {
      // None today (M6.8 found no public non-AGPL source); a session entry goes to streamd only.
      map.HL_CAM4 = { ...saved, flip: { via: "session", source: "test" } };
      const { backend } = await signedIn();
      const b = backend();
      const v4 = idOf("02AA00000003"); // HL_CAM4
      const cams = await b.cameras();
      expect(cams.find((c) => c.id === v4)?.capabilities).toContain("flip");
      expect(cams.find((c) => c.id === v4)?.settings.flipped).toBeNull();
      const before = writes();
      expect((await failure(Promise.resolve(b.setProperty?.(v4, "flip", true)))).code).toBe("not_supported");
      expect(writes()).toBe(before);
    } finally {
      map.HL_CAM4 = saved as Record<string, unknown>;
    }
  });

  it.each(lamps)("withholds $kind even when the property echoes both states", async (lamp) => {
    const { backend } = await signedIn(PLAIN, 200);
    const camera = idOf(lamp.mac);
    for (const on of [false, true]) {
      expect(echoOnly(wyze, lamp, on)).toEqual({ acknowledged: true, echo: on ? lamp.on : lamp.off, illuminated: false });
      const b = backend();
      const cam = (await b.cameras()).find(c => c.id === camera)!;
      expect(cam.capabilities).not.toContain(lamp.kind);
      expect(cam.settings[lamp.kind]).toBeUndefined();
      expect(b.capabilities).not.toContain(lamp.kind);
      await expect(b.setProperty!(camera, lamp.kind, on)).rejects.toMatchObject({ code: "not_supported" });
      const engine = createEngine({ backends: [{ ...b, status: async () => ({ ...(await b.status()), signedIn: true }) }], clock });
      expect(await engine.execute(`camera.${lamp.kind}.set`, { camera, on })).toMatchObject({ ok: false, error: { code: "not_supported" } });
    }
    expect(writes()).toBe(0);
  });

  it("reads connection details without polling settings on every camera", async () => {
    const { backend } = await signedIn();
    const b = backend();
    const before = wyze.count(PATHS.deviceInfo);
    expect((await b.cameras({ connectionsOnly: true })).length).toBeGreaterThan(0);
    expect(wyze.count(PATHS.deviceInfo)).toBe(before);
  });

  it("refuses a value that is not on or off without sending anything", async () => {
    const { backend } = await signedIn();
    const b = backend();
    const id = idOf("02AA00000003");
    expect((await failure(b.setProperty?.(id, "motion_detection", "yes") ?? Promise.resolve())).code).toBe("bad_params");
    expect(writes()).toBe(0);
  });

  it("maps a refused write to brand_error, never retries it, and asks for settings again after", async () => {
    const { backend } = await signedIn();
    const b = backend();
    const id = idOf("02AA00000003");
    await b.cameras();
    const infos = wyze.count(PATHS.deviceInfo);
    const before = wyze.propertiesOf("02AA00000003");

    wyze.refuseNext({ path: SET_PROPERTY_PATH, code: "1001" });
    const refused = await failure(b.setProperty?.(id, "notifications", before.P1 !== "1") ?? Promise.resolve());
    expect(refused.code).toBe("brand_error");
    expect(refused.detail?.brandCode).toBe("1001");
    expect(wyze.count(PATHS.setProperty)).toBe(1);
    expect(wyze.propertiesOf("02AA00000003")).toEqual(before);

    wyze.refuseNext({ path: RUN_ACTION_PATH, code: "3001" });
    expect((await failure(b.runAction?.(id, { kind: "restart" }) ?? Promise.resolve())).code).toBe("brand_error");
    expect(wyze.count(PATHS.runAction)).toBe(1);

    // Server errors and dropped connections are retried for queries; never for writes.
    wyze.failNext({ kind: "500", path: PATHS.runAction, times: 3 });
    expect((await failure(b.setProperty?.(id, "power", false) ?? Promise.resolve())).code).toBe("brand_error");
    expect(wyze.count(PATHS.runAction)).toBe(2);
    wyze.failNext({ kind: "drop", path: PATHS.setProperty, times: 3 });
    expect((await failure(b.setProperty?.(id, "motion_detection", false) ?? Promise.resolve())).code).toBe("network_error");
    expect(wyze.count(PATHS.setProperty)).toBe(2);
    expect(wyze.propertiesOf("02AA00000003")).toEqual(before);

    // A failed write drops the cached settings, so the next list asks Wyze again.
    await b.cameras();
    expect(wyze.count(PATHS.deviceInfo)).toBe(infos + 1);
  });

  it("fills settings from get_device_Info once per mapped camera, cached for the TTL", async () => {
    const { backend } = await signedIn();
    const b = backend();
    const cams = await b.cameras();
    const mapped = cams.filter((c) => Object.keys(modelControls(c.model)).length > 0);
    expect(wyze.count(PATHS.deviceInfo)).toBe(mapped.length);
    for (const c of cams) {
      const d = DEVICES.find((x) => idOf(x.mac) === c.id);
      const props = wyze.propertiesOf(d?.mac ?? "");
      if (mapped.includes(c)) {
        expect(c.settings.motionDetection, c.model).toBe(props.P1047 === "1");
        expect(c.settings.notifications, c.model).toBe(props.P1 === "1");
        expect(c.on).toBe(props.P3 === "1");
      } else {
        expect(c.settings).toEqual({ motionDetection: null, notifications: null, nightVision: null, statusLight: null, flipped: null });
      }
      // Never a value Cam UI has no route for.
      expect(c.settings.nightVision).toBeNull();
      expect(c.settings.statusLight).toBeNull();
      expect(c.settings.flipped).toBeNull();
    }
    expect(cams.find((c) => c.name === "Office")?.on).toBe(false);

    // Power comes from the list's power_switch, read fresh every time, not the cached P3.
    const hall = wyze.devicesOf(PLAIN.email).find((d) => d.mac === "02AA00000003") as FakeDevice;
    hall.device_params.power_switch = 2;
    expect((await b.cameras()).find((c) => c.name === "Hallway")?.on).toBe(false);
    hall.device_params.power_switch = 1;

    await b.cameras();
    expect(wyze.count(PATHS.deviceInfo)).toBe(mapped.length);
    now += SETTINGS_TTL_MS;
    await b.cameras();
    expect(wyze.count(PATHS.deviceInfo)).toBe(mapped.length * 2);
  });

  it("shares one get_device_Info per camera between lists that run together", async () => {
    // Sign-in lists cameras several times at once; each camera's settings are asked once, not once per list.
    const { backend } = await signedIn();
    const b = backend();
    const [a, c] = await Promise.all([b.cameras(), b.cameras()]);
    const mapped = a.filter((x) => Object.keys(modelControls(x.model)).length > 0);
    expect(mapped.length).toBeGreaterThan(1);
    expect(wyze.count(PATHS.deviceInfo)).toBe(mapped.length);
    expect(c.map((x) => x.settings)).toEqual(a.map((x) => x.settings));
  });

  it("never caches a settings read that a write overtook", async () => {
    const { secrets } = await signedInSecrets();
    const mac = "02AA00000003";
    // Holds Hallway's get_device_Info answer until a write has finished.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let holding = true;
    const slowFetch: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      const url = String(input instanceof Request ? input.url : input);
      if (holding && url.endsWith(PATHS.deviceInfo) && String(init?.body ?? "").includes(mac)) {
        holding = false;
        await held;
      }
      return res;
    };
    const b = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0], fetch: slowFetch });
    await b.sources(); // stores the connections, so the write needs no list
    const old = wyze.propertiesOf(mac).P1 === "1";
    const listing = b.cameras();
    await vi.waitFor(() => expect(holding).toBe(false));
    await b.setProperty?.(idOf(mac), "notifications", !old);
    release();
    expect((await listing).find((c) => c.id === idOf(mac))?.settings.notifications).toBe(old);
    // That read was older than the write: the next list asks again and sees the new value.
    expect((await b.cameras()).find((c) => c.id === idOf(mac))?.settings.notifications).toBe(!old);
  });

  it("still lists cameras when Wyze limits or refuses the settings reads", async () => {
    const { backend } = await signedIn();
    wyze.refuseNext({ path: PATHS.deviceInfo, code: "3001" });
    const first = await backend().cameras();
    expect(first[0]?.settings.motionDetection).toBeNull();
    expect(first[1]?.settings.motionDetection).not.toBeNull();

    wyze.rateLimit({ kind: "http", resetSec: 30, path: PATHS.deviceInfo });
    const b = backend();
    const limited = await b.cameras();
    expect(limited.length).toBe(first.length);
    expect(limited.every((c) => c.settings.motionDetection === null)).toBe(true);
  });
});

describe("camera settings through the Wyze client", () => {
  const mac = "02AA00000003";
  const camera = idOf(mac);
  const get = "camera.settings.get";
  const alerts = { camera, group: "alerts" };
  const detection = { camera, group: "detection" };
  const set = "camera.notifications.set";
  const off = { camera, enabled: false, confirm: true, expected: true };
  const value = (notifications: boolean) => ({ ok: true, result: { camera, fields: { notifications: { availability: "supported", value: notifications } } } });
  const infos = () => wyze.requests.filter((r) => r.path === PATHS.deviceInfo).map((r) => r.body.device_mac);

  async function setup(fetchFn: typeof fetch = fetch, limiter = new RateLimiter({ clock })) {
    const { secrets } = await signedInSecrets();
    const backend = createWyzeBackend({ secrets, hosts: wyze.hosts, clock, limiter, fetch: fetchFn, retryBackoffMs: [] });
    return { backend, engine: createEngine({ backends: [backend], clock }) };
  }

  it("offers only the push master and refuses unverified alarm recognition without sending anything", async () => {
    const { engine } = await setup();
    const snapshot = await engine.execute<M.SettingsSnapshot<"alerts">>(get, alerts);
    expect(snapshot.ok && Object.keys(snapshot.result.fields)).toEqual(["notifications"]);
    for (const id of ["camera.smoke_alarm.set", "camera.co_alarm.set"]) {
      expect(await engine.execute(id, off)).toMatchObject({ ok: false, error: { code: "not_supported" } });
    }
    expect(infos()).toEqual([mac]);
    expect(writes()).toBe(0);
  });

  it("shares cold reads and deliberate refreshes across groups with no unrelated device reads", async () => {
    const { engine } = await setup();
    for (const fresh of [false, true]) {
      const [a, b] = await Promise.all([engine.execute(get, { ...alerts, fresh }), engine.execute(get, { ...detection, fresh })]);
      expect(a).toMatchObject(value(true));
      expect(b).toMatchObject({ ok: true, result: { fields: { motionDetection: { value: true } } } });
      expect(JSON.stringify([a, b])).not.toMatch(/P1047|P1"|enr|wyze:\/\/|fake-at-|02AA00000003/);
    }
    expect(infos()).toEqual([mac, mac]);
    expect(wyze.count(PATHS.objectList)).toBe(2);
    expect((await engine.execute(get, { camera, group: "image" }))).toMatchObject({ ok: false, error: { code: "not_supported" } });
    expect(infos()).toHaveLength(2);
  });

  it("bypasses the warm summary and device caches, preserves readAt and refreshes the summary", async () => {
    const { engine } = await setup();
    expect(await engine.execute("camera.get", { camera })).toMatchObject({ result: { settings: { notifications: true } } });
    const count = infos().length;
    const first = await engine.execute(get, alerts);
    const external = (await signedIn()).backend();
    await external.setProperty?.(camera, "notifications", false);
    now += 1000;
    expect(await engine.execute(get, alerts)).toEqual(first);
    expect(infos()).toHaveLength(count);
    expect(await engine.execute(get, alerts, { fresh: true })).toMatchObject(value(false));
    expect(await engine.execute("camera.get", { camera })).toMatchObject({ result: { settings: { notifications: false } } });
    expect(infos().slice(count)).toEqual([mac]);
    now += 60_000;
    expect(await engine.execute(get, alerts)).toMatchObject({ result: { readAt: new Date(now).toISOString() } });
    expect(infos().slice(count)).toEqual([mac, mac]);
  });

  function holdFirstInfo() {
    let release!: () => void;
    let notify!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const arrived = new Promise<void>((resolve) => { notify = resolve; });
    let held = false;
    const intercept: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!held && String(input).endsWith(PATHS.deviceInfo)) {
        held = true;
        notify();
        await gate;
      }
      return res;
    };
    return { intercept, arrived, release };
  }

  it("orders both verification reads without waiting for an earlier response or accepting it later", async () => {
    const hold = holdFirstInfo();
    const { engine } = await setup(hold.intercept);
    const late = engine.execute(get, { ...alerts, fresh: true });
    await hold.arrived;
    try {
      expect(await engine.execute(set, off)).toMatchObject({ ok: true, result: { value: false } });
      expect(await engine.execute(get, alerts)).toMatchObject(value(false));
    } finally {
      hold.release();
    }
    expect(await late).toMatchObject({ ok: false });
    expect(await engine.execute(get, alerts)).toMatchObject(value(false));
    expect(await engine.execute("camera.get", { camera })).toMatchObject({ result: { settings: { notifications: false } } });
    expect(infos().filter((id) => id === mac)).toHaveLength(3);
    expect(writes()).toBe(1);
  });

  it("rejects an old session's answer and queued edit without signing the next account out", async () => {
    const hold = holdFirstInfo();
    const { engine } = await setup(hold.intercept);
    const events: M.HostEvent[] = [];
    engine.onEvent((e) => events.push(e));
    const pending = engine.execute(set, off);
    await hold.arrived;
    const second = engine.execute(set, off);
    const { email, password, keyId, apiKey } = TOTP;
    try {
      expect(await engine.execute("auth.logout", { brand: "wyze" })).toMatchObject({ ok: true });
      expect(await engine.execute("auth.login.start", { brand: "wyze", fields: { email, password, keyId, apiKey } })).toMatchObject({ ok: true });
      expect(await engine.execute("auth.login.verify", { brand: "wyze", code: TOTP.code })).toMatchObject({ ok: true });
      const external = (await signedIn()).backend();
      await external.setProperty?.(camera, "notifications", false);
      expect(await engine.execute(get, alerts)).toMatchObject(value(false));
    } finally {
      hold.release();
    }
    for (const answer of await Promise.all([pending, second])) expect(answer).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
    expect(events).toHaveLength(2);
    expect(await engine.execute(get, alerts)).toMatchObject(value(false));
    expect(infos()).toEqual([mac, mac]);
    expect(writes()).toBe(1); // external only
  });

  it("stops a split motion save on logout while the first acknowledgement is in flight", async () => {
    const { engine } = await setup();
    const held = wyze.settings.holdNext(mac, "P1047");
    const save = engine.execute("camera.motion_detection.set", off);
    try {
      await held.reached;
      expect(await engine.execute("auth.logout", { brand: "wyze" })).toMatchObject({ ok: true });
    } finally {
      held.release();
    }
    expect(await save).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
    expect(wyze.propertiesOf(mac)).toMatchObject({ P1047: "0", P1001: "1" });
    expect(writes()).toBe(1);
    expect(infos()).toEqual([mac]);
  });

  it("settles a stale acknowledgement once and rejects the competing editor before another send", async () => {
    const { engine } = await setup();
    wyze.settings.nextWrite(mac, "P1", "stale");
    const [first, second] = await Promise.all([engine.execute(set, off), engine.execute(set, off)]);
    expect(first).toMatchObject({ ok: true, result: { value: false } });
    expect(second).toMatchObject({ ok: false, error: { detail: { setting: { state: "conflict", actual: false } } } });
    expect(await engine.execute(get, alerts)).toMatchObject(value(false));
    // First baseline, stale readback, delayed check, second baseline. The
    // subsequent ordinary read reuses the confirmed value.
    expect(infos()).toEqual([mac, mac, mac, mac]);
    expect(writes()).toBe(1);
  });

  it("drops the cache on removal even when the same camera id returns", async () => {
    let remove = false;
    const { engine, backend } = await setup(async (input, init) => {
      const res = await fetch(input, init);
      if (!remove || !String(input).endsWith(PATHS.objectList)) return res;
      const answer = await res.json();
      answer.data.device_list = [];
      return Response.json(answer);
    });
    expect(await engine.execute(get, alerts)).toMatchObject(value(true));
    remove = true;
    await backend.cameras({ connectionsOnly: true });
    remove = false;
    await backend.cameras({ connectionsOnly: true });
    expect(await engine.execute(get, alerts)).toMatchObject(value(true));
    expect(infos()).toEqual([mac, mac]);
  });

  it("honours the reset window even on deliberate refresh and save", async () => {
    const { engine } = await setup();
    wyze.rateLimit({ kind: "http", resetSec: 30, path: PATHS.deviceInfo });
    const limited = { ok: false, error: { code: "rate_limited", detail: { retryAfterSec: 30 } } };
    expect(await engine.execute(get, alerts)).toMatchObject(limited);
    const before = wyze.requests.length;
    expect(await engine.execute(get, { ...alerts, fresh: true })).toMatchObject(limited);
    expect(await engine.execute(set, off)).toMatchObject(limited);
    expect(wyze.requests).toHaveLength(before);
    now += 30_000;
    expect(await engine.execute(get, alerts)).toMatchObject(value(true));
    expect(writes()).toBe(0);
  });

  it.each(["missing", "split", "wrong camera"])("does not overwrite a %s motion baseline", async (fault) => {
    const { engine } = await setup(async (input, init) => {
      const res = await fetch(input, init);
      if (!String(input).endsWith(PATHS.deviceInfo)) return res;
      const answer = await res.json();
      if (fault === "wrong camera") answer.data.mac = "another";
      else answer.data.property_list.find((p: { pid: string }) => p.pid === "P1001").value = fault === "split" ? "0" : null;
      return Response.json(answer);
    });
    expect(await engine.execute(get, detection)).toMatchObject({ result: { fields: { motionDetection: { availability: "unavailable" } } } });
    expect(await engine.execute("camera.motion_detection.set", off)).toMatchObject({ ok: false, error: { code: "brand_error" } });
    expect(writes()).toBe(0);
  });

  it.each(["split", "absent"])("never confirms an accepted pair with %s readback", async (fault) => {
    const { engine } = await setup(async (input, init) => {
      const res = await fetch(input, init);
      if (!String(input).endsWith(PATHS.deviceInfo) || !writes()) return res;
      const answer = await res.json();
      answer.data.property_list.find((p: { pid: string }) => p.pid === "P1001").value = fault === "split" ? "1" : null;
      return Response.json(answer);
    });
    expect(await engine.execute("camera.motion_detection.set", off)).toMatchObject({
      ok: false, error: { detail: { setting: { state: "unverified", reason: fault === "split" ? "partial" : "read_failed" } } },
    });
    expect(writes()).toBe(2);
    expect(infos()).toEqual([mac, mac]);
  });

  it("reports the second field failure without replay, rollback or a false summary", async () => {
    const { engine } = await setup(async (input, init) => {
      if (String(input).endsWith(PATHS.setProperty) && String(init?.body).includes("P1001")) {
        wyze.refuseNext({ path: PATHS.setProperty, code: "1001" });
      }
      return fetch(input, init);
    });
    expect(await engine.execute("camera.motion_detection.set", off)).toMatchObject({
      ok: false, error: { detail: { setting: { state: "unverified", reason: "partial" } } },
    });
    expect(wyze.propertiesOf(mac)).toMatchObject({ P1047: "0", P1001: "1" });
    expect(await engine.execute(get, detection)).toMatchObject({ result: { fields: { motionDetection: { availability: "unavailable" } } } });
    expect(await engine.execute("camera.get", { camera })).toMatchObject({ result: { settings: { motionDetection: null } } });
    expect(writes()).toBe(2);
  });

  it.each(["budget", "pause"])("skips the delayed read when the %s prevents optional work", async (why) => {
    const limiter = new RateLimiter({ clock, perWindow: why === "budget" ? 5 : 30 });
    const { engine } = await setup(async (input, init) => {
      const res = await fetch(input, init);
      if (!String(input).endsWith(PATHS.deviceInfo) || !writes()) return res;
      const answer = await res.json();
      answer.data.property_list.find((p: { pid: string }) => p.pid === "P1").value = "1";
      if (why === "pause") limiter.pause(30_000);
      return Response.json(answer);
    }, limiter);
    expect(await engine.execute(set, off)).toMatchObject({ ok: false, error: { detail: { setting: { state: "mismatch", actual: true } } } });
    expect(infos()).toEqual([mac, mac]);
    expect(writes()).toBe(1);
  });
});
