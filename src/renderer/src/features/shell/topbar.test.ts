/**
 * The topbar's Events button: the count of unseen events from the shared
 * `event.list` and the per-computer last seen state, rising as the demo's
 * Front door records events and clearing when Events marks them seen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { demoEngine } from "../../../../core/commands/testkit";
import { createDemoBackend } from "../../../../core/demo";
import { LIVE_EVENT_MS } from "../../../../core/demo/backend";
import type { EventView } from "../../../../core/model";
import { EVENT_LIST_PARAMS, lastSeen, markSeen, resetSeenMemory } from "~/lib/events";
import { eventsBadge, unseenOf } from "./TopBar";

// TopBar.tsx reads the hash router and the system theme at import: a minimal window for node.
vi.hoisted(() => {
  const noop = () => {};
  const w = {
    location: { hash: "#/" },
    history: { replaceState: noop },
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  };
  (globalThis as { window?: unknown }).window ??= w;
});

describe("Events button", () => {
  it("shows the count, stops at 99+, and says it in the label and tooltip", () => {
    expect(eventsBadge(0, "Ctrl+E")).toEqual({ text: null, label: "Events", title: "Events (Ctrl+E)" });
    expect(eventsBadge(3, "Ctrl+E")).toEqual({ text: "3", label: "Events, 3 unseen", title: "Events (Ctrl+E)\n3 unseen" });
    expect(eventsBadge(100, "Ctrl+E").text).toBe("99+");
    expect(unseenOf(undefined, new Date(0).toISOString())).toBe(0);
  });

  describe("on demo", () => {
    let store: Map<string, string>;
    beforeEach(() => {
      store = new Map();
      resetSeenMemory();
      vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    });
    afterEach(() => vi.unstubAllGlobals());

    it("rises with new demo events and clears when Events opens (markSeen)", async () => {
      let now = Date.parse("2026-12-05T12:00:00Z");
      const clock = () => now;
      const engine = demoEngine({ backend: createDemoBackend({ clock }), clock });
      const count = async () => {
        const res = await engine.execute<EventView[]>("event.list", EVENT_LIST_PARAMS, { fresh: true });
        if (!res.ok) throw new Error(res.error.message);
        return unseenOf(res.result, lastSeen(now));
      };

      // A new computer: the invented history is not unseen.
      expect(await count()).toBe(0);
      now += LIVE_EVENT_MS + 1;
      expect(await count()).toBe(1);
      now += 2 * LIVE_EVENT_MS;
      expect(await count()).toBe(3);

      // Opening Events marks them seen; the next event counts again.
      markSeen(now);
      expect(await count()).toBe(0);
      now += LIVE_EVENT_MS;
      expect(await count()).toBe(1);
    });
  });
});
