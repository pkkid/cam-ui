import type { Backend } from "../backend";
import { BackendError } from "../errors";
import { detectionNeeds, validateDetection, type DetectionFields, type DetectionKey } from "../settings-groups/camera-detection";
import type { DemoWorld } from "./backend";
import type { DemoCamera } from "./fixtures";

const keys = Object.keys(detectionNeeds) as DetectionKey[];

/** Invented profiles. These limits and sound choices imply no device support. */
export function addDetection(dc: DemoCamera) {
  if (!dc.camera.capabilities.includes("motion_detection")) return;
  const pan = dc.camera.capabilities.includes("ptz");
  const door = dc.scene === "porch";
  const warning = door || dc.scene === "driveway" || dc.camera.capabilities.includes("floodlight");
  const fields: DetectionFields = {
    motionSensitivity: pan
      ? { availability: "supported", value: 5, min: 1, max: 9, step: 2 }
      : { availability: "supported", value: 64, min: 1, max: 100, step: 1 },
    soundSensitivity: { availability: "supported", value: 35, min: 5, max: 95, step: 5 },
    motionTagging: { availability: "supported", value: true },
    motionWarning: warning ? { availability: "supported", value: false } : { availability: "unsupported" },
    warningSound: warning
      ? { availability: "supported", value: "voice", choices: door ? ["voice"] : ["voice", "tone"] }
      : { availability: "unsupported" },
  };
  dc.detection = fields;
  for (const key of keys) {
    if (fields[key].availability === "supported") dc.camera.capabilities.push(detectionNeeds[key]);
  }
}

export function detectionFields({ camera, detection }: DemoCamera, shared: boolean): DetectionFields {
  const result = structuredClone(detection);
  if (!result) throw new BackendError("not_supported", "Detection settings are not available.");
  for (const key of keys) {
    const field = result[key];
    if (field.availability !== "supported") continue;
    if (!shared && !camera.capabilities.includes(detectionNeeds[key])) result[key] = { availability: "unsupported" };
    else if (!camera.online || !camera.on) result[key] = { availability: "unavailable", reason: "offline" };
    else if (shared) Object.assign(result, { [key]: { availability: "read_only", reason: "permission", value: field.value } });
  }
  return result;
}

export function detectionWriter(world: DemoWorld, signedIn: () => void): NonNullable<Backend["setDetection"]> {
  return async (id, key, value, expected) => {
    await world.gate();
    signedIn();
    const dc = world.camera(id);
    validateDetection(dc.camera.capabilities, detectionFields(dc, false), key, value);
    const field = dc.detection?.[key];
    if (field?.availability !== "supported") throw new BackendError("not_supported", "This setting cannot be changed.");
    if (field.value !== expected) {
      throw new BackendError("brand_error", `This setting changed to ${field.value}. Refresh before saving.`);
    }
    field.value = value;
  };
}
