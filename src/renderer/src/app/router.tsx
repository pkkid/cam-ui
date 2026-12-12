/**
 * A small hash router, ported from Mesh UI: one route per view (routes.ts),
 * back and forward from the browser history, and scroll positions restored
 * on Back for the reading views. It is view state, never a command. The wall
 * (`#/`) is home: an unknown path goes there. See docs/ux/overview.md#navigation.
 */
import { type AnchorHTMLAttributes, type MouseEvent as ReactMouseEvent, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { ComingSoon } from "~/features/shell/ComingSoon";
import { PageLoading } from "~/features/shell/PageLoading";
import { escGoesBack, fixedNav, isMac, isRecording, useShortcut } from "~/lib/shortcuts";
import { cn, hasTextSelection } from "~/lib/utils";
import type { CameraView } from "../../../core/model";
import { HoldPage, PageLoad, PageLoadContext } from "./pageLoad";
import { DEFAULT_ROUTE, PAGES, ROUTES, type RouteDef, routeById } from "./routes";
import { execute } from "./useCommand";

export type Location = {
  route: RouteDef;
  params: Readonly<Record<string, string>>;
  path: string;
};

/**
 * Matches a path such as "/camera/abc" against the route table. A query
 * (`/events?camera=abc&event=e1`, the today strip's links) adds its values to
 * the params; a path segment wins over a query value of the same name. The
 * location's path keeps the query, so a new query is a new page.
 */
export function matchPath(full: string): Location | null {
  const q = full.indexOf("?");
  const path = q === -1 ? full : full.slice(0, q);
  const query: Record<string, string> = {};
  if (q !== -1) for (const [k, v] of new URLSearchParams(full.slice(q + 1))) if (v) query[k] = v;
  const search = new URLSearchParams(query).toString();
  const parts = path.split("/").filter(Boolean);
  for (const route of ROUTES) {
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = { ...query };
    const ok = pattern.every((seg, i) => {
      const part = parts[i] ?? "";
      if (seg.startsWith(":")) {
        try {
          params[seg.slice(1)] = decodeURIComponent(part);
        } catch {
          return false;
        }
        return part.length > 0;
      }
      return seg === part;
    });
    if (ok) return { route, params, path: `/${parts.join("/")}${search ? `?${search}` : ""}` };
  }
  return null;
}

const paramNames = (path: string) => [...path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);

/**
 * Builds a path for a route, filling `:name` segments from params. A view
 * with a section deep link has two routes under one id (`/settings` and
 * `/settings/:section`); the one that uses the most params wins. Params no
 * segment takes go in the query: `pathFor("events", { camera: "c1" })` is
 * `/events?camera=c1`.
 */
export function pathFor(id: RouteDef["id"], params: Record<string, string> = {}): string {
  const given = Object.keys(params);
  const fits = ROUTES.filter((r) => r.id === id && paramNames(r.path).every((n) => given.includes(n)));
  const route = fits.sort((a, b) => paramNames(b.path).length - paramNames(a.path).length)[0] ?? routeById(id);
  const names = paramNames(route.path);
  const path = route.path.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
  const query = new URLSearchParams(Object.entries(params).filter(([k, v]) => !names.includes(k) && v !== "")).toString();
  return query ? `${path}?${query}` : path;
}

const currentPath = () => window.location.hash.replace(/^#/, "") || "/";

/** The location for the current hash; an unknown path is replaced by the wall. */
function resolve(): Location {
  const found = matchPath(currentPath());
  if (found) return found;
  const home = matchPath(routeById(DEFAULT_ROUTE).path) as Location;
  window.history.replaceState(null, "", `#${home.path}`);
  return home;
}

let location: Location = resolve();

const listeners = new Set<() => void>();
window.addEventListener("hashchange", () => {
  location = resolve();
  listeners.forEach((l) => l());
});

// A detail panel can consume Back without changing the route (which would
// remount its player), and defer leaving the page while it asks about edits.
type PageNavigation = { back?: () => void; leave: (proceed: () => void) => void };
let pageNavigation: PageNavigation | null = null;
const historyListeners = new Set<() => void>();

export function usePageNavigation({ back, leave }: PageNavigation): void {
  useLayoutEffect(() => {
    pageNavigation = { back, leave };
    historyListeners.forEach((notify) => notify());
    return () => {
      pageNavigation = null;
      historyListeners.forEach((notify) => notify());
    };
  }, [back, leave]);
}

function leavePage(proceed: () => void) {
  if (pageNavigation) pageNavigation.leave(proceed);
  else proceed();
}

export function navigate(path: string, { replace = false } = {}): void {
  if (path === location.path) return;
  leavePage(() => {
    if (replace) {
      window.history.replaceState(null, "", `#${path}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else {
      window.location.hash = path;
    }
  });
}

export function useLocation(): Location {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => location,
  );
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string };

/** An in-app link. Plain anchors with `#/...` hrefs, so they work with the keyboard and middle click is harmless. */
export function Link({ to, onClick, ...props }: LinkProps) {
  const handle = (e: ReactMouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    // The click that ends a drag-select over the link copies, it does not navigate.
    if (hasTextSelection()) return;
    navigate(to);
  };
  return <a href={`#${to}`} onClick={handle} {...props} />;
}

export type HistoryDirection = "back" | "forward";

/** The slice of Chromium's Navigation API we use (always there in Electron; absent in tests). */
type NavigationLike = EventTarget & {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly currentEntry: { readonly key: string } | null;
};
const navigationApi = (): NavigationLike | undefined => (window as unknown as { navigation?: NavigationLike }).navigation;

export function navigateHistory(direction: HistoryDirection): void {
  if (direction === "back" && pageNavigation?.back) return pageNavigation.back();
  leavePage(() => direction === "back" ? window.history.back() : window.history.forward());
}

/** Back, or the wall when there is nowhere to go back to (Esc on a view opened at launch). */
export function goBack(): void {
  const nav = navigationApi();
  if (pageNavigation?.back || !nav || nav.canGoBack) navigateHistory("back");
  else navigate(routeById(DEFAULT_ROUTE).path);
}

/** Whether there is an in-app history entry that way, as T3 Code's navigationHistory.ts. */
export function useCanNavigateHistory(direction: HistoryDirection): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const nav = navigationApi();
      historyListeners.add(onChange);
      nav?.addEventListener("currententrychange", onChange);
      return () => {
        historyListeners.delete(onChange);
        nav?.removeEventListener("currententrychange", onChange);
      };
    },
    () => {
      const nav = navigationApi();
      if (direction === "back" && pageNavigation?.back) return true;
      if (!nav) return false;
      return direction === "back" ? nav.canGoBack : nav.canGoForward;
    },
  );
}

/** Opens the n-th camera (1-based, wall order) on Camera; nothing when there is no such camera. */
async function openNthCamera(n: number): Promise<void> {
  const res = await execute<CameraView[]>("camera.list");
  // camera.list is in wall order; hidden cameras are not on the wall, so they have no number.
  const camera = res.ok && Array.isArray(res.result) ? res.result.filter((c) => !c.hidden)[n - 1] : undefined;
  if (camera) navigate(pathFor("camera", { id: camera.id }));
}

/** Anything open over the view that Esc closes first (a dialog, popover, menu or list). */
const OVERLAY = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

const isField = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** Full screen (F11 by default) on the video views; the wall hides its topbar there (M1.11). */
function toggleFullscreen(): void {
  if (!location.route.fullWidth) return;
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else void document.documentElement.requestFullscreen().catch(() => {});
}

/**
 * Global navigation shortcuts from docs/ux/overview.md#keyboard-shortcuts.
 * Settings, Back, Forward and full screen are rebindable (lib/shortcuts.ts);
 * Ctrl+0 to 9, Ctrl+E, Esc and the mouse thumb buttons are fixed.
 */
export function useNavigationShortcuts(): void {
  useShortcut("nav.settings", () => navigate(pathFor("settings")));
  useShortcut("nav.back", () => navigateHistory("back"));
  useShortcut("nav.forward", () => navigateHistory("forward"));
  useShortcut("view.fullscreen", toggleFullscreen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isRecording()) return;
      const nav = fixedNav(e, isMac());
      if (nav) {
        e.preventDefault();
        if (nav.to === "wall") navigate(routeById("wall").path);
        else if (nav.to === "events") navigate(pathFor("events"));
        else void openNthCamera(nav.index);
      }
    };
    // Esc is checked in the capture phase, before a dialog or popover sees it
    // and closes itself, so the same press never also goes back.
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || isRecording()) return;
      if (escGoesBack({ atHome: location.route.id === DEFAULT_ROUTE, overlayOpen: document.querySelector(OVERLAY) !== null, inField: isField(document.activeElement) })) goBack();
    };
    // Mouse thumb buttons: 3 is Back, 4 is Forward. Chromium may run them itself on mouseup;
    // cancel that and step once here, so every platform moves exactly one entry.
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      navigateHistory(e.button === 3 ? "back" : "forward");
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onEsc, true);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onEsc, true);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);
}

