/**
 * The Wyze property map: for each camera model, the controls Cam UI may
 * offer and how Wyze takes them (`set_property` with a property id, or
 * `run_action` with an action key), plus where each is read back from
 * `get_device_Info`'s `property_list`. Commands never see a raw id.
 *
 * Nothing is guessed: a model gets a capability only from an entry here,
 * and every entry names its source. The sources are public clients (read
 * for facts only, no code taken) and the read-only capture of 2026-12-05
 * (`test/fixtures/wyze/`, `HL_CAM4` and `WYZE_CAKP2JFUS`):
 *
 * - wyze-sdk (Unlicense): `run_action` `power_on`, `power_off`, `restart`
 *   for its camera models (`WYZEC1-JZ`, `WYZE_CAKP2JFUS`, `WYZECP1_JEF`,
 *   `WYZEDB3`, `HL_CAM4` among those Cam UI plays); `P3` power, `P1047`
 *   motion recording.
 * - wyzeapy: `P1` notifications, `P3` power, `P1047` and `P1001` motion
 *   detection (set together), `P1049` siren, `P1056` floodlight (`1` on,
 *   `2` off); `run_action` `power_on`/`power_off`, `siren_on`/`siren_off`.
 *   Its "legacy" path (every model Cam UI plays) uses these for all models
 *   except the outdoor cam's motion (`P1029`, not mapped).
 * - the settings capture of 2026-12-06 (#138): on `HL_CAM4` the maintainer
 *   toggled spotlight only, and only `P1063` moved (1 off, 2 on).
 *
 * Power, notifications and motion detection go to every played model:
 * wyzeapy sends them for any camera on its legacy path. Restart goes only
 * to wyze-sdk's camera models. Hardware controls (siren, floodlight,
 * spotlight) go only to models the capture or a client names. Night
 * vision, status light, flip and the logo are not in `property_list` on
 * `HL_CAM4` (the same capture changed them and nothing moved), and no
 * client names a cloud route for them: they need the camera session
 * (`via: "session"`, sent by streamd as a K-command). An entry joins only
 * where a public, non-AGPL source shows the K-command and its payload; the
 * M6.8 search found none, so no model gets them. See
 * docs/wyze-api/endpoints.md#camera-session-settings.
 */

import type * as M from "../../model";

/** Where a control's state is read back from `property_list`. */
export type ReadBack = { pid: string; on: string; off: string };

export type ControlSpec =
  /** `set_property` each id in `pids` (in order) to `on` or `off`. */
  | { via: "property"; pids: readonly string[]; on: string; off: string; read: ReadBack; source: string }
  /** `run_action` with `on` (or `off`); a one-off action has no `off`. */
  | { via: "action"; on: string; off?: string; read?: ReadBack; source: string }
  /**
   * Over the camera session: streamd sends the setting's K-command
   * (`settings=` in the source, sources.ts). Never read back from
   * `property_list`, so the setting reads `null`.
   */
  | { via: "session"; read?: never; source: string };

export type ModelControls = Partial<Record<M.Capability, ControlSpec>>;

const POWER: ControlSpec = {
  via: "action",
  on: "power_on",
  off: "power_off",
  read: { pid: "P3", on: "1", off: "0" },
  source: "wyze-sdk, wyzeapy; P3 captured on HL_CAM4 and WYZE_CAKP2JFUS",
};
const RESTART: ControlSpec = { via: "action", on: "restart", source: "wyze-sdk (its camera models)" };
const NOTIFICATIONS: ControlSpec = {
  via: "property",
  pids: ["P1"],
  on: "1",
  off: "0",
  read: { pid: "P1", on: "1", off: "0" },
  source: "wyzeapy; P1 captured on HL_CAM4 and WYZE_CAKP2JFUS",
};
const MOTION: ControlSpec = {
  via: "property",
  pids: ["P1047", "P1001"],
  on: "1",
  off: "0",
  read: { pid: "P1047", on: "1", off: "0" },
  source: "wyzeapy, wyze-sdk (P1047); P1047 and P1001 captured on HL_CAM4 and WYZE_CAKP2JFUS",
};
const SIREN: ControlSpec = {
  via: "action",
  on: "siren_on",
  off: "siren_off",
  read: { pid: "P1049", on: "1", off: "2" },
  source: "wyzeapy; P1049 captured on HL_CAM4 and WYZE_CAKP2JFUS",
};
const FLOODLIGHT: ControlSpec = {
  via: "property",
  pids: ["P1056"],
  on: "1",
  off: "2",
  read: { pid: "P1056", on: "1", off: "2" },
  source: "wyzeapy (floodlight cameras on its legacy path)",
};

/** P1063 captured 2026-12-06 on HL_CAM4, maintainer toggled spotlight only (#138): 1 off, 2 on. */
const SPOTLIGHT: ControlSpec = {
  via: "property",
  pids: ["P1063"],
  on: "2",
  off: "1",
  read: { pid: "P1063", on: "2", off: "1" },
  source: "P1063 captured 2026-12-06 on HL_CAM4, maintainer toggled spotlight only (#138)",
};

const CAMERA: ModelControls = { power: POWER, notifications: NOTIFICATIONS, motion_detection: MOTION };
/** wyze-sdk's camera models also restart. */
const SDK_CAMERA: ModelControls = { ...CAMERA, restart: RESTART };
/** Doorbells: no power control until a doorbell capture shows `P3` (turning off a doorbell stops it ringing). */
const DOORBELL: ModelControls = { notifications: NOTIFICATIONS, motion_detection: MOTION };

/** By `product_model`; only models Cam UI plays (models.ts `path` set). A model missing here gets no controls. */
export const WYZE_PROPERTY_MAP: Readonly<Record<string, ModelControls>> = {
  "WYZEC1-JZ": SDK_CAMERA,
  WYZE_CAKP2JFUS: { ...SDK_CAMERA, siren: SIREN },
  HL_CAM3P: CAMERA,
  HL_CAM4: { ...SDK_CAMERA, siren: SIREN, spotlight: SPOTLIGHT },
  WYZECP1_JEF: SDK_CAMERA,
  HL_PAN2: CAMERA,
  HL_PAN3: CAMERA,
  HL_PANP: CAMERA,
  // Its motion detection is P1029 through set_property_list (wyzeapy): not mapped.
  HL_WCO2: { power: POWER, notifications: NOTIFICATIONS },
  HL_CFL2: { ...CAMERA, floodlight: FLOODLIGHT },
  WYZEDB3: { ...DOORBELL, restart: RESTART },
  HL_DB2: DOORBELL,
};

/** The model's controls; none for a model not in the map. */
export function modelControls(model: string): ModelControls {
  return WYZE_PROPERTY_MAP[model] ?? {};
}

/** One control of a model, or null. */
export function controlFor(model: string, capability: M.Capability): ControlSpec | null {
  return modelControls(model)[capability] ?? null;
}

/** A property value as read back: true, false, or null when missing or not a known value. */
export function readBool(props: Readonly<Record<string, string>>, read: ReadBack | undefined): boolean | null {
  if (!read) return null;
  const v = props[read.pid];
  if (v === read.on) return true;
  if (v === read.off) return false;
  return null;
}

/** `property_list` (`[{ pid, value }]`) as a map; values kept as strings, as Wyze sends them. */
export function propertyMap(list: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(list)) return out;
  for (const p of list as { pid?: unknown; value?: unknown }[]) {
    if (typeof p?.pid !== "string") continue;
    if (typeof p.value === "string") out[p.pid] = p.value;
    else if (typeof p.value === "number") out[p.pid] = String(p.value);
  }
  return out;
}
