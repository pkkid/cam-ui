import { BackendError } from "../errors";
import { SETTING_EVENT_TYPES, type Camera, type SettingEventType, type SettingsSnapshot } from "../model";
import { checkDraft, type RuleValues } from "../settings-groups/camera-rules";
import type { DemoWorld } from "./backend";
import { DEMO_IDS, type DemoFixtures } from "./fixtures";

// Entirely synthetic eligibility. No event history, plan names or face data.
const modelTypes: Record<string, readonly SettingEventType[]> = {
  HL_CAM4: SETTING_EVENT_TYPES,
  WYZE_CAKP2JFUS: SETTING_EVENT_TYPES,
  HL_PAN3: ["person", "pet", "other_motion", "sound"],
  HL_DB2: ["person", "package", "other_motion", "sound"],
  HL_CAM3P: ["person", "other_motion", "sound"],
};
type Stored = Omit<RuleValues, "record" | "notify"> & { record: Set<string>; notify: Set<string> };
const saved = new WeakMap<Camera, Stored>();

export function addDemoRules(fixtures: DemoFixtures) {
  for (const { camera } of fixtures.cameras) {
    const offered = modelTypes[camera.model];
    if (!offered) continue;
    camera.ruleTypes = offered.filter(type => type !== "friendly_face" || camera.id === DEMO_IDS.driveway);
    camera.capabilities.push("event_rules");
    saved.set(camera, {
      motion: true, sound: false, mode: "smart",
      record: new Set(["person", "friendly_face", "pet", "vehicle", "package", "future"]),
      notify: new Set(["person", "package"]),
    });
  }
}

export function demoRules(camera: Camera, shared: boolean): SettingsSnapshot<"rules">["fields"] {
  const prefs = saved.get(camera);
  const types = camera.ruleTypes;
  if (!prefs || !types?.length || (!shared && !camera.capabilities.includes("event_rules"))) {
    throw new BackendError("not_supported", "This camera has no event rules.");
  }
  const field = <T, C extends object>(value: T, options: C) => {
    if (!camera.online || !camera.on) return { availability: "unavailable", reason: "offline" } as const;
    if (shared) return { availability: "read_only", reason: "permission", value } as const;
    return { availability: "supported", value, ...options } as const;
  };
  const motion = types.filter(t => t !== "sound");
  return {
    motion: field(prefs.motion, {}),
    sound: field(prefs.sound, {}),
    mode: field(prefs.mode, { choices: ["all", "smart"] as RuleValues["mode"][] }),
    record: field(motion.filter(t => prefs.record.has(t)), { choices: motion }),
    notify: field(types.filter(t => prefs.notify.has(t)), { choices: [...types] }),
  };
}

export function demoRuleWriter(world: DemoWorld, requireSignedIn: () => void) {
  return async (id: string, expected: RuleValues, value: RuleValues, assertCurrent: () => void) => {
    const { camera } = world.camera(id);
    await world.gate();
    assertCurrent();
    requireSignedIn();
    if (world.camera(id).camera !== camera) throw new BackendError("bad_params", "The camera changed.");
    const fields = demoRules(camera, false);
    checkDraft(fields, expected, value);
    const prefs = saved.get(camera)!;
    prefs.motion = value.motion;
    prefs.sound = value.sound;
    prefs.mode = value.mode;
    for (const key of ["record", "notify"] as const) {
      const field = fields[key];
      if (field.availability !== "supported") continue;
      // Patch only offered bits, leaving unrecognized and unentitled flags intact.
      for (const type of field.choices) {
        if (value[key].includes(type)) prefs[key].add(type);
        else prefs[key].delete(type);
      }
    }
  };
}
