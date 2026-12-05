/**
 * The demo backend entry: in-memory invented cameras behind the `Backend`
 * interface, and a demo `StreamServer`. Until M1.2 lands its fixtures this is
 * an empty, signed-in demo account with no cameras. M1.2 replaces the body
 * with its backend, keeping these two exports:
 *
 *   export { createDemoBackend } from "./backend";
 *   export { createDemoStreams } from "./streams";
 */

import type { Backend } from "../backend";
import type { StreamServer } from "../streams";

export const DEMO_BRAND = "demo";

export function createDemoBackend(): Backend {
  return {
    brand: DEMO_BRAND,
    label: "Demo",
    setup: { kind: "account", fields: [], secondFactor: false },
    capabilities: [],
    login: async () => ({ state: "signed_in" }),
    logout: async () => {},
    status: async () => ({ brand: DEMO_BRAND, signedIn: true, pending: false, account: "Demo account", keyIdLast4: null, since: null, storage: "memory" }),
    cameras: async () => [],
    sources: async () => [],
  };
}

export function createDemoStreams(): StreamServer {
  return {
    status: async () => [],
    connect: async () => "",
    restart: async () => {},
    setQuality: async () => {},
  };
}
