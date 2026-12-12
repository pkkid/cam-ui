import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEVICES, EXPECTATIONS, iotcInfo, PLAIN } from "../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../test/fake-wyze/server";
import { type Backend, BackendError, type BrandSecrets, missingMethods, onSession, SESSION_SETTINGS } from "../backend";
import { createWyzeBackend } from "../brands/wyze/backend";
import { cameraId } from "../brands/wyze/cameras";
import { hashPassword, WyzeClient } from "../brands/wyze/client";
import { createDemoBackend, createDemoStreams, DEMO_IDS, type DemoBackend } from "../demo";
import { RESTART_MS, SIREN_MS } from "../demo/backend";
import { createEngine, memorySettings } from "../engine";
import type { CameraChange, CameraView, Capability, EventView } from "../model";
import { cameraParam, defineCommand } from "../spec";
import { allCommands } from "../registry";
import type { CameraSetting, StreamServer } from "../streams";
import { byWallOrder, type ImportResult } from "./camera";
import { demoEngine, run, runErr, runOk } from "./testkit";

describe("camera.list", () => {
  it("lists the seven demo cameras with their states and capabilities", async () => {
    const cams = await runOk<CameraView[]>("camera.list");
    expect(cams).toHaveLength(7);
    expect(cams.map((c) => c.displayName)).toEqual(["Backyard", "Driveway", "Front door", "Garage", "Living room", "Nursery", "Shed"]);
    const byName = Object.fromEntries(cams.map((c) => [c.name, c]));
    expect(byName.Garage?.state).toBe("offline");
    expect(byName["Living room"]?.state).toBe("off");
    expect(byName["Front door"]?.state).toBe("live");
    expect(byName.Shed?.capabilities).toEqual([]);
    for (const c of cams) {
      expect(c.hidden).toBe(false);
      expect(c.group).toBeNull();
      expect(c.localName).toBeNull();
      expect(c).not.toHaveProperty("url");
    }
  });

  it("follows the wall order, local names and hidden flags from settings", async () => {
    const engine = demoEngine({
      settings: {
        groups: ["Outside", "Inside"],
        cameras: {
          [DEMO_IDS.shed]: { order: 0, group: "Outside" },
          [DEMO_IDS.nursery]: { order: 1, name: "Baby", hidden: true, group: "Inside" },
          [DEMO_IDS.driveway]: { group: "Gone" },
        },
      },
    });
    const cams = await runOk<CameraView[]>("camera.list", {}, engine);
    expect(cams.slice(0, 2).map((c) => c.displayName)).toEqual(["Shed", "Baby"]);
    const baby = cams[1];
    expect(baby).toMatchObject({ name: "Nursery", localName: "Baby", hidden: true, group: "Inside", order: 1 });
    // A group that is not in the group list is no group.
    expect(cams.find((c) => c.id === DEMO_IDS.driveway)?.group).toBeNull();

    const outside = await runOk<CameraView[]>("camera.list", { group: "outside" }, engine);
    expect(outside.map((c) => c.id)).toEqual([DEMO_IDS.shed]);
  });

  it("answers bad_params for an unknown group or a bad param", async () => {
    expect((await runErr("camera.list", { group: "Nope" })).code).toBe("bad_params");
    expect((await runErr("camera.list", { group: 3 })).code).toBe("bad_params");
    expect((await runErr("camera.list", { extra: true })).code).toBe("bad_params");
  });

  it("is empty when the account has no cameras or nobody is signed in", async () => {
    expect(await runOk("camera.list", {}, demoEngine({ backend: createDemoBackend({ scenario: "empty" }) }))).toEqual([]);
    expect(await runOk("camera.list", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }))).toEqual([]);
  });

  it("sorts ordered cameras first, then by name", () => {
    const v = (displayName: string, order: number | null) => ({ displayName, order, id: displayName }) as CameraView;
    expect([v("b", null), v("a", null), v("z", 2), v("y", 1)].sort(byWallOrder).map((c) => c.displayName)).toEqual(["y", "z", "a", "b"]);
  });
});

