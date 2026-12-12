import { BackendError } from "../errors";
import { checkRecording, type Baseline, type Recording, type Storage } from "../settings-groups/camera-storage";
import type { DemoWorld } from "./backend";
import type { DemoExtras } from "./fixtures";

const unknown = { availability: "unknown" } as const;
const info = <T>(value: T) => ({ availability: "read_only", reason: "device", value }) as const;

export function demoStorage(world: DemoWorld, requireSignedIn: () => void, shared?: string) {
  // Each inserted fixture object gets a new revision, even for identical capacities.
  const slots = new Map<string, Baseline & { card: DemoExtras["sd"] }>();
  let revision = 0;
  function insert(id: string, card: DemoExtras["sd"]) {
    const slot: Baseline & { card: DemoExtras["sd"] } = { card, cardRevision: ++revision, enabled: true, mode: "continuous" };
    slots.set(id, slot);
    return slot;
  }
  // Stable initial revisions across fresh CLI runs, unique across cameras and resets.
  let fixtures: ReturnType<DemoWorld["fixtures"]> | undefined;
  function read(id: string): Storage {
    requireSignedIn();
    const { camera, extras: { sd } } = world.camera(id);
    if (!camera.capabilities.includes("sd_card") && !(id === shared && sd)) {
      throw new BackendError("not_supported", "This camera has no microSD slot.");
    }
    const snapshot = (fields: Storage["fields"]): Storage => ({
      camera: id, group: "storage", readAt: new Date(world.now()).toISOString(), stale: false, fields,
    });
    const hidden = { cardRevision: unknown, totalMb: unknown, freeMb: unknown, enabled: unknown, mode: unknown };
    if (!camera.online || !camera.on) return snapshot({ ...hidden, status: { availability: "unavailable", reason: "offline" } });
    if (world.fixtures() !== fixtures) {
      fixtures = world.fixtures();
      slots.clear();
      for (const dc of fixtures.cameras) if (dc.extras.sd) insert(dc.camera.id, dc.extras.sd);
    }
    const prior = slots.get(id);
    const slot = prior?.card === sd ? prior : insert(id, sd);
    if (!sd) return snapshot({ ...hidden, status: info("absent") });
    if (!Number.isSafeInteger(sd.totalMb) || !Number.isSafeInteger(sd.freeMb) || sd.totalMb <= 0 || sd.freeMb < 0 || sd.freeMb > sd.totalMb) {
      return snapshot({ ...hidden, status: info("unreadable") });
    }
    const full = sd.freeMb === 0;
    const writable = !full && camera.capabilities.includes("sd_recording");
    const reason = full ? "device" : "permission";
    return snapshot({
      status: info(full ? "full" : "ready"), totalMb: info(sd.totalMb), freeMb: info(sd.freeMb), cardRevision: info(slot.cardRevision),
      enabled: writable ? { availability: "supported", value: slot.enabled } : { availability: "read_only", reason, value: slot.enabled },
      mode: writable ? { availability: "supported", value: slot.mode, choices: ["continuous", "events_only"] }
        : { availability: "read_only", reason, value: slot.mode },
    });
  }
  return {
    storage: async (id: string) => {
      await world.gate();
      return read(id);
    },
    setSdRecording: async (id: string, expected: Baseline, next: Recording) => {
      await world.gate();
      const snapshot = read(id);
      checkRecording(id, world.camera(id).camera.capabilities, snapshot, expected, next);
      const slot = slots.get(id)!;
      slot.enabled = next.enabled;
      slot.mode = next.mode;
    },
  };
}
