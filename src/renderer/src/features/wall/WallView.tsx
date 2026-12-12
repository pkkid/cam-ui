/**
 * The wall (`#/`, docs/ux/pages/wall.md, mockup 01-wall): every camera on
 * one screen, using the whole window. Reads `camera.list` (wall order,
 * every 60s), `stream.status` (every 2s, for states and the stream badge)
 * and `app.settings.get` (the groups). The group and the layout per group
 * are view state in localStorage; the order, hiding and groups are
 * `app.cameras.order` and `app.cameras.set`, as in Settings.
 *
 * With no camera account signed in (`auth.status`), the wall is the
 * no-account state instead (shell/NoBrandYet.tsx): no grid, no tools.
 *
 * In full screen (F11) the topbar slides away after 3s without pointer
 * movement and the grid takes the freed height (`data-kiosk` on the root,
 * styled in index.css); moving the pointer brings it back.
 */
import { useEffect, useMemo, useState } from "react";

import { navigate, pathFor } from "~/app/router";
import type { PageProps } from "~/app/routes";
import { affectedBy, execute, invalidate, useCommands, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm";
import { toast } from "~/components/ui/toast";
import { ACCOUNTS_SECTION, NoAccountWall, needsAccount } from "~/features/shell/NoBrandYet";
import { TopBarSubtitle, TopBarTools, useTopBarUpdated } from "~/features/shell/TopBar";
import { performRun, type RunAsk } from "~/features/palette/search";
import type { AppSettings, AuthStatus, CameraView, StreamStatus } from "../../../../core/model";
import { CameraTile } from "./CameraTile";
import { retryingLook, stateOf, tileLook, wallSubtitle } from "./cameraState";
import { ALL_GROUPS, currentGroup, type LayoutId, swapWrites } from "./layout";
import { restartRequest, TileMenu, tileActions } from "./TileMenu";
import { takeSnapshot } from "./useSnapshot";
import { layoutOf, useWallPrefs } from "./useWallPrefs";
import { WallGrid } from "./WallGrid";
import { WallTools } from "./WallTools";

/** The current time, ticking every `ms`, for Motion and "Last seen 2h ago". */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Full screen kiosk: hides the topbar after 3s without pointer movement while the document is full screen. */
const KIOSK_IDLE_MS = 3000;
function useKioskTopbar(): void {
  useEffect(() => {
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      clearTimeout(timer);
      delete root.dataset.kiosk;
      if (document.fullscreenElement) timer = setTimeout(() => (root.dataset.kiosk = "idle"), KIOSK_IDLE_MS);
    };
    document.addEventListener("fullscreenchange", wake);
    window.addEventListener("pointermove", wake, { passive: true });
    wake();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("fullscreenchange", wake);
      window.removeEventListener("pointermove", wake);
      delete root.dataset.kiosk;
    };
  }, []);
}

/** Runs a write and refetches what it changes. Errors become a toast. Returns whether it worked. */
async function write(id: string, params: Record<string, unknown>, failure: string): Promise<boolean> {
  const res = await execute(id, params);
  invalidate(affectedBy(id));
  if (!res.ok) toast.error(failure, { detail: res.error.message });
  return res.ok;
}

export function WallView(_props: PageProps) {
  const auth = useQuery<AuthStatus>("auth.status");
  // Wait for the first answer, so a window with no account does not flash "No cameras on this account".
  if (!auth.data && !auth.error) return <div className="flex-1" />;
  if (auth.data && needsAccount(auth.data)) return <NoAccountWall auth={auth.data} onOpenSettings={() => navigate(pathFor("settings", { section: ACCOUNTS_SECTION }))} />;
  return <Wall />;
}

