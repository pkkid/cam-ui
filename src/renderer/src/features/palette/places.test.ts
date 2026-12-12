/**
 * Places (docs/ux/pages/command-palette.md, Places): the index built from the
 * view source, its show-if rules, and the items the palette offers. The first
 * test is the safety net: a Settings section or row the view shows only
 * sometimes must name a show-if rule, or this fails and names it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { ROUTES } from "~/app/routes";
import { placeSlug } from "@shared/places";
import { placesModule, scanPlaces } from "../../../../../scripts/places";
import type { AuthStatus } from "../../../../core/model";
import { isPlaceRule, PLACE_RULES, type PlaceContext, placeShown } from "./placeRules";
import { pageItems, placeItems } from "./search";

const routeIds = new Set(ROUTES.map((r) => r.id));

describe("Places index of this app", () => {
  const places = scanPlaces(process.cwd());

  it("every place the view shows only sometimes names a show-if rule, and every rule exists", () => {
    const missing = places.filter((p) => p.conditional && !p.when).map((p) => `${p.title} (${p.file}): add when="..." from placeRules.ts`);
    expect(missing).toEqual([]);
    const unknown = places.filter((p) => p.when && !isPlaceRule(p.when)).map((p) => `${p.title}: when="${p.when}"`);
    expect(unknown).toEqual([]);
  });

  it("puts every place on a real route, each anchor once per view", () => {
    expect(places.filter((p) => !routeIds.has(p.route as never))).toEqual([]);
    const keys = places.map((p) => `${p.route}|${p.anchor}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("Places scanner", () => {
  // A throwaway feature tree, so the scanner is checked whatever Settings holds today.
  const repo = mkdtempSync(join(tmpdir(), "cam-ui-places-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const write = (rel: string, src: string) => {
    const file = join(repo, "src/renderer/src/features", rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, src);
  };
  write(
    "settings/SettingsView.tsx",
    `export function SettingsView({ demo, title }: { demo: boolean; title: string }) {
      return (
        <>
          <Section title="Appearance"><Row title="Theme" /></Section>
          <Section title="Command line and agents">
            <ToggleRow title={<>Allow camera images{demo && <Badge />}</>} />
            <Row title={title} />
          </Section>
          {demo && <Section title="Demo" when="demo"><Row title="Demo scenario" /></Section>}
          {demo && <Section title="Unruled" />}
          <Extra />
        </>
      );
    }
    function Extra() {
      return <Group title="Keyboard shortcuts" />;
    }`,
  );
  write("wall/WallView.tsx", `export const WallView = () => <Section title="Not a place" />;`);
  write("camera/settings/Device.tsx", `export const Device = () =>
    <Section title="Device & access">{quality && <Row title="Video quality" />}</Section>;`);
  const places = scanPlaces(repo);
  const by = (title: string) => places.find((p) => p.title === title);

  it("finds Settings sections and rows with plain-text titles, and skips titles built at runtime", () => {
    expect(places.map((p) => p.title)).toEqual([
      "Appearance",
      "Theme",
      "Command line and agents",
      "Allow camera images",
      "Demo",
      "Demo scenario",
      "Unruled",
      "Keyboard shortcuts",
    ]);
    expect(by("Appearance")).toMatchObject({ route: "settings", kind: "section", anchor: "appearance", when: null, conditional: false });
    expect(by("Theme")).toMatchObject({ kind: "setting" });
    expect(by("Allow camera images")).toMatchObject({ kind: "setting", anchor: "allow-camera-images" });
    expect(by("Keyboard shortcuts")).toMatchObject({ kind: "section", conditional: false });
  });

  it("marks places rendered only sometimes and reads their rule", () => {
    expect(by("Demo")).toMatchObject({ conditional: true, when: "demo" });
    expect(by("Unruled")).toMatchObject({ conditional: true, when: null });
  });

  it("leaves views other than Settings out, and ships no file paths", () => {
    expect(places.some((p) => p.title === "Not a place")).toBe(false);
    expect(by("Device & access")).toBeUndefined();
    expect(by("Video quality")).toBeUndefined();
    expect(placesModule(repo)).not.toContain("SettingsView.tsx");
    expect(placesModule(repo)).toMatch(/^export default \[/);
  });

  it("anchors are the title in lower case with dashes, as the components render them", () => {
    expect(placeSlug("Command line and agents")).toBe("command-line-and-agents");
    expect(placeSlug("Sound & siren")).toBe("sound-siren");
    expect(placeSlug("2.4 GHz only")).toBe("2-4-ghz-only");
  });
});

describe("Places show-if rules", () => {
  const auth = (over: Partial<AuthStatus>): AuthStatus => ({ demo: false, signedIn: false, brands: [], message: "", ...over });
  const ctx = (over: Partial<PlaceContext> = {}): PlaceContext => ({ auth: undefined, settings: undefined, ...over });

  it("answer from the cached reads, and hide a place while its data is unknown", () => {
    expect(PLACE_RULES.demo(ctx({ auth: auth({ demo: true }) }))).toBe(true);
    expect(PLACE_RULES.demo(ctx({ auth: auth({ signedIn: true }) }))).toBe(false);
    expect(PLACE_RULES.signedIn(ctx({ auth: auth({ demo: true }) }))).toBe(true);
    expect(PLACE_RULES.signedOut(ctx({ auth: auth({}) }))).toBe(true);
    expect(placeShown("demo", ctx())).toBe(false);
    expect(placeShown(null, ctx())).toBe(true);
    expect(placeShown("no-such-rule", ctx({ auth: auth({ demo: true }) }))).toBe(false);
  });

  it("the palette offers a view's places with the view as context, leaving out the ones the rules hide", () => {
    const routes = [
      { id: "settings", path: "/settings", title: "Settings" },
      { id: "settings", path: "/settings/:section", title: "Settings" },
    ];
    const list = [
      { route: "settings", title: "Appearance", kind: "section" as const, anchor: "appearance", when: null },
      { route: "settings", title: "Demo scenario", kind: "setting" as const, anchor: "demo-scenario", when: "demo" },
      { route: "nowhere", title: "Lost", kind: "section" as const, anchor: "lost", when: null },
    ];
    const items = placeItems(list, routes, (rule) => rule !== "demo");
    expect(items).toEqual([
      { kind: "page", key: "place:settings:appearance", label: "Appearance", path: "/settings", routeId: "settings", anchor: "appearance", context: "Settings", place: "section" },
    ]);
  });

  it("lists each view once, without the Camera view (it needs an id) or the dev gallery", () => {
    const items = pageItems(ROUTES);
    expect(items.map((p) => p.routeId)).toEqual(["wall", "events", "settings"]);
    expect(items.find((p) => p.routeId === "settings")).toMatchObject({ path: "/settings", keywords: "Preferences" });
  });
});