describe("missing connection details", () => {
  /** No stream statuses, and sources for every camera but the ones left out (or not known: null). */
  const engineServing = (served: (ids: string[]) => string[] | null) => {
    const backend = createDemoBackend();
    const ids = backend.world.fixtures().cameras.map((dc) => dc.camera.id);
    const fail = async () => {
      throw new Error("no stream");
    };
    return demoEngine({ backend, streams: { status: async () => [], connect: fail, restart: fail, setQuality: fail, served: async () => served(ids) } });
  };
  const states = async (engine: ReturnType<typeof engineServing>) =>
    Object.fromEntries((await runOk<CameraView[]>("camera.list", {}, engine)).map((c) => [c.name, c.state]));

  it("shows a supported camera its brand gave no source for as unsupported, not connecting", async () => {
    const engine = engineServing((ids) => ids.filter((id) => id !== DEMO_IDS.frontDoor && id !== DEMO_IDS.garage));
    const byName = await states(engine);
    expect(byName["Front door"]).toBe("unsupported");
    // The brand's own state wins: offline stays offline, and a camera with a source is connecting.
    expect(byName.Garage).toBe("offline");
    expect(byName.Driveway).toBe("connecting");
    const front = await runOk<CameraView>("camera.get", { camera: "Front door" }, engine);
    expect(front).toMatchObject({ state: "unsupported", missingDetails: true, path: { preferred: expect.any(String) } });
    // Only the camera missing its details carries the flag.
    const list = await runOk<CameraView[]>("camera.list", {}, engine);
    expect(list.filter((c) => c.missingDetails).map((c) => c.name)).toEqual(["Front door"]);
  });

  it("keeps connecting when the sources are not known", async () => {
    const engine = engineServing(() => null);
    expect((await states(engine))["Front door"]).toBe("connecting");
    expect((await runOk<CameraView>("camera.get", { camera: "Front door" }, engine)).missingDetails).toBeUndefined();
  });
});

describe("camera.get", () => {
  it("finds a camera by id, brand name or local name", async () => {
    const engine = demoEngine({ settings: { cameras: { [DEMO_IDS.frontDoor]: { name: "Porch" } } } });
    const byId = await runOk<CameraView>("camera.get", { camera: DEMO_IDS.frontDoor }, engine);
    expect(byId).toMatchObject({ id: DEMO_IDS.frontDoor, name: "Front door", displayName: "Porch", state: "live" });
    expect(byId.firmware).not.toBeNull();
    expect((await runOk<CameraView>("camera.get", { camera: "front DOOR" }, engine)).id).toBe(DEMO_IDS.frontDoor);
    expect((await runOk<CameraView>("camera.get", { camera: "porch" }, engine)).id).toBe(DEMO_IDS.frontDoor);
  });

  it("works on the video-only camera", async () => {
    const shed = await runOk<CameraView>("camera.get", { camera: "Shed" });
    expect(shed).toMatchObject({ id: DEMO_IDS.shed, capabilities: [] });
  });

  it("answers bad_params without a camera or for an unknown one", async () => {
    expect((await runErr("camera.get", {})).code).toBe("bad_params");
    expect((await runErr("camera.get", { camera: "" })).code).toBe("bad_params");
    expect((await runErr("camera.get", { camera: "Attic" })).code).toBe("bad_params");
  });
});

describe("needs", () => {
  it("answers not_supported on the video-only camera for a command that needs a capability it lacks", async () => {
    // A test-only command that needs quality, so the check is the engine's, not stream.quality.set's.
    let ran = false;
    const quality = defineCommand({
      id: "test.quality.set",
      label: "Stream quality",
      params: z.object({ camera: cameraParam, quality: z.enum(["hd", "sd"]) }),
      effect: "write",
      needs: "quality",
      run: async () => {
        ran = true;
        return null;
      },
    });
    const engine = demoEngine({ commands: [...allCommands(), quality] });
    const res = await run("test.quality.set", { camera: "Shed", quality: "sd" }, engine);
    expect(res).toMatchObject({ ok: false, error: { code: "not_supported", detail: { capability: "quality" } } });
    expect(ran).toBe(false);
    expect(await run("test.quality.set", { camera: "Front door", quality: "sd" }, engine)).toEqual({ ok: true, result: null });
  });
});

