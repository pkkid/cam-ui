/**
 * Wyze camera controls: the backend's `setProperty` and `runAction`, and the
 * settings `cameras()` reads back. Writes go to `set_property` (`pid`,
 * `pvalue`) or `run_action` (`action_key`) as properties.ts maps them, as
 * `write` requests: one at a time and never retried (client.ts). Settings
 * come from `get_device_Info`'s `property_list`, one query per camera inside
 * the client's limiter, cached for `SETTINGS_TTL_MS` and dropped after any
 * write, so the next list reads what Wyze applied. `on` stays the list's
 * `power_switch`, which every list reads fresh. Neither endpoint was captured: writes are
 * never run by agents. See docs/wyze-api/endpoints.md#devices.
 */

import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { listCameras, storedConnections, type WyzeConnection } from "./cameras";
import { brandError, MESSAGES } from "./errors";
import { type ControlSpec, controlFor, modelControls } from "./properties";
import { createWyzeSettings, SETTINGS_TTL_MS } from "./settings";

export { SETTINGS_TTL_MS };

export const SET_PROPERTY_PATH = "/app/v2/device/set_property";
export const RUN_ACTION_PATH = "/app/v2/auto/run_action";

/** The capability behind each property Wyze may take. Others are `not_supported`. */
const PROPERTY_CAPABILITY: Partial<Record<M.CameraProperty, M.Capability>> = {
  power: "power",
  motion_detection: "motion_detection",
  notifications: "notifications",
  floodlight: "floodlight",
  spotlight: "spotlight",
  night_vision: "night_vision",
  status_light: "status_light",
  flip: "flip",
};

export type WyzeControls = {
  settings: ReturnType<typeof createWyzeSettings>;
  setProperty(id: M.CameraId, prop: M.CameraProperty, value: unknown): Promise<void>;
  runAction(id: M.CameraId, action: M.CameraAction): Promise<void>;
  /** Fills `settings` of the listed cameras from their properties. */
  withSettings(cameras: M.Camera[]): Promise<M.Camera[]>;
};

function notSupported(capability: M.Capability | null): BackendError {
  return new BackendError("not_supported", "This camera does not support that.", capability ? { capability } : {});
}

export function createWyzeControls(ctx: WyzeContext): WyzeControls {
  const settings = createWyzeSettings(ctx);

  /** The camera's stored connection (MAC and model), reading the list once if it is not stored yet. */
  const target = async (id: M.CameraId): Promise<WyzeConnection> => {
    let c = (await storedConnections(ctx))[id];
    if (!c) {
      await listCameras(ctx);
      c = (await storedConnections(ctx))[id];
    }
    if (!c) throw brandError(MESSAGES.device);
    return c;
  };

  const spec = (c: WyzeConnection, capability: M.Capability | undefined): ControlSpec => {
    const s = capability ? controlFor(c.model, capability) : null;
    if (!s) throw notSupported(capability ?? null);
    return s;
  };

  /** Runs the write, then drops the cached settings whatever the outcome: the next list asks Wyze. */
  const write = async (id: M.CameraId, c: WyzeConnection, s: ControlSpec, on: boolean): Promise<void> => {
    // Session settings go to streamd (onSession in core/backend.ts), never to the cloud.
    if (s.via === "session") throw notSupported(null);
    const client = await ctx.client();
    settings.invalidate(id);
    try {
      if (s.via === "property") {
        let sent = false;
        for (const pid of s.pids) {
          try {
            await client.app({ path: SET_PROPERTY_PATH, effect: "write", body: { device_mac: c.mac, device_model: c.model, pid, pvalue: on ? s.on : s.off } });
            sent = true;
          } catch (err) {
            if (!sent || !(err instanceof BackendError)) throw err;
            throw new BackendError(err.code, "Could not verify the whole change. Refresh camera settings.", {
              ...err.detail, setting: { state: "unverified", reason: "partial" },
            });
          }
        }
      } else {
        const key = on ? s.on : s.off;
        if (!key) throw new BackendError("bad_params", "This action cannot be turned off.");
        await client.app({
          path: RUN_ACTION_PATH,
          effect: "write",
          body: { provider_key: c.model, instance_id: c.mac, action_key: key, action_params: {}, custom_string: "" },
        });
      }
    } finally {
      settings.invalidate(id);
    }
  };

  const bool = (value: unknown, label: string): boolean => {
    if (typeof value !== "boolean") throw new BackendError("bad_params", `${label} is on or off.`);
    return value;
  };

  const setProperty = async (id: M.CameraId, prop: M.CameraProperty, value: unknown): Promise<void> => {
    const c = await target(id);
    const s = spec(c, PROPERTY_CAPABILITY[prop]);
    await write(id, c, s, bool(value, "That setting"));
  };

  const runAction = async (id: M.CameraId, action: M.CameraAction): Promise<void> => {
    const c = await target(id);
    if (action.kind === "restart") return write(id, c, spec(c, "restart"), true);
    if (action.kind === "siren") return write(id, c, spec(c, "siren"), bool(action.on, "The siren"));
    throw notSupported(null);
  };

  const withSettings = async (cameras: M.Camera[]): Promise<M.Camera[]> => {
    const connections = await storedConnections(ctx);
    const out: M.Camera[] = [];
    let stopped = false;
    for (const camera of cameras) {
      const c = connections[camera.id];
      const controls = c ? modelControls(c.model) : {};
      if (!c || stopped || Object.keys(controls).length === 0) {
        out.push(camera);
        continue;
      }
      try {
        const props = await settings.read(camera.id, c, SETTINGS_TTL_MS);
        out.push({
          ...camera,
          settings: {
            ...camera.settings,
            motionDetection: props.motionDetection,
            notifications: props.notifications,
            ...(controls.floodlight ? { floodlight: props.floodlight } : {}),
            ...(controls.spotlight ? { spotlight: props.spotlight } : {}),
          },
        });
      } catch (err) {
        if (err instanceof BackendError && err.code === "not_signed_in") throw err;
        // A refusal affects one camera. Stop on a network failure or pause.
        stopped = !(err instanceof BackendError && err.code === "brand_error");
        out.push(camera);
      }
    }
    return out;
  };

  return { settings, setProperty, runAction, withSettings };
}
