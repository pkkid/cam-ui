/**
 * Every view of the app: its hash route, title, crumbs and, once built, its
 * component. Navigation is view state, never a command. See
 * docs/ux/overview.md#views and #navigation.
 *
 * This is a registration file: view stories add one line to PAGES, nothing
 * else. Routes without a page render ComingSoon.
 */
import { Bell, Camera, LayoutDashboard, LayoutGrid, type LucideIcon, Settings } from "lucide-react";
import { type ComponentType, type LazyExoticComponent, lazy } from "react";

export type RouteId = "wall" | "camera" | "events" | "settings" | "dev-ui";

export type RouteDef = {
  id: RouteId;
  /** Hash path; `:name` segments become params. */
  path: string;
  title: string;
  icon: LucideIcon;
  /** The crumb before the title, a link (Camera and Events sit under Cameras, the wall). */
  parent?: RouteId;
  /**
   * Video views (Wall, Camera) use the whole window inside a 12px gutter and
   * do not scroll; every other view renders in the 1000px reading column
   * (docs/design/design-system.md#page-width). No other view may opt out.
   */
  fullWidth?: boolean;
  /** View doc under docs/ux/pages/, shown on the ComingSoon placeholder. */
  doc: string;
  /** Other words the palette's Places finds the view by. */
  keywords?: string;
};

/** Props every page gets from the router. */
export type PageProps = { params: Readonly<Record<string, string>> };

// One route per line.
export const ROUTES: ReadonlyArray<RouteDef> = [
  { id: "wall", path: "/", title: "Cameras", icon: LayoutGrid, fullWidth: true, keywords: "Wall Home", doc: "wall.md" },
  { id: "camera", path: "/camera/:id", title: "Camera", icon: Camera, parent: "wall", fullWidth: true, doc: "camera.md" },
  { id: "events", path: "/events", title: "Events", icon: Bell, parent: "wall", keywords: "Motion Clips", doc: "events.md" },
  { id: "settings", path: "/settings", title: "Settings", icon: Settings, keywords: "Preferences", doc: "settings.md" },
  // Deep links to a Settings section (#/settings/appearance): the same view.
  { id: "settings", path: "/settings/:section", title: "Settings", icon: Settings, doc: "settings.md" },
  ...(import.meta.env.DEV ? [{ id: "dev-ui", path: "/dev/ui", title: "UI gallery", icon: LayoutDashboard, fullWidth: true, doc: "../../design/design-system.md" } satisfies RouteDef] : []),
];

type Page = LazyExoticComponent<ComponentType<PageProps>>;

/** Loads a named export as a lazy page, so each page stays one line below. */
export const page = (load: () => Promise<Record<string, unknown>>, name: string): Page =>
  lazy(async () => ({ default: (await load())[name] as ComponentType<PageProps> }));

// Built pages, one per line, e.g.
//   wall: page(() => import("~/features/wall/WallView"), "WallView"),
export const PAGES: Partial<Record<RouteId, Page>> = {
  wall: page(() => import("~/features/wall/WallView"), "WallView"),
  camera: page(() => import("~/features/camera/CameraView"), "CameraView"),
  events: page(() => import("~/features/events/EventsView"), "EventsView"),
  settings: page(() => import("~/features/settings/SettingsView"), "SettingsView"),
  ...(import.meta.env.DEV ? { "dev-ui": page(() => import("~/features/gallery/UiGallery"), "UiGallery") } : {}),
};

export const DEFAULT_ROUTE: RouteId = "wall";

export const routeById = (id: RouteId): RouteDef => ROUTES.find((r) => r.id === id) ?? (ROUTES[0] as RouteDef);
