/**
 * demo: switches the demo backend's fixtures to a named scenario (signed
 * out, no cameras, a reconnecting stream, slow reads, ...) for tests,
 * screenshots and UI work. Registered only when the demo backend is active,
 * so a live session never lists it. Ported from Mesh UI.
 * See docs/architecture/commands.md#demo and docs/testing.md.
 */

import { z } from "zod";
import { isDemoBackend, SCENARIO_NAMES, SCENARIOS, type ScenarioName } from "../demo";
import { CommandError } from "../errors";
import { clearMediaCaches } from "../media";
import { type AnyCommand, defineCommand } from "../spec";
import { ALL_TOPICS } from "./auth";

export type ScenarioResult = { scenario: ScenarioName; description: string; signedIn: boolean };

export const commands: AnyCommand[] = [
  defineCommand({
    id: "demo.scenario.set",
    label: "Demo scenario",
    description: `Resets the demo cameras to a scenario, undoing every change: ${SCENARIO_NAMES.join(", ")}. Demo mode only.`,
    icon: "flask-conical",
    params: z.object({
      scenario: z.enum(SCENARIO_NAMES as [ScenarioName, ...ScenarioName[]]).describe("Scenario name."),
    }),
    effect: "write",
    scope: "app",
    demoOnly: true,
    invalidates: [...ALL_TOPICS],
    run: async (ctx, { scenario }): Promise<ScenarioResult> => {
      const backend = ctx.backends.find(isDemoBackend);
      if (!backend) throw new CommandError("bad_params", "demo.scenario.set only works in demo mode.");
      const before = (await backend.status()).signedIn;
      backend.setScenario(scenario);
      ctx.invalidate([...ALL_TOPICS]);
      // New fixtures reuse event ids, so the window's media must be read again.
      clearMediaCaches(ctx.backends);
      const signedIn = (await backend.status()).signedIn;
      if (signedIn !== before) ctx.emit({ type: "session.changed", brand: backend.brand, state: signedIn ? "signed_in" : "signed_out", storage: "memory" });
      return { scenario, description: SCENARIOS[scenario], signedIn };
    },
  }),
];
