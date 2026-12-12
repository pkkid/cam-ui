/** One device read supplies the wall summary and all applicable settings groups. */
import { unknownDetection } from "./camera-detection";
import type { Backend } from "../../backend";
import { BackendError } from "../../errors";
import type { CameraId } from "../../model";
import { SETTINGS_FRESH_SEC } from "../../poll";
import type { WyzeContext } from "./backend";
import { DEVICE_INFO_PATH, storedConnections, type WyzeConnection } from "./cameras";
import { brandError, MESSAGES } from "./errors";
import { type ControlSpec, modelControls, propertyMap, readBool } from "./properties";

export const SETTINGS_TTL_MS = 10 * 60 * 1000;

type Reading = {
  at: number;
  notifications: boolean | null;
  motionDetection: boolean | null;
  splitMotion: boolean;
  floodlight: boolean | null;
  spotlight: boolean | null;
};
type Slot = {
  mac: string;
  model: string;
  cached?: Reading;
  pending?: Promise<Reading>;
  refreshing?: boolean;
};

/** All properties changed by one toggle must be present, known and in agreement. */
function readSwitch(props: Record<string, string>, spec?: ControlSpec): boolean | null {
  const value = readBool(props, spec?.read);
  if (spec?.via === "property" && spec.pids.some((pid) => readBool(props, { ...spec.read, pid }) !== value)) return null;
  return value;
}

const field = (value: boolean | null) => value === null
  ? { availability: "unavailable", reason: "read_failed" } as const
  : { availability: "supported", value } as const;

export function createWyzeSettings(ctx: WyzeContext) {
  const slots = new Map<CameraId, Slot>();

  // A removed device loses its slot even if it later returns with the same id.
  // Sign-out and a new account drop all slots. Old requests retain only their
  // detached slot, never a reference to its replacement.
  function reconcile(connections?: Record<CameraId, WyzeConnection>) {
    for (const [id, slot] of slots) {
      const current = connections?.[id];
      if (current?.mac !== slot.mac || current.model !== slot.model) slots.delete(id);
    }
  }

  async function ask(c: WyzeConnection): Promise<Reading> {
    const client = await ctx.client();
    const at = ctx.clock();
    const data = await client.app<{ mac?: unknown; product_model?: unknown; property_list?: unknown }>({
      path: DEVICE_INFO_PATH, effect: "query", body: { device_mac: c.mac, device_model: c.model },
    });
    if (data?.mac !== c.mac || data.product_model !== c.model || !Array.isArray(data.property_list)) {
      throw brandError(MESSAGES.unreadable);
    }
    const props = propertyMap(data.property_list);
    const controls = modelControls(c.model);
    const motion = controls.motion_detection;
    const motionDetection = readSwitch(props, motion);
    return {
      at,
      notifications: readSwitch(props, controls.notifications),
      motionDetection,
      splitMotion: motionDetection === null && motion?.via === "property" &&
        motion.pids.every((pid) => readBool(props, { ...motion.read, pid }) !== null),
      floodlight: readSwitch(props, controls.floodlight),
      spotlight: readSwitch(props, controls.spotlight),
    };
  }

  async function read(id: CameraId, c: WyzeConnection, maxAge: number): Promise<Reading> {
    let slot = slots.get(id);
    if (!slot || (maxAge === 0 && slot.pending && !slot.refreshing) || slot.mac !== c.mac || slot.model !== c.model) {
      slot = { mac: c.mac, model: c.model };
      slots.set(id, slot);
    }
    if (slot.pending) return slot.pending;
    if (maxAge && slot.cached && ctx.clock() - slot.cached.at < maxAge) return slot.cached;
    const current = slot;
    current.cached = undefined;
    current.refreshing = maxAge === 0;
    current.pending = ask(c).then((answer) => {
      current.cached = answer;
      return answer;
    }).finally(() => { current.pending = undefined; });
    return current.pending;
  }

  async function group(id: CameraId, prop: "notifications" | "motion_detection", { fresh, verify }: { fresh: boolean; verify?: true }) {
    const c = (await storedConnections(ctx))[id];
    if (!c) throw brandError(MESSAGES.device);
    if (!modelControls(c.model)[prop]) throw new BackendError("not_supported", "This camera does not support that setting.");
    if (verify) slots.delete(id);
    const pending = read(id, c, fresh ? 0 : SETTINGS_FRESH_SEC * 1000);
    const slot = slots.get(id);
    let answer: Reading | undefined;
    try {
      answer = await pending;
    } catch (err) {
      // A refused read does not remove the setting. Preserve actionable
      // session and rate-limit errors for every surface.
      if (!(err instanceof BackendError) || err.code !== "brand_error") throw err;
    }
    if (slots.get(id) !== slot) throw brandError("Camera settings changed. Refresh and try again.");
    if (verify && prop === "motion_detection" && answer?.splitMotion) {
      throw new BackendError("brand_error", "The motion settings disagree. Refresh before making a change.", {
        setting: { state: "unverified", reason: "partial" },
      });
    }
    return {
      camera: id, readAt: new Date(answer?.at ?? ctx.clock()).toISOString(), stale: !answer,
      value: field((prop === "notifications" ? answer?.notifications : answer?.motionDetection) ?? null),
    };
  }

  const readers: Backend["settings"] = {
    alerts: async (id, options) => {
      const { value, ...stamp } = await group(id, "notifications", options);
      return { ...stamp, group: "alerts", fields: { notifications: value } };
    },
    detection: async (id, options) => {
      const { value, ...stamp } = await group(id, "motion_detection", options);
      return { ...stamp, group: "detection", fields: { ...unknownDetection, motionDetection: value } };
    },
  };
  return { readers, read, reconcile, invalidate: (id: CameraId) => slots.delete(id) };
}
