import { createHash } from "node:crypto";
import { BackendError } from "../errors";
import { checkPan, panCapabilities, type PanChange, type PanSnapshot } from "../settings-groups/camera-pan";
import type { DemoWorld } from "./backend";
import { panZone } from "./camera-zone";
import { DEMO_IDS, type DemoCamera } from "./fixtures";

const saved = new WeakMap<DemoCamera, { speed: number; home: string }>();

export function registerPan(cameras: DemoCamera[], readOnly?: string) {
  for (const dc of cameras) {
    if (dc.camera.id !== DEMO_IDS.nursery) continue;
    dc.camera.capabilities.push("ptz_waypoints");
    if (dc.camera.id !== readOnly) dc.camera.capabilities.push("ptz_speed", "ptz_home_position", "ptz_scan", "ptz_reset");
    saved.set(dc, { speed: 5, home: "Center" });
  }
}

export function panHome(dc: DemoCamera) {
  const point = dc.extras.presets.find(p => p.name === saved.get(dc)?.home);
  return point ? { pan: point.pan, tilt: point.tilt } : { pan: 0, tilt: 0 };
}

export function demoPan(world: DemoWorld, requireSignedIn: () => void, readOnly?: string) {
  function snapshot(dc: DemoCamera): PanSnapshot {
    const prefs = saved.get(dc);
    if (!prefs) throw new BackendError("not_supported", "This camera has no Pan settings.");
    const { camera, extras } = dc;
    const shared = camera.id === readOnly;
    const has = (key: keyof typeof panCapabilities) => camera.capabilities.includes(panCapabilities[key]) &&
      (key !== "scan" || camera.capabilities.includes("detection_zone"));
    const zone = panZone(dc);
    const online = camera.online && camera.on;
    const field = <T, C extends object>(key: keyof PanSnapshot["fields"], value: T, options: C) => {
      if (!shared && !has(key)) return { availability: "unsupported" } as const;
      if (!online) return { availability: "unavailable", reason: "offline" } as const;
      if (shared || key === "waypoints") return { availability: "read_only", reason: shared ? "permission" : "device", value } as const;
      return { availability: "supported", value, ...options } as const;
    };
    const names = extras.presets.map(p => p.name);
    const maskRevision = createHash("sha256").update(zone.bytes).digest("hex");
    const revision = createHash("sha256").update(JSON.stringify([camera.id, prefs, extras.ptz, extras.presets,
      extras.tracking, camera.settings.flipped, zone.enabled, zone.generation, maskRevision])).digest("hex");
    return {
      group: "pan", camera: camera.id, readAt: new Date(world.now()).toISOString(), stale: false, revision,
      reset: online && has("reset"),
      ...(!shared && online && has("scan") && { zoneEnabled: zone.enabled, maskRevision }),
      fields: {
        tracking: field("tracking", extras.tracking!, {}),
        speed: field("speed", prefs.speed, { min: 1, max: 9, step: 1 }),
        home: field("home", prefs.home, { choices: ["Center", ...names] }),
        scan: field("scan", zone.scanning, {}),
        waypoints: field("waypoints", names, {}),
      },
    };
  }

  async function read(id: string) {
    await world.gate();
    requireSignedIn();
    return snapshot(world.camera(id));
  }

  async function write(id: string, expected: string, change: PanChange, assertCurrent: () => void) {
    const dc = world.camera(id);
    await world.gate();
    assertCurrent();
    requireSignedIn();
    if (dc !== world.camera(id)) throw new BackendError("bad_params", "The camera changed.");
    if (!dc.camera.online || !dc.camera.on) throw new BackendError("camera_offline", "This camera is offline or off.");
    checkPan(dc.camera.capabilities, snapshot(dc), expected, change);
    const prefs = saved.get(dc)!;
    const zone = panZone(dc);
    switch (change.key) {
      case "tracking": dc.extras.tracking = change.value; break;
      case "speed": prefs.speed = change.value; break;
      case "home": prefs.home = change.value; break;
      case "reset":
        dc.extras.ptz = { pan: 0, tilt: 0 };
        zone.generation++;
        break;
      case "scan":
        if (change.value) zone.enabled = false;
        zone.scanning = change.value;
        zone.generation++;
        break;
    }
  }
  return { read, write };
}
