/** The Wyze models table: every invented fake model is known and supported as EXPECTATIONS says. */

import { describe, expect, it } from "vitest";

import { DEVICES, EXPECTATIONS } from "../../../../test/fake-wyze/fixtures";
import { CAPABILITIES } from "../../model";
import { WYZE_CAPABILITIES } from "./backend";
import { WYZE_PROPERTY_MAP } from "./properties";
import { isCameraDevice, isSupportedModel, modelCapabilities, modelInfo, WYZE_MODELS } from "./models";

describe("Wyze models", () => {
  it("knows every camera model in the fake and supports exactly the expected ones", () => {
    for (const d of DEVICES) {
      const want = EXPECTATIONS.find((e) => e.mac === d.mac);
      expect(isCameraDevice(d.product_type, d.product_model), d.product_model).toBe(want?.camera);
      if (!want?.camera) continue;
      expect(WYZE_MODELS[d.product_model], d.product_model).toBeDefined();
      expect(isSupportedModel(d.product_model), d.product_model).toBe(want.supported);
    }
  });

  it("gives supported models the TUTK path and only capabilities the backend declares", () => {
    for (const [model, info] of Object.entries(WYZE_MODELS)) {
      const { capabilities, path } = modelCapabilities(model);
      expect(info.name.length).toBeGreaterThan(0);
      for (const c of capabilities) {
        expect(CAPABILITIES).toContain(c);
        expect(WYZE_CAPABILITIES).toContain(c);
      }
      if (info.path) {
        // WebRTC beside TUTK only where the path capture (2026-12-10) shows get-streams answering; TUTK stays preferred.
        expect(path).toEqual({ preferred: "tutk", override: null, offered: info.webrtc ? ["tutk", "webrtc"] : ["tutk"] });
        // The stream's capabilities, plus exactly the property map's controls: none without an entry.
        expect(capabilities).toEqual(["quality", "stream_path", "snapshot", "talk", ...Object.keys(WYZE_PROPERTY_MAP[model] ?? {}), ...(info.ptz ? ["ptz"] : []), ...(info.events ? ["events", "event_clips"] : [])]);
      }
      else {
        expect(capabilities).toEqual(["snapshot"]);
        expect(path).toEqual({ preferred: null, override: null, offered: [] });
      }
    }
  });

  it("offers webrtc only for HL_CAM4 and WYZE_CAKP2JFUS (path capture 2026-12-10), prefers it for none, and keeps Gwell models unsupported", () => {
    const webrtc = Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).path.offered?.includes("webrtc"));
    expect(webrtc.sort()).toEqual(["HL_CAM4", "WYZE_CAKP2JFUS"]);
    expect(Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).path.preferred === "webrtc")).toEqual([]);
    for (const m of ["HL_PAN4", "GW_GC1", "GW_GC2", "GW_BE1", "GW_DBD"]) expect(modelInfo(m).path, m).toBeNull();
  });

  it("gives pan and tilt to Cam Pan v3 only (go2rtc PR #2761), not Pan v1, v2, Pro or v4", () => {
    const panners = Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).capabilities.includes("ptz"));
    expect(panners).toEqual(["HL_PAN3"]);
    for (const m of ["WYZECP1_JEF", "HL_PAN2", "HL_PANP", "HL_PAN4"]) expect(modelCapabilities(m).capabilities, m).not.toContain("ptz");
  });

  it("gives events and event clips only to the models the capture shows an event list for (2026-12-06)", () => {
    const withEvents = Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).capabilities.includes("events"));
    expect(withEvents.sort()).toEqual(["HL_CAM4", "WYZE_CAKP2JFUS"]);
    for (const m of withEvents) expect(modelCapabilities(m).capabilities).toContain("event_clips");
    expect(Object.keys(WYZE_MODELS).filter((m) => modelCapabilities(m).capabilities.includes("event_clips")).sort()).toEqual(withEvents.sort());
  });

  it("names an unknown model by its id and does not support it; a known model counts as a camera whatever its type", () => {
    expect(modelInfo("XX_NEW1")).toEqual({ name: "XX_NEW1", path: null });
    expect(isSupportedModel("XX_NEW1")).toBe(false);
    expect(isCameraDevice("Camera", "XX_NEW1")).toBe(true);
    expect(isCameraDevice("Doorbell", "HL_DB2")).toBe(true);
    expect(isCameraDevice("Plug", "WLPP1CFH")).toBe(false);
    expect(isCameraDevice(undefined, undefined)).toBe(false);
  });
});
