/**
 * The 44px topbar (docs/ux/overview.md#topbar), ported from Mesh UI's
 * topbar and sidebar header. Cam UI has no sidebar, so the brand and Back
 * and Forward sit here. It is the window titlebar (`drag-region`), so every
 * control in it is `no-drag`; it pads its left edge by
 * `--titlebar-inset-left` (macOS traffic lights) and leaves the native window
 * controls their place on the right (WindowControls).
 *
 * Left: app icon and wordmark (to the wall), the Demo badge, Back and
 * Forward, the crumbs and subtitle, then the view tools. Right: "Waiting for
 * Wyze…" while a write is held up (`trackWrite`), search (the command
 * palette), Events with the count of unseen events (`lib/events.ts`: events
 * newer than the last visit, cleared when Events calls `markSeen`), Refresh,
 * the light and dark flip, Settings.
 *
 * Views fill the slots with <TopBarTitle>, <TopBarSubtitle> and
 * <TopBarTools>, which portal into the bar, and report how fresh their data
 * is with `useTopBarUpdated(at)`, which Refresh's tooltip shows ("Refresh
 * (F5) · Updated 12s ago"), with how often the view updates on its own on a
 * second line (`useTopBarPollEvery(seconds)` when it is not every minute).
 */
import { comboKeys } from "@shared/shortcuts";
import { ArrowLeft, ArrowRight, Bell, Download, Moon, RefreshCw, Search, Settings, Sun } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { type HistoryDirection, Link, navigateHistory, pathFor, useCanNavigateHistory, useLocation } from "~/app/router";
import { routeById } from "~/app/routes";
import { refreshAll, useQuery, useRefresh, useUpdating } from "~/app/useCommand";
import { AppIcon, AppWordmark } from "~/components/cam/AppIcon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Status, useWaiting, WAITING_LABEL } from "~/components/ui/status";
import { unseenCount, useEvents, useLastSeen } from "~/lib/events";
import { isMac, runShortcut, useBinding, useShortcut, useShortcutText, withKeys } from "~/lib/shortcuts";
import { toggleAppearance, useResolvedAppearance } from "~/lib/themes";
import { cn } from "~/lib/utils";
import { formatRelative } from "../../../../core/format";
import type { AppInfo } from "../../../../core/model";
import { POLL } from "../../../../core/poll";
import { Crumbs } from "./Crumbs";
import { WindowControls } from "./WindowControls";

type SlotName = "title" | "subtitle" | "tools";
type Slots = Readonly<Record<SlotName, HTMLElement | null>>;

const NO_SLOTS: Slots = { title: null, subtitle: null, tools: null };
const SlotsContext = createContext<Slots>(NO_SLOTS);
const RegisterContext = createContext<(name: SlotName, el: HTMLElement | null) => void>(() => {});

