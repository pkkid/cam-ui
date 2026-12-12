import type { Backend } from "../backend";
import { BackendError } from "../errors";
import type { CameraId, Capability, SettingsSnapshot } from "../model";
import { settingsSnapshot } from "../settings-groups";
import { isVisible } from "../settings-groups/field";
import { detectionFields } from "./camera-detection";
import { lightFields } from "./camera-lights";
import { demoRules } from "./camera-rules";
import type { DemoWorld } from "./backend";

/** No second settings store. Read the same camera that demo writes and stream controls update. */
export function demoSettings(world: DemoWorld, requireSignedIn: () => void, readOnly: CameraId | undefined, image: (id: CameraId) => SettingsSnapshot<"image">["fields"]) {
  const read = async (id: CameraId) => {
    await world.gate();
    requireSignedIn();
    const { camera } = world.camera(id);
    const field = <T extends boolean | string>(cap: Capability, value: T | null | undefined) => {
      if (!camera.capabilities.includes(cap) && (id !== readOnly || value == null)) return { availability: "unsupported" } as const;
      if (!camera.online || !camera.on) return { availability: "unavailable", reason: "offline" } as const;
      if (value == null) return { availability: "unavailable", reason: "read_failed" } as const;
      if (id === readOnly) return { availability: "read_only", reason: "permission", value } as const;
      return { availability: "supported", value } as const;
    };
    const snapshot = <G extends SettingsSnapshot["group"]>(group: G, fields: SettingsSnapshot<G>["fields"]) => {
      const result = { camera: id, group, readAt: new Date(world.now()).toISOString(), stale: false, fields };
      if (!settingsSnapshot.safeParse(result).success) throw new BackendError("brand_error", "Invalid demo settings.");
      if (!Object.values(fields).some(isVisible)) throw new BackendError("not_supported", "This camera has no settings in this group.");
      return result;
    };
    return { settings: camera.settings, field, snapshot };
  };

  return {
    rules: async (id) => {
      const { snapshot } = await read(id);
      return snapshot("rules", demoRules(world.camera(id).camera, id === readOnly));
    },
    alerts: async (id) => {
      const { settings, field, snapshot } = await read(id);
      return snapshot("alerts", {
        notifications: field("notifications", settings.notifications),
        ...(settings.smokeAlarm != null && { smokeAlarm: field("smoke_alarm", settings.smokeAlarm) }),
        ...(settings.coAlarm != null && { coAlarm: field("co_alarm", settings.coAlarm) }),
      });
    },
    detection: async (id) => {
      const { settings, field, snapshot } = await read(id);
      return snapshot("detection", { ...detectionFields(world.camera(id), id === readOnly), motionDetection: field("motion_detection", settings.motionDetection) });
    },
    image: async (id) => {
      const { snapshot } = await read(id);
      return snapshot("image", image(id));
    },
    lights: async (id) => {
      const { settings, field, snapshot } = await read(id);
      return snapshot("lights", {
        ...lightFields(world.camera(id).camera),
        spotlight: field("spotlight", settings.spotlight),
        floodlight: field("floodlight", settings.floodlight),
      });
    },
  } satisfies Backend["settings"];
}
