import { createHash } from "node:crypto";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { sameZone, zoneChange, zoneValue, type ZoneChange } from "../settings-groups/camera-zone";
import type { DemoWorld } from "./backend";
import { DEMO_IDS, type DemoCamera } from "./fixtures";

// Invented profiles. Sensor rows start at top left, active high, continuous
// across byte boundaries with zero padding only at the end.
type Profile = { columns: number; rows: number; order: "msb" | "lsb" };
const profiles: Record<string, Profile> = {
  [DEMO_IDS.driveway]: { columns: 16, rows: 9, order: "msb" },
  [DEMO_IDS.nursery]: { columns: 13, rows: 7, order: "lsb" },
  [DEMO_IDS.frontDoor]: { columns: 9, rows: 13, order: "msb" },
  [DEMO_IDS.garage]: { columns: 16, rows: 9, order: "msb" },
};

function bit(profile: Profile, index: number) {
  return 1 << (profile.order === "msb" ? 7 - index % 8 : index % 8);
}

export function pack(profile: Profile, mask: string, rotated: boolean) {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) {
    if (mask[rotated ? mask.length - 1 - i : i] === "1") bytes[i >> 3]! |= bit(profile, i);
  }
  return bytes;
}

export function unpack(profile: Profile, bytes: Uint8Array, rotated: boolean) {
  const length = profile.columns * profile.rows;
  return Array.from({ length }, (_, cell) => {
    const i = rotated ? length - 1 - cell : cell;
    return bytes[i >> 3]! & bit(profile, i) ? "1" : "0";
  }).join("");
}

const saved = new WeakMap<DemoCamera, { enabled: boolean; bytes: Uint8Array; scanning: boolean; generation: number }>();

export function panZone(dc: DemoCamera) {
  const zone = saved.get(dc);
  if (!zone) throw new BackendError("not_supported", "No zone profile for this camera.");
  return zone;
}

export function registerZones(cameras: DemoCamera[]) {
  for (const dc of cameras) {
    const profile = profiles[dc.camera.id];
    if (!profile) continue;
    dc.camera.capabilities.push("detection_zone");
    const { columns, rows } = profile;
    const mask = Array.from({ length: rows * columns }, (_, i) => {
      const x = i % columns, y = Math.floor(i / columns);
      return y >= rows * 0.4 && x >= columns * 0.2 && x <= columns * 0.8 + y / 4 ? "1" : "0";
    }).join("");
    saved.set(dc, { enabled: true, scanning: false, generation: 0, bytes: pack(profile, mask, false) });
  }
}

export function demoZones(world: DemoWorld, requireSignedIn: () => void) {
  async function read(id: string): Promise<SettingsSnapshot<"zone">> {
    await world.gate();
    requireSignedIn();
    const dc = world.camera(id);
    const { camera, extras } = dc;
    const profile = profiles[id], value = saved.get(dc);
    if (!profile || !value || !camera.capabilities.includes("detection_zone")) {
      throw new BackendError("not_supported", "This camera has no detection zone.");
    }
    const rotated = camera.settings.flipped === true;
    const view = createHash("sha256").update(JSON.stringify([id, profile, rotated, extras.ptz, value.generation])).digest("hex");
    const offline = { availability: "unavailable", reason: "offline" } as const;
    const access = value.scanning ? { availability: "read_only", reason: "device" } as const : { availability: "supported" } as const;
    return {
      group: "zone", camera: id, readAt: new Date(world.now()).toISOString(), stale: false,
      ...(value.scanning && { scanning: true }),
      columns: profile.columns, rows: profile.rows, rotation: rotated ? 180 : 0, view,
      fields: camera.online && camera.on ? {
        enabled: { ...access, value: value.enabled },
        mask: { ...access, value: unpack(profile, value.bytes, rotated) },
      } : { enabled: offline, mask: offline },
    };
  }

  async function write(id: string, change: ZoneChange) {
    const snapshot = await read(id);
    if (snapshot.scanning) throw new BackendError("not_supported", "Stop Pan Scan before editing the zone.");
    const current = zoneValue(snapshot);
    if (!current) throw new BackendError("camera_offline", "This camera is offline or off.");
    if (!zoneChange.safeParse(change).success || change.mask.length !== current.mask.length) {
      throw new BackendError("bad_params", "Invalid detection zone.");
    }
    if (!sameZone(current, change.expected)) throw new BackendError("brand_error", "The zone changed. Reload before saving.");
    const zone = panZone(world.camera(id));
    if (zone.scanning) throw new BackendError("not_supported", "Stop Pan Scan before editing the zone.");
    zone.enabled = change.enabled;
    zone.bytes = pack(profiles[id]!, change.mask, snapshot.rotation === 180);
  }
  return { read, write };
}