function Wall() {
  const list = useQuery<CameraView[]>("camera.list", undefined, { poll: true });
  const streams = useQuery<StreamStatus[]>("stream.status", undefined, { poll: true });
  // Polled: the CLI or an agent may change the groups meanwhile.
  const settings = useQuery<AppSettings>("app.settings.get", undefined, { poll: true });
  const commands = useCommands();
  const { prefs, setPrefs, settings: wall } = useWallPrefs();
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  // The one tile with sound, or none (every tile starts muted).
  const [unmuted, setUnmuted] = useState<string | null>(null);
  // Bumped per camera by Reconnect, so its tile connects afresh.
  const [epochs, setEpochs] = useState<Readonly<Record<string, number>>>({});
  // The open confirm (Restart camera…) and how to answer it.
  const [ask, setAsk] = useState<{ ask: RunAsk; answer: (ok: boolean) => void } | null>(null);
  const now = useNow(5000);
  useTopBarUpdated(list.fetchedAt);
  useKioskTopbar();

  const all = list.data ?? [];
  const onWall = useMemo(() => all.filter((c) => !c.hidden), [all]);
  const groupNames = settings.data?.groups ?? [...new Set(all.flatMap((c) => (c.group ? [c.group] : [])))];
  const group = currentGroup(prefs, groupNames);
  const shown = group === null ? onWall : onWall.filter((c) => c.group === group);
  const layout = layoutOf(prefs, wall, group);
  const streamById = useMemo(() => new Map((streams.data ?? []).map((s) => [s.camera, s])), [streams.data]);
  const has = (id: string) => commands?.some((c) => c.id === id) === true;

  const setGroup = (g: string | null) => setPrefs({ ...prefs, group: g });
  const setLayout = (l: LayoutId) => setPrefs({ ...prefs, layouts: { ...prefs.layouts, [group ?? ALL_GROUPS]: l } });
  const editGroups = () => navigate(pathFor("settings", { section: "cameras" }));
  const open = (c: CameraView) => navigate(pathFor("camera", { id: c.id }));

  // Retry is `stream.restart`: the engine looks the camera up again and redials. Connecting shows at once (`retryingLook`).
  const retry = async (c: CameraView) => {
    setRetrying((s) => new Set(s).add(c.id));
    if (await write("stream.restart", { camera: c.id }, `Could not reconnect ${c.displayName}`)) setEpochs((e) => ({ ...e, [c.id]: (e[c.id] ?? 0) + 1 }));
    await Promise.all([list.refetch({ fresh: true }), streams.refetch({ fresh: true })]);
    setRetrying((s) => {
      const next = new Set(s);
      next.delete(c.id);
      return next;
    });
  };

  const hide = async (c: CameraView) => {
    if (await write("app.cameras.set", { camera: c.id, hidden: true }, `Could not hide ${c.displayName}`)) {
      toast.success(`Hid ${c.displayName} from the wall`, { action: { label: "Undo", run: () => write("app.cameras.set", { camera: c.id, hidden: false }, `Could not show ${c.displayName}`) } });
    }
  };

  const moveToGroup = (c: CameraView, g: string | null) => {
    if (c.group === g) return;
    void write("app.cameras.set", { camera: c.id, group: g }, `Could not move ${c.displayName}`);
  };

  // Drag a tile onto another to swap them: every camera gets its new position (hidden ones keep theirs).
  const swap = async (fromId: string, toId: string) => {
    const writes = swapWrites(all, fromId, toId);
    if (!writes.length) return;
    const res = await execute("app.cameras.order", { positions: writes });
    if (!res.ok) toast.error("Could not change the wall order", { detail: res.error.message });
    invalidate(["app.settings.get", "camera."]);
  };

  const turnOn = (c: CameraView) => void write("camera.on", { camera: c.id }, `Could not turn on ${c.displayName}`);
  const restart = async (c: CameraView) => {
    const res = await performRun(restartRequest(c), {
      execute: (id, params) => execute(id, params),
      ask: (a) => new Promise<boolean>((resolve) => setAsk({ ask: a, answer: resolve })),
      notify: toast,
    });
    if (res) invalidate(affectedBy("camera.restart"));
  };
  const reconnectBlocked = has("stream.restart") ? null : "Reconnect is not available";

  const reconnect = async (c: CameraView) => {
    await write("stream.restart", { camera: c.id }, `Could not reconnect ${c.displayName}`);
    setEpochs((e) => ({ ...e, [c.id]: (e[c.id] ?? 0) + 1 }));
  };
  const toggleMute = (c: CameraView) => setUnmuted((u) => (u === c.id ? null : c.id));

  const groupCounts = groupNames.map((name) => ({ name, count: onWall.filter((c) => c.group === name).length }));
  const subtitle = list.data ? wallSubtitle(shown.map((c) => stateOf(c, streamById.get(c.id))), onWall.length, group) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-1">
      {subtitle && <TopBarSubtitle>{subtitle}</TopBarSubtitle>}
      {list.data && (
        <TopBarTools>
          <WallTools groups={groupCounts} total={onWall.length} group={group} onGroup={setGroup} onEditGroups={editGroups} layout={layout} onLayout={setLayout} />
        </TopBarTools>
      )}

      {list.error && !list.data ? (
        <WallMessage>
          <span>Could not load the cameras: {list.error.message}</span>
          <Button variant="outline" size="tool" onClick={() => void list.refetch({ fresh: true })}>
            Retry
          </Button>
        </WallMessage>
      ) : list.data && all.length === 0 ? (
        <WallMessage>No cameras on this account yet. Add one in the Wyze app, then press Refresh.</WallMessage>
      ) : list.data && shown.length === 0 ? (
        <WallMessage>{group === null ? "Every camera is hidden from the wall. Show them again in Settings, Cameras." : `No cameras in ${group} yet.`}</WallMessage>
      ) : (
        <WallGrid
          onSwap={(from, to) => void swap(from, to)}
          layout={layout}
          count={shown.length}
          renderTile={(i, size) => {
            const c = shown[i] as CameraView;
            const stream = streamById.get(c.id);
            const actions = tileActions(stream?.state === "live" && !c.online ? { ...c, online: true } : c, has);
            const shownLook = tileLook(c, stream, now);
            const look = retrying.has(c.id) ? retryingLook(shownLook, c.displayName) : shownLook;
            return (
              <TileMenu
                key={c.id}
                camera={c}
                groups={groupNames}
                onOpen={() => open(c)}
                onHide={() => void hide(c)}
                onMoveToGroup={(g) => moveToGroup(c, g)}
                onEditGroups={editGroups}
                actions={actions}
                onSnapshot={() => void takeSnapshot(c)}
                onRestart={() => void restart(c)}
                reconnectBlocked={reconnectBlocked}
                onReconnect={reconnectBlocked === null ? () => void reconnect(c) : undefined}
                muted={unmuted !== c.id}
                onToggleMute={look.picture === "live" ? () => toggleMute(c) : undefined}
              >
                <CameraTile
                  camera={c}
                  stream={stream}
                  look={look}
                  width={size.width}
                  height={size.height}
                  fill={size.fill}
                  style={size.style}
                  onOpen={() => open(c)}
                  onRetry={() => void retry(c)}
                  retrying={retrying.has(c.id)}
                  onTurnOn={actions.turnOn.blocked === null ? () => turnOn(c) : undefined}
                  turnOnTitle={actions.turnOn.blocked ?? `Turn on ${c.displayName}`}
                  wall={wall}
                  savedQuality={settings.data?.cameras[c.id]?.quality}
                  muted={unmuted !== c.id}
                  onToggleMute={() => toggleMute(c)}
                  epoch={epochs[c.id] ?? 0}
                  actions={actions}
                  onSnapshot={() => void takeSnapshot(c)}
                />
              </TileMenu>
            );
          }}
        />
      )}
      <ConfirmDialog
        ask={ask?.ask ?? null}
        onAnswer={(ok) => {
          ask?.answer(ok);
          setAsk(null);
        }}
      />
    </div>
  );
}

/** One centred muted sentence where the grid would be (docs/ux/overview.md, Loading, empty and error). */
function WallMessage({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-3 px-7 text-center text-[13px] text-muted-foreground">{children}</div>;
}
