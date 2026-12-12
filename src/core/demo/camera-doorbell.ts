import { BackendError } from "../errors";
import { checkDoorbellEdit, type Doorbell, type DoorbellEdit } from "../settings-groups/camera-doorbell";
import type { DemoWorld } from "./backend";

export function demoDoorbell(world: DemoWorld, requireSignedIn: () => void) {
  function current(id: string) {
    requireSignedIn();
    const { camera, extras: { doorbell } } = world.camera(id);
    if (!doorbell) throw new BackendError("not_supported", "Doorbell settings are unavailable.");
    const offline = !camera.online || !camera.on;
    const unavailable = { availability: "unavailable", reason: "offline" } as const;
    const hidden = { availability: "unsupported" } as const;
    const fields: Doorbell["fields"] = {
      chime: !camera.capabilities.includes("chime") ? hidden : offline ? unavailable : {
        availability: "supported", value: doorbell.chimeOn ? doorbell.installed : "off", choices: [doorbell.installed, "off"],
      },
      ringNotifications: !camera.capabilities.includes("ring_notifications") ? hidden : offline ? unavailable : {
        availability: "supported", value: doorbell.ringNotifications,
      },
    };
    return { camera, doorbell, fields };
  }

  return {
    async read(id: string): Promise<Doorbell> {
      await world.gate();
      const { fields } = current(id);
      return { camera: id, group: "doorbell", readAt: new Date(world.now()).toISOString(), stale: false, fields };
    },
    async write(id: string, edit: DoorbellEdit, assertCurrent: () => void) {
      const target = world.camera(id);
      await world.gate();
      assertCurrent();
      const { camera, doorbell, fields } = current(id);
      if (target !== world.camera(id)) throw new BackendError("bad_params", "The camera changed.");
      if (!camera.online || !camera.on) throw new BackendError("camera_offline", "This camera is offline or off.");
      checkDoorbellEdit(camera.capabilities, fields, edit);
      if (edit.key === "chime") doorbell.chimeOn = edit.value !== "off";
      else doorbell.ringNotifications = edit.value;
    },
  };
}
