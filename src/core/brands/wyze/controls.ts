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
import { DEVICE_INFO_PATH, listCameras, storedConnections, type WyzeConnection } from "./cameras";
import { brandError, MESSAGES } from "./errors";
import { type ControlSpec, controlFor, modelControls, propertyMap, readBool } from "./properties";

export const SET_PROPERTY_PATH = "/app/v2/device/set_property";
export const RUN_ACTION_PATH = "/app/v2/auto/run_action";
/** How long a camera's `property_list` is trusted before `cameras()` asks again. */
export const SETTINGS_TTL_MS = 10 * 60 * 1000;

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
  setProperty(id: M.CameraId, prop: M.CameraProperty, value: unknown): Promise<void>;
  runAction(id: M.CameraId, action: M.CameraAction): Promise<void>;
  /** Fills `settings` of the listed cameras from their properties. */
  withSettings(cameras: M.Camera[]): Promise<M.Camera[]>;
};

function notSupported(capability: M.Capability | null): BackendError {
  return new BackendError("not_supported", "This camera does not support that.", capability ? { capability } : {});
}

export function createWyzeControls(ctx: WyzeContext): WyzeControls {
  const cache = new Map<M.CameraId, { at: number; props: Record<string, string> }>();
  /** Writes per camera so far: a read that started before a write never fills the cache after it. */
  const written = new Map<M.CameraId, number>();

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
    try {
      if (s.via === "property") {
        for (const pid of s.pids) {
          await client.app({ path: SET_PROPERTY_PATH, effect: "write", body: { device_mac: c.mac, device_model: c.model, pid, pvalue: on ? s.on : s.off } });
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
      written.set(id, (written.get(id) ?? 0) + 1);
      cache.delete(id);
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

  /** Reads in flight per camera, with the write count they started at. */
  const asking = new Map<M.CameraId, { generation: number; read: Promise<Record<string, string> | null> }>();

  /**
   * One camera's properties: cached, or asked. Null when Wyze refused this camera.
   * Lists that run together (sign-in starts several) share one read per camera, so
   * they spend the request budget once.
   */
  const propsOf = (camera: M.Camera, c: WyzeConnection): Promise<Record<string, string> | null> => {
    const cached = cache.get(camera.id);
    if (cached && ctx.clock() - cached.at < SETTINGS_TTL_MS) return Promise.resolve(cached.props);
    const generation = written.get(camera.id) ?? 0;
    const inFlight = asking.get(camera.id);
    // A read that started before a write is not shared after it.
    if (inFlight && inFlight.generation === generation) return inFlight.read;
    const read = askProps(camera, c, generation).finally(() => {
      if (asking.get(camera.id)?.read === read) asking.delete(camera.id);
    });
    asking.set(camera.id, { generation, read });
    return read;
  };

  const askProps = async (camera: M.Camera, c: WyzeConnection, generation: number): Promise<Record<string, string> | null> => {
    const now = ctx.clock();
    const client = await ctx.client();
    try {
      const data = await client.app<{ property_list?: unknown } | null>({
        path: DEVICE_INFO_PATH,
        effect: "query",
        body: { device_mac: c.mac, device_model: c.model },
      });
      const props = propertyMap(data?.property_list);
      if ((written.get(camera.id) ?? 0) === generation) cache.set(camera.id, { at: now, props });
      return props;
    } catch (err) {
      if (err instanceof BackendError && err.code === "brand_error") return null;
      throw err;
    }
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
      let props: Record<string, string> | null;
      try {
        props = await propsOf(camera, c);
      } catch {
        // A rate limit or network failure: the list still answers, settings stay unknown.
        stopped = true;
        props = null;
      }
      if (!props) {
        out.push(camera);
        continue;
      }
      out.push({
        ...camera,
        settings: {
          ...camera.settings,
          motionDetection: readBool(props, controls.motion_detection?.read),
          notifications: readBool(props, controls.notifications?.read),
          ...(controls.floodlight ? { floodlight: readBool(props, controls.floodlight.read) } : {}),
          ...(controls.spotlight ? { spotlight: readBool(props, controls.spotlight.read) } : {}),
        },
      });
    }
    return out;
  };

  return { setProperty, runAction, withSettings };
}