describe("camera.import", () => {
  it("re-reads every demo camera and reports each ready", async () => {
    const res = await runOk<ImportResult>("camera.import");
    expect(res.cameras).toHaveLength(7);
    for (const c of res.cameras) expect(c).toMatchObject({ ready: true, status: "Ready, local" });
    expect(res.message).toBe("Imported 7 cameras: 7 ready.");
    expect(JSON.stringify(res)).not.toMatch(/"url"|demo:\/\//);
    expect(await runOk<ImportResult>("camera.import", { brand: "demo" })).toMatchObject({ cameras: expect.any(Array) });
  });

  it("answers bad_params for an unknown brand or param, and not_signed_in for a signed-out brand", async () => {
    expect((await runErr("camera.import", { brand: "nope" })).code).toBe("bad_params");
    expect((await runErr("camera.import", { extra: 1 })).code).toBe("bad_params");
    const signedOut = demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) });
    expect(await runOk<ImportResult>("camera.import", {}, signedOut)).toEqual({ cameras: [], errors: [], message: "No cameras found." });
    expect((await runErr("camera.import", { brand: "demo" }, signedOut)).code).toBe("not_signed_in");
  });

  it("reports the brands that still answer when one fails", async () => {
    const demo = createDemoBackend();
    const broken: Backend = { ...createDemoBackend(), brand: "broken", label: "Broken", cameras: async () => Promise.reject(new Error("boom")) };
    const engine = createEngine({ backends: [demo, broken], settings: memorySettings() });
    const res = await runOk<ImportResult>("camera.import", {}, engine);
    expect(res.cameras).toHaveLength(7);
    expect(res.errors).toEqual([{ brand: "broken", code: "brand_error", message: "Broken cameras could not be read." }]);
    expect(res.message).toBe("Imported 7 cameras: 7 ready. Broken cameras could not be read.");
    expect((await runErr("camera.import", { brand: "broken" }, engine)).code).toBe("brand_error");
  });

  it("is a write on the account that needs no confirm", async () => {
    const spec = allCommands().find((c) => c.id === "camera.import");
    expect(spec).toMatchObject({ effect: "write", scope: "account", invalidates: ["cameras", "streams"] });
  });

  describe("on the Wyze backend and the fake", () => {
    let wyze: FakeWyze;
    beforeEach(async () => {
      wyze = await startFakeWyze();
    });
    afterEach(async () => {
      await wyze.close();
    });

    /** The Wyze backend with a session on the fake (status forced signed in until M3.6 fills it). */
    async function wyzeEngine(): Promise<{ backend: Backend; secrets: { data: Record<string, unknown> | null } }> {
      const c = new WyzeClient({ hosts: wyze.hosts, retryBackoffMs: [0, 0] });
      const r = await c.auth<{ access_token: string; refresh_token: string }>({
        path: PATHS.login,
        body: { email: PLAIN.email, password: hashPassword(PLAIN.password) },
        apiKey: { keyId: PLAIN.keyId, apiKey: PLAIN.apiKey },
      });
      const secrets: BrandSecrets & { data: Record<string, unknown> | null } = {
        data: { tokens: { accessToken: r.access_token, refreshToken: r.refresh_token } },
        load: async () => secrets.data,
        save: async (d) => {
          secrets.data = structuredClone(d);
          return "keychain";
        },
        clear: async () => {
          secrets.data = null;
        },
        storage: async () => "keychain",
      };
      const inner = createWyzeBackend({ secrets, hosts: wyze.hosts, retryBackoffMs: [0, 0] });
      const backend: Backend = { ...inner, status: async () => ({ ...(await inner.status()), signedIn: true }) };
      return { backend, secrets };
    }

    it("reports each camera Ready, local or Not supported, and stores the keys only in secrets", async () => {
      const { backend, secrets } = await wyzeEngine();
      const engine = createEngine({ backends: [backend], settings: memorySettings() });
      const res = await runOk<ImportResult>("camera.import", {}, engine);
      const cams = EXPECTATIONS.filter((e) => e.camera);
      expect(res.cameras).toHaveLength(cams.length);
      for (const e of cams) {
        const row = res.cameras.find((c) => c.camera === cameraId(e.mac, secrets.data?.idKey as string));
        expect(row, e.mac).toMatchObject({ brand: "wyze", ready: e.supported, status: e.supported ? "Ready, local" : "Not supported" });
      }
      expect(res.message).toBe(`Imported ${cams.length} cameras: ${cams.length - 1} ready, 1 not ready.`);
      expect(res.errors).toEqual([]);
      const stored = JSON.stringify(secrets.data?.cameras);
      for (const d of DEVICES.filter((x) => x.product_type === "Camera" && x.product_model !== "GW_BE1")) expect(stored).toContain(iotcInfo(d).enr);
    });

    it("no camera.* result holds a key, a source URL or a token (the result-schema check)", async () => {
      const { backend, secrets } = await wyzeEngine();
      const engine = createEngine({ backends: [backend], settings: memorySettings() });
      const keys = DEVICES.flatMap((d) => (d.product_type === "Camera" ? [iotcInfo(d).p2p_id, iotcInfo(d).enr] : []));
      const results: unknown[] = [
        await runOk("camera.import", {}, engine),
        await runOk("camera.list", {}, engine),
        await runOk("camera.get", { camera: "Nursery" }, engine),
        await runOk("camera.get", { camera: "Gate" }, engine),
      ];
      // A supported camera Wyze gives no details for is not ready, not unsupported.
      const nursery = wyze.devicesOf(PLAIN.email).find((d) => d.mac === "02AA00000007");
      if (nursery) nursery.product_type = "Doorbell";
      const again = await runOk<ImportResult>("camera.import", {}, createEngine({ backends: [(await wyzeEngine()).backend], settings: memorySettings() }));
      expect(again.cameras.find((c) => c.name === "Nursery")).toMatchObject({ ready: false, status: "Missing connection details" });
      const tokens = Object.values((secrets.data?.tokens ?? {}) as Record<string, string>);
      expect(tokens.length).toBe(2);
      for (const r of results) {
        const text = JSON.stringify(r);
        for (const k of [...keys, ...tokens, PLAIN.apiKey, PLAIN.keyId]) expect(text).not.toContain(k);
        expect(text).not.toMatch(/wyze:\/\/|"url"|"enr"|"p2pId"|uid=/);
      }
      const list = results[1] as CameraView[];
      expect(list.find((c) => c.name === "Gate")?.state).toBe("unsupported");
      expect(list.find((c) => c.name === "Garage")?.state).toBe("offline");
      expect(list.find((c) => c.name === "Hallway")?.state).toBe("connecting");
    });
  });
});


