/** The Wyze property map: every entry sourced, only played models, captured ids where the capture covers the model. */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CAPABILITY_METHODS, SESSION_SETTINGS } from "../../backend";
import { WYZE_CAPABILITIES } from "./backend";
import { isSupportedModel, modelCapabilities, WYZE_MODELS } from "./models";
import { controlFor, modelControls, propertyMap, readBool, WYZE_PROPERTY_MAP } from "./properties";

const CAPTURES = join(import.meta.dirname, "..", "..", "..", "..", "test", "fixtures", "wyze");

/** Property ids in each captured get_device_Info, by model. */
function capturedIds(): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  for (const f of readdirSync(CAPTURES)) {
    const m = /^get_device_Info\.(.+)\.json$/.exec(f);
    if (!m?.[1]) continue;
    const data = JSON.parse(readFileSync(join(CAPTURES, f), "utf8")) as { response: { data: { property_list: { pid: string }[] } } };
    out[m[1]] = new Set(data.response.data.property_list.map((p) => p.pid));
  }
  return out;
}

describe("Wyze property map", () => {
  it("maps only models Cam UI plays, each control with a source and a backend method", () => {
    for (const [model, controls] of Object.entries(WYZE_PROPERTY_MAP)) {
      expect(WYZE_MODELS[model], model).toBeDefined();
      expect(isSupportedModel(model), model).toBe(true);
      for (const [cap, spec] of Object.entries(controls)) {
        expect(spec.source.length, `${model} ${cap}`).toBeGreaterThan(0);
        expect(WYZE_CAPABILITIES).toContain(cap);
        expect(CAPABILITY_METHODS[cap as keyof typeof CAPABILITY_METHODS], cap).not.toBeNull();
        if (spec.via === "property") {
          expect(spec.pids.length).toBeGreaterThan(0);
          for (const pid of spec.pids) expect(pid).toMatch(/^P\d+$/);
          expect(spec.on).not.toBe(spec.off);
        } else if (spec.via === "action") {
          expect(spec.on).toMatch(/^[a-z_]+$/);
        }
      }
    }
  });

  it("uses only property ids the capture shows, for the models the capture covers", () => {
    const captured = capturedIds();
    expect(Object.keys(captured).sort()).toEqual(["HL_CAM4", "WYZE_CAKP2JFUS"]);
    for (const [model, ids] of Object.entries(captured)) {
      for (const [cap, spec] of Object.entries(modelControls(model))) {
        const used = [...(spec.via === "property" ? spec.pids : []), ...(spec.read ? [spec.read.pid] : [])];
        for (const pid of used) expect(ids.has(pid), `${model} ${cap} ${pid}`).toBe(true);
      }
    }
  });

  it("grants no control to a model without an entry", () => {
    for (const model of Object.keys(WYZE_MODELS)) {
      if (!(model in WYZE_PROPERTY_MAP)) expect(modelControls(model), model).toEqual({});
    }
    expect(modelControls("XX_NEW1")).toEqual({});
    expect(controlFor("XX_NEW1", "power")).toBeNull();
  });

  it("maps spotlight on HL_CAM4 only, from P1063 as the 2026-12-06 capture showed, and no other light or picture setting", () => {
    // Only HL_CAM4#2 had its spotlight toggled between the two runs (1 off, 2 on), and only P1063 moved (#138).
    const runs = ["properties.before.json", "properties.json"].map(
      (f) => (JSON.parse(readFileSync(join(CAPTURES, f), "utf8")) as { cameras: Record<string, Record<string, string>> }).cameras,
    );
    const [before, after] = runs;
    expect(before?.["HL_CAM4#2"]?.P1063).toBe("2");
    expect(after?.["HL_CAM4#2"]?.P1063).toBe("1");
    expect(controlFor("HL_CAM4", "spotlight")).toMatchObject({ via: "property", pids: ["P1063"], on: "2", off: "1", read: { pid: "P1063", on: "2", off: "1" } });
    expect(controlFor("HL_CAM4", "spotlight")?.source).toContain("2026-12-06");
    for (const [model, controls] of Object.entries(WYZE_PROPERTY_MAP)) {
      if (model !== "HL_CAM4") expect(controls.spotlight, model).toBeUndefined();
    }
    // Not in property_list on HL_CAM4 (they need P2P), and not captured on WYZE_CAKP2JFUS: unmapped on both.
    for (const model of ["HL_CAM4", "WYZE_CAKP2JFUS"]) {
      for (const cap of ["night_vision", "status_light", "flip"] as const) expect(controlFor(model, cap), `${model} ${cap}`).toBeNull();
    }
  });

  it("routes night vision, status light, flip and the logo over the session for no model (M6.8: no public non-AGPL source)", () => {
    // docs/wyze-api/endpoints.md#camera-session-settings records the search.
    for (const model of Object.keys(WYZE_MODELS)) {
      const controls = modelControls(model);
      for (const cap of SESSION_SETTINGS) {
        expect(controls[cap], `${model} ${cap}`).toBeUndefined();
        expect(modelCapabilities(model).capabilities, `${model} ${cap}`).not.toContain(cap);
      }
      for (const [cap, spec] of Object.entries(controls)) expect(spec.via, `${model} ${cap}`).not.toBe("session");
    }
    // The capability comes only from a map entry: a session entry (none today) would grant it.
    const map = WYZE_PROPERTY_MAP as Record<string, Record<string, unknown>>;
    const saved = map.HL_CAM4;
    try {
      map.HL_CAM4 = { ...saved, flip: { via: "session", source: "test" } };
      expect(modelCapabilities("HL_CAM4").capabilities).toContain("flip");
      expect(modelCapabilities("HL_CAM4").capabilities).not.toContain("night_vision");
    } finally {
      map.HL_CAM4 = saved as Record<string, unknown>;
    }
  });

  it("reads property_list values as strings and maps them to on, off or unknown", () => {
    const props = propertyMap([{ pid: "P1", value: "1" }, { pid: "P3", value: 0 }, { pid: 5, value: "1" }, { pid: "P9" }, null]);
    expect(props).toEqual({ P1: "1", P3: "0" });
    expect(propertyMap(undefined)).toEqual({});
    expect(readBool(props, { pid: "P1", on: "1", off: "0" })).toBe(true);
    expect(readBool(props, { pid: "P3", on: "1", off: "0" })).toBe(false);
    expect(readBool(props, { pid: "P3", on: "1", off: "2" })).toBeNull();
    expect(readBool(props, { pid: "P7", on: "1", off: "0" })).toBeNull();
    expect(readBool(props, undefined)).toBeNull();
  });
});
