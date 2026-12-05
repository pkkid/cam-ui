/**
 * Show-if rules for Places (docs/ux/pages/command-palette.md, Places), as
 * Mesh UI. A Settings section or row the view shows only sometimes names
 * its rule with a `when` prop (`<Row title="Demo scenario" when="demo">`);
 * the palette offers that place only while the rule passes, from the same
 * cached reads the view uses. scripts/places.ts finds every conditional
 * place and places.test.ts fails on one without a rule, so the view and the
 * search cannot disagree for long.
 *
 * A rule answers true, false, or undefined while its data has not loaded:
 * an unknown place is left out until the data arrives.
 */
import { useQuery } from "~/app/useCommand";
import type { AppSettings, AuthStatus } from "../../../../core/model";

export type PlaceContext = {
  auth: AuthStatus | undefined;
  settings: AppSettings | undefined;
};

const known = <T,>(v: T | undefined, f: (v: T) => boolean): boolean | undefined => (v === undefined ? undefined : f(v));

/** Every rule a `when` prop may name. Each matches the condition its view uses to show the place. */
export const PLACE_RULES = {
  /** The app runs on demo data (demo scenarios, Leave demo mode). */
  demo: (c: PlaceContext) => known(c.auth, (a) => a.demo),
  /** A camera account is signed in, or the demo stands in for one (the account rows). */
  signedIn: (c: PlaceContext) => known(c.auth, (a) => a.signedIn || a.demo),
  /** No camera account yet (the "No camera account yet" brand table). */
  signedOut: (c: PlaceContext) => known(c.auth, (a) => !a.signedIn && !a.demo),
  /** At least one camera group exists (group rows). */
  groups: (c: PlaceContext) => known(c.settings, (s) => s.groups.length > 0),
} as const satisfies Record<string, (c: PlaceContext) => boolean | undefined>;

export type PlaceRule = keyof typeof PLACE_RULES;

export const isPlaceRule = (name: string): name is PlaceRule => Object.hasOwn(PLACE_RULES, name);

/**
 * The data the rules read, from the same queries the views use: when the
 * palette opens, a cold one is read once (shared through the engine cache),
 * never per keystroke.
 */
export function usePlaceContext(enabled: boolean): PlaceContext {
  const auth = useQuery<AuthStatus>("auth.status", undefined, { enabled });
  const settings = useQuery<AppSettings>("app.settings.get", undefined, { enabled });
  return { auth: auth.data, settings: settings.data };
}

/** Whether a place with this rule (or none) is shown now; an unknown answer hides it until the data arrives. */
export function placeShown(rule: string | null, ctx: PlaceContext): boolean {
  if (!rule) return true;
  return isPlaceRule(rule) ? PLACE_RULES[rule](ctx) === true : false;
}
