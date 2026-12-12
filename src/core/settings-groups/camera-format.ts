import { BackendError } from "../errors";
import type { Camera } from "../model";
import type { Storage } from "./camera-storage";

/** Only a ready, identified card with a dedicated erase grant is eligible. */
export function checkFormat(camera: Camera, snapshot: Storage, revision: number) {
  if (!camera.capabilities.includes("sd_format") || !camera.capabilities.includes("sd_card")) {
    throw new BackendError("not_supported", "This camera cannot format a microSD card.");
  }
  if (!camera.online || !camera.on) throw new BackendError("camera_offline", "This camera is offline or off.");
  const { status, cardRevision, freeMb, totalMb } = snapshot.fields;
  if (snapshot.camera !== camera.id || snapshot.stale || !("value" in status) || status.value !== "ready" ||
      !("value" in cardRevision) || cardRevision.value !== revision || !("value" in totalMb) || !("value" in freeMb)) {
    throw new BackendError("brand_error", "The card changed or is unavailable. Refresh card status.");
  }
  return { total: totalMb.value, free: freeMb.value };
}
