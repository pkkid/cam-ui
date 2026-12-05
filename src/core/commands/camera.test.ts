import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEVICES, EXPECTATIONS, iotcInfo, PLAIN } from "../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../test/fake-wyze/server";
import type { Backend, BrandSecrets } from "../backend";
import { createWyzeBackend } from "../brands/wyze/backend";
import { cameraId } from "../brands/wyze/cameras";
import { hashPassword, WyzeClient } from "../brands/wyze/client";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createEngine, memorySettings } from "../engine";
import type { CameraView } from "../model";
import { cameraParam, defineCommand } from "../spec";
import { allCommands } from "../registry";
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
        const row = res.cameras.find((c) => c.camera === cameraId(e.mac));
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

