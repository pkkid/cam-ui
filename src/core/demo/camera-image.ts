import { onSession, type Backend } from "../backend";
import { BackendError } from "../errors";
import type { CameraId, Capability } from "../model";
import { checkImageEdit, type ImageFields, type ImageUpdate, infraredModes, nightModes, switchModes } from "../settings-groups/camera-image";
import type { DemoWorld } from "./backend";
import { DEMO_IDS, type DemoFixtures } from "./fixtures";

type Extras = { nightSwitch: "dusk" | "dark"; infrared: "far" | "near" | "off"; timestamp: boolean; recordSound: boolean };

/** Invented device profiles. Keep extra fields off camera.list and reset them with the fixtures. */
export function createDemoImage(readOnly?: CameraId) {
  const extras = new Map<CameraId, Extras>();
  function reset(fixtures: DemoFixtures) {
    extras.clear();
    for (const { camera } of fixtures.cameras) {
      if (![DEMO_IDS.driveway, DEMO_IDS.nursery, DEMO_IDS.backyard, DEMO_IDS.livingRoom, DEMO_IDS.garage].some(id => camera.id === id)) continue;
      camera.capabilities.push("night_switch", "infrared", "timestamp", "record_sound");
      extras.set(camera.id, { nightSwitch: "dark", infrared: "far", timestamp: true, recordSound: true });
    }
  }

  function fields(world: DemoWorld, backend: Backend, id: CameraId): ImageFields {
    const { camera, stream } = world.camera(id);
    const extra = extras.get(id);
    const field = <T extends boolean | string>(cap: Capability, value: T | null | undefined) => {
      if (!camera.capabilities.includes(cap) && (id !== readOnly || value == null)) return { availability: "unsupported" } as const;
      if (!camera.online || !camera.on) return { availability: "unavailable", reason: "offline" } as const;
      if (value == null) return { availability: "unavailable", reason: "read_failed" } as const;
      if (id === readOnly) return { availability: "read_only", reason: "permission", value } as const;
      if (onSession(backend, cap) && (stream.state !== "live" || world.restartingUntil(id))) {
        return { availability: "unavailable", reason: "session_required" } as const;
      }
      return { availability: "supported", value } as const;
    };
    const choice = <T extends string>(cap: Capability, value: T | null | undefined, choices: readonly T[]) => {
      const current = field(cap, value);
      return current.availability === "supported" ? { ...current, choices: [...choices] } : current;
    };
    return {
      nightVision: choice("night_vision", camera.settings.nightVision, nightModes),
      nightSwitch: choice("night_switch", extra?.nightSwitch, switchModes),
      infrared: choice("infrared", extra?.infrared, id === DEMO_IDS.nursery ? ["far", "off"] : infraredModes),
      statusLight: field("status_light", camera.settings.statusLight),
      flipped: field("flip", camera.settings.flipped),
      timestamp: field("timestamp", extra?.timestamp),
      logo: field("logo", camera.settings.logo),
      recordSound: field("record_sound", extra?.recordSound),
    };
  }

  function write(world: DemoWorld, backend: Backend, id: CameraId, update: ImageUpdate) {
    const { camera } = world.camera(id);
    const extra = extras.get(id);
    if (!extra) throw new BackendError("not_supported", "These settings are not available.");
    if (!camera.online || !camera.on) throw new BackendError("camera_offline", "This camera is offline or off.");
    checkImageEdit(camera.capabilities, fields(world, backend, id), update.key, update.value);
    Object.assign(extra, { [update.key]: update.value });
  }
  return { reset, fields, write };
}