describe("camera controls", () => {
  const NOW = Date.parse("2026-12-04T16:42:07Z");

  /** A demo engine on a clock the test moves, with its backend for the state the model has no field for. */
  function controls() {
    let t = NOW;
    const backend = createDemoBackend({ clock: () => t });
    const engine = demoEngine({ backend, clock: () => t });
    return {
      backend,
      engine,
      advance: (ms: number) => {
        t += ms;
      },
      get: (camera: string) => runOk<CameraView>("camera.get", { camera }, engine),
    };
  }

  type Case = {
    id: string;
    /** A camera that has the capability. */
    camera: string;
    /** Params besides camera for a success. */
    params: Record<string, unknown>;
    confirm: "always" | "when_off" | "never";
    /** A bad value for the command's own param, or null when it takes none. */
    bad: Record<string, unknown> | null;
    setting: string;
    value: string | boolean | null;
    message?: string;
    /** The demo state after the write. */
    check(w: ReturnType<typeof controls>): Promise<void>;
  };

  const settingOf = async (w: ReturnType<typeof controls>, camera: string) => (await w.get(camera)).settings;

  const CASES: Case[] = [
    {
      id: "camera.rename",
      camera: "Backyard",
      params: { name: "Back garden" },
      confirm: "never",
      bad: { name: "  " },
      setting: "name",
      value: "Back garden",
      check: async (w) => expect((await w.get(DEMO_IDS.backyard)).name).toBe("Back garden"),
    },
    {
      id: "camera.on",
      camera: "Living room",
      params: {},
      confirm: "never",
      bad: null,
      setting: "on",
      value: true,
      message: "Requested power on for Living room.",
      check: async (w) => expect(await w.get(DEMO_IDS.livingRoom)).toMatchObject({ on: true, state: "live" }),
    },
    {
      id: "camera.off",
      camera: "Driveway",
      params: {},
      confirm: "always",
      bad: null,
      setting: "on",
      value: false,
      message: "Requested power off for Driveway.",
      check: async (w) => expect(await w.get(DEMO_IDS.driveway)).toMatchObject({ on: false, state: "off" }),
    },
    {
      id: "camera.restart",
      camera: "Backyard",
      params: {},
      confirm: "always",
      bad: null,
      setting: "restart",
      value: null,
      message: "Requested restart of Backyard.",
      check: async (w) => {
        expect((await w.get(DEMO_IDS.backyard)).state).toBe("connecting");
        w.advance(RESTART_MS + 1);
        expect((await runOk<CameraView>("camera.get", { camera: DEMO_IDS.backyard }, w.engine)).state).toBe("live");
      },
    },
    {
      id: "camera.motion_detection.set",
      camera: "Driveway",
      params: { enabled: false },
      confirm: "when_off",
      bad: { enabled: "no" },
      setting: "motionDetection",
      value: false,
      message: "Motion detection off for Driveway.",
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).motionDetection).toBe(false),
    },
    {
      id: "camera.notifications.set",
      camera: "Driveway",
      params: { enabled: false },
      confirm: "when_off",
      bad: { enabled: 1 },
      setting: "notifications",
      value: false,
      message: "Notifications off for Driveway.",
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).notifications).toBe(false),
    },
    {
      id: "camera.night_vision.set",
      camera: "Driveway",
      params: { mode: "off" },
      confirm: "never",
      bad: { mode: "dim" },
      setting: "nightVision",
      value: "off",
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).nightVision).toBe("off"),
    },
    {
      id: "camera.status_light.set",
      camera: "Driveway",
      params: { enabled: false },
      confirm: "never",
      bad: { enabled: null },
      setting: "statusLight",
      value: false,
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).statusLight).toBe(false),
    },
    {
      id: "camera.flip.set",
      camera: "Driveway",
      params: { flipped: true },
      confirm: "never",
      bad: { flipped: "yes" },
      setting: "flipped",
      value: true,
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).flipped).toBe(true),
    },
    {
      id: "camera.spotlight.set",
      camera: "Driveway",
      params: { on: true },
      confirm: "never",
      bad: { on: "bright" },
      setting: "spotlight",
      value: true,
      check: async (w) => expect((await settingOf(w, DEMO_IDS.driveway)).spotlight).toBe(true),
    },
    {
      id: "camera.floodlight.set",
      camera: "Backyard",
      params: { on: true },
      confirm: "never",
      bad: { on: 2 },
      setting: "floodlight",
      value: true,
      check: async (w) => expect((await settingOf(w, DEMO_IDS.backyard)).floodlight).toBe(true),
    },
    {
      id: "camera.siren.start",
      camera: "Nursery",
      params: {},
      confirm: "always",
      bad: null,
      setting: "siren",
      value: true,
      message: "Requested siren on Nursery.",
      check: async (w) => {
        expect(w.backend.extras(DEMO_IDS.nursery).siren).toBe(true);
        // The demo siren stops itself after 30 s on the demo clock.
        w.advance(SIREN_MS + 1);
        expect(w.backend.extras(DEMO_IDS.nursery).siren).toBe(false);
      },
    },
    {
      id: "camera.siren.stop",
      camera: "Nursery",
      params: {},
      confirm: "never",
      bad: null,
      setting: "siren",
      value: false,
      message: "Requested siren stop on Nursery.",
      check: async (w) => expect(w.backend.extras(DEMO_IDS.nursery).siren).toBe(false),
    },
  ];

  it("camera.siren.stop silences a sounding siren", async () => {
    const w = controls();
    await runOk("camera.siren.start", { camera: "Nursery", confirm: true }, w.engine);
    expect(w.backend.extras(DEMO_IDS.nursery).siren).toBe(true);
    await runOk("camera.siren.stop", { camera: "Nursery" }, w.engine);
    expect(w.backend.extras(DEMO_IDS.nursery).siren).toBe(false);
  });

  it("renames an offline camera, as the rename changes only the brand's account", async () => {
    const w = controls();
    expect((await runOk<CameraChange>("camera.rename", { camera: "Garage", name: "Workshop" }, w.engine)).value).toBe("Workshop");
    expect((await w.get(DEMO_IDS.garage)).name).toBe("Workshop");
  });

  it("covers every control command in the catalogue", () => {
    const ids = allCommands().map((c) => c.id);
    for (const c of CASES) expect(ids, c.id).toContain(c.id);
    expect(CASES).toHaveLength(13);
  });

  for (const c of CASES) {
    describe(c.id, () => {
      it("applies the write to the demo and answers what changed", async () => {
        const w = controls();
        const confirm = c.confirm === "never" ? {} : { confirm: true };
        const res = await runOk<CameraChange>(c.id, { camera: c.camera, ...c.params, ...confirm }, w.engine);
        expect(res).toMatchObject({ setting: c.setting, value: c.value });
        expect(res.camera).toMatch(/^wyze:/);
        expect(res.message).toMatch(/\.$/);
        if (c.message) expect(res.message).toBe(c.message);
        await c.check(w);
      });

      it("answers bad_params for a missing camera, an unknown camera or a bad value", async () => {
        const w = controls();
        const confirm = { confirm: true };
        expect((await runErr(c.id, { ...c.params, ...confirm }, w.engine)).code).toBe("bad_params");
        expect((await runErr(c.id, { camera: "Nope", ...c.params, ...confirm }, w.engine)).code).toBe("bad_params");
        expect((await runErr(c.id, { camera: c.camera, ...c.params, extra: 1, ...confirm }, w.engine)).code).toBe("bad_params");
        if (c.bad) expect((await runErr(c.id, { camera: c.camera, ...c.bad, ...confirm }, w.engine)).code).toBe("bad_params");
      });

      it("answers not_supported on the video-only Shed, before any confirm", async () => {
        const err = await runErr(c.id, { camera: "Shed", ...c.params });
        expect(err.code).toBe("not_supported");
      });

      it(c.confirm === "never" ? "never asks to confirm" : c.confirm === "always" ? "needs confirm, and changes nothing without it" : "needs confirm only when turning off", async () => {
        const w = controls();
        const before = await w.get(c.camera);
        const res = await run(c.id, { camera: c.camera, ...c.params }, w.engine);
        if (c.confirm === "never") {
          expect(res.ok).toBe(true);
          return;
        }
        expect(res.ok ? null : res.error.code).toBe("needs_confirm");
        if (!res.ok) expect(res.error.message).toContain(before.displayName);
        // Nothing changed.
        expect(await w.get(c.camera)).toMatchObject({ on: before.on, settings: before.settings, state: before.state });
        if (c.confirm === "when_off") {
          const key = Object.keys(c.params)[0] as string;
          expect((await run(c.id, { camera: c.camera, [key]: true }, w.engine)).ok).toBe(true);
        }
      });
    });
  }

  it("uses the local name in messages and confirms", async () => {
    const engine = demoEngine({ settings: { cameras: { [DEMO_IDS.driveway]: { name: "Carport" } } } });
    expect((await runErr("camera.notifications.set", { camera: "Driveway", enabled: false }, engine)).message).toBe(
      "Turns off push notifications for Carport. You may miss alerts from this camera until you turn them back on.",
    );
    expect((await runErr("camera.off", { camera: "Carport" }, engine)).message).toBe(
      "Turns off Carport. It stops streaming, recording and detecting motion until you turn it back on.",
    );
    expect((await runOk<CameraChange>("camera.night_vision.set", { camera: "Carport", mode: "on" }, engine)).message).toBe("Night vision on for Carport.");
  });

  it("answers camera_offline for an offline camera, and an off camera can only be turned on", async () => {
    expect((await runErr("camera.night_vision.set", { camera: "Garage", mode: "on" })).code).toBe("camera_offline");
    expect((await runErr("camera.restart", { camera: "Garage", confirm: true })).code).toBe("camera_offline");
    const w = controls();
    expect((await runErr("camera.night_vision.set", { camera: "Living room", mode: "on" }, w.engine)).code).toBe("camera_offline");
    expect((await runOk<CameraChange>("camera.on", { camera: "Living room" }, w.engine)).value).toBe(true);
  });

  it("turning a camera off stops its siren", async () => {
    const w = controls();
    await runOk("camera.siren.start", { camera: "Driveway", confirm: true }, w.engine);
    await runOk("camera.off", { camera: "Driveway", confirm: true }, w.engine);
    expect(w.backend.extras(DEMO_IDS.driveway).siren).toBe(false);
  });

  it("shows a rename on the next event.list, not after the events cache expires", async () => {
    const engine = demoEngine();
    const names = async () =>
      new Set((await runOk<EventView[]>("event.list", {}, engine)).filter((e) => e.camera === DEMO_IDS.backyard).map((e) => e.name));
    expect(await names()).toEqual(new Set(["Backyard"]));
    await runOk("camera.rename", { camera: "Backyard", name: "Yard" }, engine);
    expect(await names()).toEqual(new Set(["Yard"]));
  });

  it("keeps a local name over the brand's after a rename", async () => {
    const engine = demoEngine({ settings: { cameras: { [DEMO_IDS.backyard]: { name: "Garden" } } } });
    const res = await runOk<CameraChange>("camera.rename", { camera: "Garden", name: "Yard" }, engine);
    expect(res).toMatchObject({ name: "Garden", value: "Yard", message: "Renamed Garden to Yard." });
  });
});