/**
 * Scrolls the content column so the element with this id sits at the top
 * (for `#/settings/:section` deep links). Only the column scrolls:
 * `scrollIntoView` would also scroll the window and push the titlebar off.
 */
export function scrollToSection(id: string): void {
  const el = document.getElementById(id);
  const column = el?.closest<HTMLElement>("[data-page-scroll]");
  if (!el || !column) return;
  const top = el.getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
  column.scrollTo({ top: Math.max(0, top - 22) });
}

/** Page transition timings, as Mesh UI. */
const FADE_OUT_MS = 150;
/** A page shows after this even if a query is still loading; its sections fade their own placeholders. */
const MAX_WAIT_MS = 3000;

/** `wait`: the page is mounted but hidden until its data lands. `in`: it fades in. */
type Phase = "wait" | "in";

/** Scroll positions of reading views by history entry, restored when Back or Forward returns to one. */
const scrollByEntry = new Map<string, number>();
const entryKey = (): string | null => navigationApi()?.currentEntry?.key ?? null;

/**
 * Fades the outgoing page out as a still copy of its DOM laid over the page
 * area, so the next page can mount (and start loading) at once instead of
 * after the fade. The copy is inert: no React, no ids, no pointer events.
 * Calls `done` when the fade ends.
 */
function fadeOutCopy(host: HTMLElement, scroller: HTMLElement, page: HTMLElement, done: () => void): () => void {
  const copy = page.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll("[id]")) el.removeAttribute("id");
  // Nor Places anchors: a jump must land on the new page, not on its fading copy.
  for (const el of copy.querySelectorAll("[data-place]")) el.removeAttribute("data-place");
  copy.removeAttribute("aria-busy");
  copy.style.transform = `translateY(${-scroller.scrollTop}px)`;
  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  // Same box as the scroll column, less its scrollbar lane, so the copy sits exactly where the page was.
  ghost.className = "topbar-scroll-fade pointer-events-none absolute inset-y-0 left-0 overflow-hidden";
  ghost.style.right = `${scroller.offsetWidth - scroller.clientWidth}px`;
  ghost.style.transition = `opacity ${FADE_OUT_MS}ms ease-out`;
  ghost.appendChild(copy);
  host.appendChild(ghost);
  void ghost.offsetWidth; // start the transition from full opacity
  ghost.style.opacity = "0";
  const t = setTimeout(() => {
    ghost.remove();
    done();
  }, FADE_OUT_MS);
  return () => {
    clearTimeout(t);
    ghost.remove();
  };
}

