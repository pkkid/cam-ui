import { describe, expect, it } from "vitest";
import { type Backend, type BrandSecrets, CAPABILITY_METHODS, missingMethods } from "../backend";
import { createDemoBackend } from "../demo";
import { CAPABILITIES } from "../model";
import { BRANDS, brandEntry, createBrandBackends } from ".";

const memorySecrets = (): BrandSecrets => {
  let data: Record<string, unknown> | null = null;
  return {
    load: async () => data,
    save: async (d) => {
      data = d;
      return "memory";
    },
    clear: async () => {
      data = null;
    },
    storage: async () => "memory",
  };
};

const noFetch: typeof fetch = async () => {
  throw new Error("brands.test must not reach the network");
};

const backendStub = (over: Partial<Backend>): Backend => ({
  brand: "stub",
  label: "Stub",
  setup: { kind: "per_camera", fields: [] },
  capabilities: [],
  login: async () => ({ state: "signed_in" }),
  logout: async () => {},
  status: async () => ({ brand: "stub", signedIn: true, pending: false, account: null, keyIdLast4: null, since: null, storage: "memory" }),
  cameras: async () => [],
  sources: async () => [],
  ...over,
});

describe("brand registry", () => {
  const backends = createBrandBackends(() => ({ secrets: memorySecrets(), fetch: noFetch }));

  it("registers each brand once, under the id its backend reports", () => {
    const ids = BRANDS.map((b) => b.brand);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("demo");
    expect(ids).toContain("wyze");
    backends.forEach((b, i) => expect(b.brand).toBe(BRANDS[i]?.brand));
    for (const entry of BRANDS) expect(brandEntry(entry.brand)).toBe(entry);
    expect(brandEntry("nope")).toBeUndefined();
  });

  it("every registered backend, and demo, implements the method behind each capability it declares", () => {
    for (const backend of [...backends, createDemoBackend()]) {
      expect(missingMethods(backend), backend.brand).toEqual([]);
    }
  });

  it("demo cameras only use capabilities the demo backend declares", async () => {
    const demo = createDemoBackend();
    for (const camera of await demo.cameras()) {
      expect(camera.capabilities.filter((c) => !demo.capabilities.includes(c)), camera.name).toEqual([]);
    }
  });
});

describe("missingMethods", () => {
  it("maps every capability", () => {
    expect(Object.keys(CAPABILITY_METHODS).sort()).toEqual([...CAPABILITIES].sort());
  });

  it("fails a backend that declares a capability without the method behind it", () => {
    expect(missingMethods(backendStub({ capabilities: ["siren", "events", "quality"] }))).toEqual([
      { capability: "siren", method: "runAction" },
      { capability: "events", method: "events" },
    ]);
    expect(missingMethods(backendStub({ capabilities: ["siren", "rename"], runAction: async () => {}, setProperty: async () => {} }))).toEqual([]);
  });
});