/** Gives a demo camera the `logo` capability, if its fixture does not already. */
const withLogo = (backend: DemoBackend, id: string): void => {
  const caps = backend.world.camera(id).camera.capabilities;
  if (!caps.includes("logo")) caps.push("logo");
};

describe("settings over the camera session", () => {
  type Sent = [string, CameraSetting];
  /**
   * A demo engine whose backend routes night vision, the status light and
   * flip over the camera session (as a brand that lists them in
   * `sessionSettings`), with `logo` on Driveway, Garage (offline) and Living
   * room (off). `setting` records each call before the demo streams apply it.
   */
  const sessionEngine = (opts: { route?: boolean; withSetting?: boolean } = {}) => {
    const backend = createDemoBackend();
    if (opts.route !== false) Object.assign(backend, { sessionSettings: ["night_vision", "status_light", "flip"] });
    for (const id of [DEMO_IDS.driveway, DEMO_IDS.garage, DEMO_IDS.livingRoom]) withLogo(backend, id);
    const demo = createDemoStreams(backend);
    const sent: Sent[] = [];
    const streams: StreamServer = { ...demo };
    if (opts.withSetting === false) delete streams.setting;
    else streams.setting = async (camera, setting) => {
      sent.push([camera, setting]);
      return demo.setting?.(camera, setting);
    };
    const engine = demoEngine({ backend, streams });
    const settingsOf = (id: string) => backend.world.camera(id).camera.settings;
    return { backend, engine, sent, settingsOf };
  };

  const SESSION_CASES = [
    { id: "camera.night_vision.set", params: { mode: "on" }, bad: { mode: "dim" }, setting: { name: "night_vision", value: "on" }, field: "nightVision", value: "on" },
    { id: "camera.status_light.set", params: { enabled: false }, bad: { enabled: "off" }, setting: { name: "status_light", value: false }, field: "statusLight", value: false },
    { id: "camera.flip.set", params: { flipped: true }, bad: { flipped: 1 }, setting: { name: "flip", value: true }, field: "flipped", value: true },
    { id: "camera.logo.set", params: { enabled: false }, bad: { enabled: null }, setting: { name: "logo", value: false }, field: "logo", value: false },
  ] as const;

  for (const c of SESSION_CASES) {
    describe(c.id, () => {
      it("goes to ctx.streams.setting, and the demo keeps the value", async () => {
        const w = sessionEngine();
        const res = await runOk<CameraChange>(c.id, { camera: "Driveway", ...c.params }, w.engine);
        expect(res).toMatchObject({ camera: DEMO_IDS.driveway, value: c.value });
        expect(res.message).toMatch(/ for Driveway\.$/);
        expect(w.sent).toEqual([[DEMO_IDS.driveway, c.setting]]);
        expect((w.settingsOf(DEMO_IDS.driveway) as Record<string, unknown>)[c.field]).toBe(c.value);
        expect((await runOk<CameraView>("camera.get", { camera: "Driveway" }, w.engine)).settings).toMatchObject({ [c.field]: c.value });
      });

      it("answers bad_params for a bad value or a missing camera, and sends nothing", async () => {
        const w = sessionEngine();
        expect((await runErr(c.id, { camera: "Driveway", ...c.bad }, w.engine)).code).toBe("bad_params");
        expect((await runErr(c.id, { ...c.params }, w.engine)).code).toBe("bad_params");
        expect((await runErr(c.id, { camera: "Nope", ...c.params }, w.engine)).code).toBe("bad_params");
        expect(w.sent).toEqual([]);
      });

      it("answers not_supported on the video-only Shed, and where the stream server cannot set it", async () => {
        const w = sessionEngine();
        expect((await runErr(c.id, { camera: "Shed", ...c.params }, w.engine)).code).toBe("not_supported");
        expect(w.sent).toEqual([]);
        const none = sessionEngine({ withSetting: false });
        expect((await runErr(c.id, { camera: "Driveway", ...c.params }, none.engine)).code).toBe("not_supported");
      });

      it("answers camera_offline for an offline or off camera", async () => {
        const w = sessionEngine();
        expect((await runErr(c.id, { camera: "Garage", ...c.params }, w.engine)).code).toBe("camera_offline");
        expect((await runErr(c.id, { camera: "Living room", ...c.params }, w.engine)).code).toBe("camera_offline");
      });
    });
  }

  it("keeps night vision, the status light and flip on setProperty for a backend that does not route them", async () => {
    const w = sessionEngine({ route: false });
    await runOk("camera.night_vision.set", { camera: "Driveway", mode: "off" }, w.engine);
    await runOk("camera.status_light.set", { camera: "Driveway", enabled: false }, w.engine);
    await runOk("camera.flip.set", { camera: "Driveway", flipped: true }, w.engine);
    expect(w.sent).toEqual([]);
    expect(w.settingsOf(DEMO_IDS.driveway)).toMatchObject({ nightVision: "off", statusLight: false, flipped: true });
    // The logo has no backend route: always the session.
    await runOk("camera.logo.set", { camera: "Driveway", enabled: true }, w.engine);
    expect(w.sent).toEqual([[DEMO_IDS.driveway, { name: "logo", value: true }]]);
  });

  it("maps the stream server's 409 (camera_offline) and 501 (not_supported) through", async () => {
    const backend = createDemoBackend();
    withLogo(backend, DEMO_IDS.driveway);
    for (const code of ["camera_offline", "not_supported"] as const) {
      const streams: StreamServer = {
        ...createDemoStreams(backend),
        setting: async () => {
          throw new BackendError(code, "From the stream server.");
        },
      };
      expect((await runErr("camera.logo.set", { camera: "Driveway", enabled: true }, demoEngine({ backend, streams }))).code).toBe(code);
    }
  });

  it("onSession: logo always, the other three only when listed, never anything else", () => {
    const backend = createDemoBackend();
    expect(SESSION_SETTINGS.filter((s) => onSession(backend, s))).toEqual(["logo"]);
    const routed = { ...backend, sessionSettings: ["night_vision", "flip", "spotlight"] as Capability[] };
    expect(SESSION_SETTINGS.filter((s) => onSession(routed, s))).toEqual(["night_vision", "flip", "logo"]);
    expect(onSession(routed, "spotlight")).toBe(false);
    expect(missingMethods({ ...routed, setProperty: undefined }, ["night_vision", "flip", "logo", "status_light"])).toEqual([{ capability: "status_light", method: "setProperty" }]);
  });
});
