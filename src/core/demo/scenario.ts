/**
 * Switchable demo states, so tests and screenshots can reach every state the
 * wall and the other views must handle. Each scenario starts from pristine
 * fixtures and changes them, as Mesh UI's do. A later story's
 * `demo.scenario.set` command calls `DemoBackend.setScenario`.
 */

import { DEMO_IDS, type DemoFixtures, findCamera } from "./fixtures";

export const SCENARIOS = {
  default: "The seven demo cameras as in the mockups: five live, Garage offline, Living room off.",
  all_live: "Every camera online, on and live, Driveway back on its preferred path.",
  reconnecting: "The default cameras, but Driveway's stream dropped and is reconnecting.",
  empty: "Signed in to an account that has no cameras and no events.",
  slow: "The default fixtures, but every read and write takes a moment (about 1.5 s), to show loading states.",
  signed_out: "No session: the demo account lists no cameras until it signs in again.",
} as const;

export type ScenarioName = keyof typeof SCENARIOS;

export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];

export const isScenarioName = (name: string): name is ScenarioName => Object.hasOwn(SCENARIOS, name);

/** How reads and writes behave: normal, or delayed (`slow`). Sign-in is never affected. */
export type ReadMode = "normal" | "slow";

/** What a scenario sets outside the fixtures. */
export type ScenarioEffect = { signedIn: boolean; reads: ReadMode };

/** Changes `fx` in place for the scenario. `now` is epoch ms. */
export function applyScenario(fx: DemoFixtures, name: ScenarioName, now: number): ScenarioEffect {
  switch (name) {
    case "default":
      return { signedIn: true, reads: "normal" };

    case "all_live":
      for (const dc of fx.cameras) {
        dc.camera.online = true;
        dc.camera.on = true;
        dc.stream.state = "live";
        dc.stream.lastError = null;
        if (dc.stream.reason === "fallback") {
          dc.stream.path = dc.camera.path.preferred;
          dc.stream.reason = "model";
        }
      }
      return { signedIn: true, reads: "normal" };

    case "reconnecting": {
      const drive = findCamera(fx, DEMO_IDS.driveway);
      if (drive) {
        drive.stream.state = "reconnecting";
        drive.stream.since = now - 20_000;
        drive.stream.lastError = { code: "stream_error", message: "The stream stopped; reconnecting.", at: now - 20_000 };
      }
      return { signedIn: true, reads: "normal" };
    }

    case "empty":
      fx.cameras = [];
      fx.events = [];
      return { signedIn: true, reads: "normal" };

    case "slow":
      return { signedIn: true, reads: "slow" };

    case "signed_out":
      return { signedIn: false, reads: "normal" };
  }
}