/**
 * The content area with the current view in it. Reading views (Events,
 * Settings) sit in the 1000px column of a scrolling pane; video views (Wall,
 * Camera) fill the window inside a 12px gutter and never scroll.
 *
 * Switching views mounts the new one at once, hidden, so its queries start
 * on the click, while a still copy of the old one fades out over it. The new
 * view fades in once its first loads land (pageLoad.ts) and the fade out is
 * over, so a view never shows its empty template first. The loading mark
 * fades in slowly meanwhile, so quick switches never show it.
 */
export function RouterOutlet() {
  const location = useLocation();
  const [shown, setShown] = useState(location);
  const [phase, setPhase] = useState<Phase>("wait");
  const [fadingOut, setFadingOut] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const stopFade = useRef<(() => void) | null>(null);
  /** The history entry the shown view belongs to, for its scroll position. */
  const shownKey = useRef<string | null>(entryKey());
  // One PageLoad per mounted page: a new page gets a new one.
  const load = useMemo(() => new PageLoad(), [shown.path]);
  const pending = useSyncExternalStore(
    (l) => load.subscribe(l),
    () => load.pending,
  );

  // A new location: copy the old page for its fade out, then swap pages in the same tick.
  // A layout effect, so the copy is taken before anything paints and the old DOM is still there.
  useLayoutEffect(() => {
    if (location.path === shown.path) return;
    stopFade.current?.();
    stopFade.current = null;
    if (shownKey.current && scroller.current) scrollByEntry.set(shownKey.current, scroller.current.scrollTop);
    shownKey.current = entryKey();
    if (wrapper.current && scroller.current && page.current && phase === "in") {
      stopFade.current = fadeOutCopy(wrapper.current, scroller.current, page.current, () => {
        stopFade.current = null;
        setFadingOut(false);
      });
      setFadingOut(true);
    }
    scroller.current?.scrollTo({ top: 0 });
    setShown(location);
    setPhase("wait");
  }, [location, shown.path, phase]);

  useEffect(() => () => stopFade.current?.(), []);

  // Ready once nothing has held the page for a frame (a query can start when an earlier one lands)
  // and the old page has faded out.
  useEffect(() => {
    if (phase !== "wait" || pending > 0 || fadingOut) return;
    const frame = requestAnimationFrame(() => {
      if (load.pending === 0) setPhase("in");
    });
    return () => cancelAnimationFrame(frame);
  }, [phase, pending, load, fadingOut]);

  useEffect(() => {
    if (phase !== "wait") return;
    const t = setTimeout(() => setPhase("in"), MAX_WAIT_MS);
    return () => clearTimeout(t);
  }, [phase, load]);

  // Back or Forward to a reading view puts it where it was scrolled to; a new entry starts at the top.
  useLayoutEffect(() => {
    if (phase !== "in" || shown.route.fullWidth) return;
    const saved = shownKey.current ? scrollByEntry.get(shownKey.current) : undefined;
    if (saved) scroller.current?.scrollTo({ top: saved });
  }, [phase, shown]);

  const switching = phase !== "in";
  const full = shown.route.fullWidth === true;

  const Page = PAGES[shown.route.id];
  return (
    <div ref={wrapper} className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} data-page-scroll className={cn("min-h-0 flex-1", full ? "overflow-hidden" : "topbar-scroll-fade overflow-y-auto")}>
        <div
          key={shown.path}
          ref={page}
          aria-busy={switching}
          className={cn(
            full ? "flex h-full flex-col px-3 pb-3" : "mx-auto flex max-w-[1056px] flex-col gap-7 px-7 pt-[22px] pb-[100px]",
            "transition-opacity",
            // In over 300 ms easing both ends (ease-out alone reads as a pop). The fade out is the copy's.
            phase === "in" ? "opacity-100 duration-300 ease-in-out" : "pointer-events-none opacity-0 duration-0",
          )}
        >
          <PageLoadContext.Provider value={load}>
            {Page ? (
              <Suspense fallback={<HoldPage />}>
                <Page params={shown.params} />
              </Suspense>
            ) : (
              <ComingSoon route={shown.route} params={shown.params} />
            )}
          </PageLoadContext.Provider>
        </div>
      </div>
      <PageLoading visible={switching} />
    </div>
  );
}
