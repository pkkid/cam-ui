import { BackendError } from "../errors";
import type { Camera } from "../model";
import { checkPolicy, lightEvents, lightPolicy, type LightPolicy, type PolicyFields } from "../settings-groups/camera-lights";
import { DEMO_IDS, type DemoFixtures } from "./fixtures";

// Reset replaces each camera object. No policies are shared across scenarios or accounts.
const policies = new WeakMap<Camera, LightPolicy>();

export function addDemoLights(fixtures: DemoFixtures) {
  for (const { camera } of fixtures.cameras) {
    if (!camera.capabilities.some(c => c === "spotlight" || c === "floodlight")) continue;
    camera.capabilities.push("light_policy");
    const smart = camera.id === DEMO_IDS.driveway || camera.id === DEMO_IDS.backyard;
    if (smart) camera.capabilities.push("light_smart");
    const ambient = camera.id === DEMO_IDS.backyard;
    if (ambient) camera.capabilities.push("ambient_light");
    policies.set(camera, {
      mode: "auto", brightness: "high", trigger: smart ? "custom" : "all_motion",
      custom: smart ? ["person", "vehicle"] : [], ...(ambient && { ambient: true }),
    });
  }
}

export function lightFields(camera: Camera): PolicyFields {
  const p = policies.get(camera);
  const hidden = { availability: "unsupported" } as const;
  const offline = { availability: "unavailable", reason: "offline" } as const;
  const available = p && camera.capabilities.includes("light_policy");
  if (!available || !camera.on || !camera.online) {
    const missing = available ? offline : hidden;
    return { brightness: missing, mode: missing, trigger: missing, custom: hidden, ambient: hidden };
  }
  const smart = camera.capabilities.includes("light_smart");
  if (!smart && p.trigger !== "all_motion") {
    // Losing the grant cannot silently broaden a saved rule to all motion.
    return { brightness: hidden, mode: hidden, trigger: hidden, custom: { availability: "unentitled" }, ambient: hidden };
  }
  return {
    brightness: { availability: "supported", choices: ["low", "high"], value: p.brightness },
    mode: { availability: "supported", choices: ["auto", "manual"], value: p.mode },
    trigger: { availability: "supported", choices: smart ? ["all_motion", "smart", "custom"] : ["all_motion"], value: p.trigger },
    custom: smart ? { availability: "supported", choices: [...lightEvents], value: [...p.custom] } : { availability: "unentitled" },
    ambient: camera.capabilities.includes("ambient_light") && p.ambient !== undefined ? { availability: "supported", value: p.ambient } : hidden,
  };
}

export function setDemoLights(camera: Camera, policy: LightPolicy, expected: LightPolicy) {
  const next = lightPolicy.safeParse(policy);
  if (!next.success || !lightPolicy.safeParse(expected).success) throw new BackendError("bad_params", "Invalid lighting policy.");
  checkPolicy(camera.capabilities, lightFields(camera), next.data, expected);
  policies.set(camera, next.data);
}