/** Holds the slot elements; wraps the shell so views can portal into the bar. */
export function TopBarProvider({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<Slots>(NO_SLOTS);
  const register = useCallback((name: SlotName, el: HTMLElement | null) => setSlots((s) => (s[name] === el ? s : { ...s, [name]: el })), []);
  return (
    <RegisterContext.Provider value={register}>
      <SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider>
    </RegisterContext.Provider>
  );
}

function Slot({ name, children }: { name: SlotName; children: ReactNode }) {
  const el = useContext(SlotsContext)[name];
  return el ? createPortal(children, el) : null;
}

/** Replaces the last crumb (the route title), e.g. the camera's name and switcher on Camera. */
export const TopBarTitle = ({ children }: { children: ReactNode }) => <Slot name="title">{children}</Slot>;
/** Live data after the crumbs, never a fixed label: "6 cameras · 4 live, 1 offline, 1 off". */
export const TopBarSubtitle = ({ children }: { children: ReactNode }) => <Slot name="subtitle">{children}</Slot>;
/** Navigation and view choices only (the wall's Group and Layout, Camera's Prev and Next), `tool` size. */
export const TopBarTools = ({ children }: { children: ReactNode }) => <Slot name="tools">{children}</Slot>;

/** A 30px ghost icon button in the topbar's right group. */
const iconButton = cn(
  "no-drag relative grid size-[30px] cursor-pointer place-items-center rounded-[var(--control-radius)] text-muted-foreground outline-none",
  "hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
);

export function TopBar({ demo = false }: { demo?: boolean }) {
  const register = useContext(RegisterContext);
  const refs = useMemo(
    () => ({
      title: (el: HTMLElement | null) => register("title", el),
      subtitle: (el: HTMLElement | null) => register("subtitle", el),
      tools: (el: HTMLElement | null) => register("tools", el),
    }),
    [register],
  );
  const { route } = useLocation();
  const appearance = useResolvedAppearance();
  const themeLabel = appearance === "dark" ? "Switch to light" : "Switch to dark";
  const settingsTitle = withKeys("Settings", useShortcutText("nav.settings"));

  return (
    <header className="drag-region flex h-(--titlebar-height) shrink-0 items-center gap-2.5 ps-[calc(var(--titlebar-inset-left)+0.875rem)] pe-3">
      <Link to={routeById("wall").path} title="Wall" className="no-drag flex shrink-0 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <AppIcon className="size-[22px]" />
        <AppWordmark className="text-sm" />
      </Link>
      {demo && (
        <Badge variant="secondary" className="h-[18px] px-1.5 font-semibold text-[10.5px] text-muted-foreground" title="Demo mode: invented cameras, nothing real changes">
          Demo
        </Badge>
      )}
      <div className="flex shrink-0 items-center gap-0.5">
        <HistoryButton direction="back" />
        <HistoryButton direction="forward" />
      </div>
      <Crumbs route={route} titleRef={refs.title} subtitleRef={refs.subtitle} />
      <div ref={refs.tools} className="no-drag ms-2 flex shrink-0 items-center gap-1.5 empty:hidden" />

      <div className="ms-auto flex shrink-0 items-center gap-1">
        <WaitingHint />
        <UpdateChip />
        <SearchButton />
        <EventsButton />
        <RefreshButton />
        <button type="button" onClick={toggleAppearance} title={themeLabel} aria-label={themeLabel} className={iconButton}>
          {appearance === "dark" ? <Sun /> : <Moon />}
        </button>
        <Link to={pathFor("settings")} title={settingsTitle} aria-label="Settings" className={iconButton}>
          <Settings />
        </Link>
      </div>
      <WindowControls />
    </header>
  );
}

/** Mesh UI's update notice lives in our topbar because Cam UI has no sidebar. */
function UpdateChip() {
  const update = useQuery<AppInfo>("app.info").data?.update;
  if (update?.state !== "ready" && update?.state !== "available") return null;
  const label = update.state === "ready" ? "Restart to update" : "Update available";
  return (
    <Link to="/settings/about" title={label} aria-label={label} className="no-drag flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs hover:bg-muted">
      <Download className="size-3.5" />
      <span className="max-[1200px]:sr-only">{label} {update.version}</span>
    </Link>
  );
}

/** The Events button's count, label and tooltip for `count` unseen events. The count stops at "99+". */
export function eventsBadge(count: number, keys: string): { text: string | null; label: string; title: string } {
  const unseen = count > 0 ? `${count} unseen` : null;
  return {
    text: count > 0 ? (count > 99 ? "99+" : String(count)) : null,
    label: unseen ? `Events, ${unseen}` : "Events",
    title: unseen ? `${withKeys("Events", keys)}\n${unseen}` : withKeys("Events", keys),
  };
}

/** Events: the bell with the count of events newer than the last visit (the one shared `event.list` poll). */
function EventsButton() {
  const { data } = useEvents("elsewhere");
  const { seen } = useLastSeen();
  const badge = eventsBadge(unseenCount(data ?? [], seen), isMac() ? "⌘E" : "Ctrl+E");
  return (
    <Link to={pathFor("events")} title={badge.title} aria-label={badge.label} className={iconButton}>
      <Bell />
      {badge.text && (
        <span
          aria-hidden
          data-unseen={badge.text}
          className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 font-semibold text-[9.5px] text-primary-foreground tabular-nums leading-none ring-2 ring-background"
        >
          {badge.text}
        </span>
      )}
    </Link>
  );
}

/** "Waiting for Wyze…" while a change has not answered for a few seconds (`trackWrite`). */
function WaitingHint() {
  if (!useWaiting()) return null;
  return (
    <Status tone="warning" role="status" className="me-2" title="Wyze answers about 30 requests a minute; the change goes through when it can">
      {WAITING_LABEL}
    </Status>
  );
}

/** T3 Code's HistoryNavigationButton: a ghost icon button, disabled at 64% when there is nowhere to go. */
function HistoryButton({ direction }: { direction: HistoryDirection }) {
  const enabled = useCanNavigateHistory(direction);
  const label = direction === "back" ? "Go back" : "Go forward";
  const keys = useShortcutText(direction === "back" ? "nav.back" : "nav.forward");
  const Icon = direction === "back" ? ArrowLeft : ArrowRight;
  return (
    <Button
      aria-label={label}
      title={withKeys(label, keys)}
      className="no-drag size-[26px] text-muted-foreground hover:text-foreground"
      disabled={!enabled}
      onClick={() => navigateHistory(direction)}
      size="icon-sm"
      variant="ghost"
    >
      <Icon className="size-3.5" />
    </Button>
  );
}

/**
 * "Search or run a command" with the palette's keys: opens the command
 * palette (its `palette.open` handler). Below 1100px it is the icon alone,
 * so the crumbs keep their room.
 */
function SearchButton() {
  const mac = isMac();
  const keys = comboKeys(useBinding("palette.open"), mac).join(mac ? "" : " ");
  return (
    <button
      type="button"
      onClick={() => runShortcut("palette.open")}
      aria-label="Search or run a command"
      title={withKeys("Search or run a command", keys)}
      // 15px on top of the 4px gap, about 26px to the Events glyph, as Mesh UI's search.
      className="no-drag me-[15px] flex h-7 w-[250px] cursor-pointer items-center gap-2 rounded-[var(--control-radius)] border bg-card ps-2.5 pe-1.5 text-[12.5px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-[1099px]:me-1 max-[1099px]:w-7 max-[1099px]:justify-center max-[1099px]:px-0 [&_svg]:size-3.5"
    >
      <Search />
      <span className="truncate max-[1099px]:hidden">Search or run a command</span>
      {keys && <kbd className="ms-auto inline-flex h-[18px] min-w-5 items-center justify-center rounded-[5px] border border-input px-1.5 font-kbd text-[10.5px] leading-none max-[1099px]:hidden">{keys}</kbd>}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Freshness, for Refresh's tooltip

let updatedAt: number | null = null;
const updatedListeners = new Set<() => void>();
const setUpdatedAt = (at: number | null) => {
  if (updatedAt === at) return;
  updatedAt = at;
  updatedListeners.forEach((l) => l());
};

/** Reports when the view's main data was last fetched; Refresh's tooltip says "Updated 12s ago". Cleared when the view unmounts. */
export function useTopBarUpdated(at: number | null): void {
  useEffect(() => {
    setUpdatedAt(at);
    return () => setUpdatedAt(null);
  }, [at]);
}

function useUpdatedAt(): number | null {
  return useSyncExternalStore(
    (l) => (updatedListeners.add(l), () => updatedListeners.delete(l)),
    () => updatedAt,
  );
}

/** How often the view's main data updates on its own, in seconds; the camera list's interval unless a view says otherwise. */
const DEFAULT_POLL_SEC: number = POLL.cameras;
let pollEvery = DEFAULT_POLL_SEC;
const pollListeners = new Set<() => void>();
function setPollEvery(sec: number) {
  pollEvery = sec;
  for (const l of pollListeners) l();
}

/** A view whose main data polls at another interval (Events, every 30s) says so for Refresh's tooltip. */
export function useTopBarPollEvery(seconds: number): void {
  useEffect(() => {
    setPollEvery(seconds);
    return () => setPollEvery(DEFAULT_POLL_SEC);
  }, [seconds]);
}

function usePollEvery(): number {
  return useSyncExternalStore(
    (l) => (pollListeners.add(l), () => pollListeners.delete(l)),
    () => pollEvery,
  );
}

/** "Updates every minute", "Updates every 30s", "Updates every 5m". */
export const everyLine = (sec: number): string => {
  if (sec < 60) return `Updates every ${sec}s`;
  const min = Math.round(sec / 60);
  return min <= 1 ? "Updates every minute" : `Updates every ${min}m`;
};

/** The current time, ticking every `ms`, for relative times. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * Refetches every query on screen, skipping the engine cache. Clicks while it
 * runs are ignored. Its shortcut (F5 by default) does the same; main catches
 * F5 and Ctrl+R / Cmd+R so they never reload the window (lib/shortcuts.ts).
 * Never restarts live video: that is Reconnect (`stream.restart`).
 *
 * It is also the app's only "updating" cue: the icon spins while a refresh
 * runs or any background refetch (a poll, a re-read after a write) has taken
 * longer than 150 ms, so views never dim for them. With reduced motion it
 * does not spin; it turns foreground-coloured instead.
 */
function RefreshButton() {
  const { refreshing, refresh } = useRefresh();
  const updating = useUpdating();
  const busy = refreshing || updating;
  useShortcut("data.refresh", () => void refreshAll());
  const at = useUpdatedAt();
  const now = useNow(15_000);
  const shortcut = withKeys("Refresh", useShortcutText("data.refresh"));
  const every = usePollEvery();
  // Two lines (the shared tooltip keeps line breaks): the shortcut and freshness, then how often it updates on its own.
  const title = `${at === null ? shortcut : `${shortcut} · Updated ${formatRelative(new Date(at).toISOString(), now)}`}\n${everyLine(every)}`;
  return (
    <button
      type="button"
      onClick={() => void refresh()}
      disabled={refreshing}
      aria-busy={busy}
      title={busy ? "Updating..." : title}
      aria-label="Refresh"
      className={cn(iconButton, "disabled:cursor-default disabled:hover:bg-transparent")}
    >
      <RefreshCw className={cn(busy && "motion-safe:animate-spin motion-reduce:text-foreground")} />
    </button>
  );
}
