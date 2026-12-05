/**
 * The brand registry: one line per brand, keyed by `BrandId`. Nothing outside
 * a brand's folder (src/core/brands/<brand>/) knows the brand exists except
 * its line here. `wyze` registered in M3. The demo backend is not
 * a brand: it replaces every brand in demo mode (src/core/demo).
 * See docs/architecture/brands.md.
 *
 * Registration file: one-line edits by anyone.
 */

import type { Backend, BrandSecrets } from "../backend";
import type { BrandId } from "../model";
import type { SettingsStore } from "../spec";
import { createWyzeBackend } from "./wyze/backend";

/** What a host gives a brand's backend. */
export type BrandDeps = {
  /** The brand's own section of the host's SecretStore. */
  secrets: BrandSecrets;
  /** HTTP for the brand's client. Tests pass a fake; nothing else calls fetch. */
  fetch?: typeof fetch;
  /** Epoch ms; injectable for tests. */
  clock?: () => number;
  /** `pnpm dev:fake` only: the origin of the brand's fake server (test/fake-<brand>/), used for every host. */
  fakeOrigin?: string;
  /** The engine's settings, for a brand that moves saved camera prefs when its ids change (settings.ts `moveCameraPrefs`). */
  settings?: SettingsStore;
};

export type BrandEntry = {
  brand: BrandId;
  /** "Wyze" */
  label: string;
  create(deps: BrandDeps): Backend;
};

/** Every brand, one line each, alphabetical: `{ brand: "wyze", label: "Wyze", create: createWyzeBackend },` */
export const BRANDS: readonly BrandEntry[] = [{ brand: "wyze", label: "Wyze", create: createWyzeBackend }];

/** The entry for a brand id, or undefined. */
export function brandEntry(brand: BrandId): BrandEntry | undefined {
  return BRANDS.find((b) => b.brand === brand);
}

/** A backend per registered brand, for the host's live engine. */
export function createBrandBackends(deps: (brand: BrandId) => BrandDeps): Backend[] {
  return BRANDS.map((entry) => entry.create(deps(entry.brand)));
}
