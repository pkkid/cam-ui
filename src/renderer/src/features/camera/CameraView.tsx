/**
 * Camera (`#/camera/:id`, docs/ux/pages/camera.md, mockup 02-camera): one
 * camera, large. Full window width: the video on the left and a 340px panel
 * on the right, the panel under the video below 1100px (the view then
 * scrolls). Reads `camera.list` (every 60s) with `camera.get` for
 * unlisted references, `stream.status` for the camera (every 2s), and
 * `app.settings.get` (its saved quality).
 *
 * Snapshot uses the wall's `takeSnapshot` (M4.4). Pan models get the Pan
 * and tilt section, the arrow keys and a drag on the video (usePtz.ts)
 * while the camera plays.
 *
 * Topbar: the crumbs end in the camera switcher (CameraSwitcher.tsx), the
 * subtitle says what plays or the state, and Prev and Next (`[` and `]`)
 * step through the wall's cameras.
 *
 * Under the control bar, the today strip (TodayStrip.tsx, M5.7) for a
 * camera with events. Motion comes from the camera's latest motion or person
 * event, from the shared `event.list` query (`useEvents`), as on the wall.
 *
 * SettingsShell owns section navigation. It never changes the player key.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Link, navigate, pathFor } from "~/app/router";
import { routeById, type PageProps } from "~/app/routes";
import { affectedBy, execute, invalidate, useCommands, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { trackWrite, withMissingDetails } from "~/components/ui/status";
import { toast } from "~/components/ui/toast";
import { TopBarSubtitle, TopBarTitle, TopBarTools, useTopBarUpdated } from "~/features/shell/TopBar";
import { lookWithEvents, retryingLook, type TileLook } from "~/features/wall/cameraState";
import { Playback, PlaybackContext } from "~/features/wall/playback";
import { takeSnapshot } from "~/features/wall/useSnapshot";
import { useEvents } from "~/lib/events";
import { cn } from "~/lib/utils";
import type { AppSettings, CameraView as Camera, EventView, Quality, StreamStatus } from "../../../../core/model";
import { CameraSwitcher, stepCamera } from "./CameraSwitcher";
import { cameraSubtitle } from "./ControlBar";
import { PtzCrosshair, PtzSection } from "./PtzSection";
import { STRIP_SPACE, TodayStrip } from "./TodayStrip";
import { SettingsShell } from "./settings";
import { usePtz } from "./usePtz";
import { VideoPane } from "./VideoPane";

/** The current time, ticking every `ms`, for Motion and "Turned off 2h ago". */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Runs a write and refetches what it changes. Errors become a toast; a slow one shows "Waiting for Wyze…" (`trackWrite`). */
async function write(id: string, params: Record<string, unknown>, failure: string): Promise<boolean> {
  const res = await trackWrite(execute(id, params));
  invalidate(affectedBy(id));
  if (!res.ok) toast.error(failure, { detail: res.error.message });
  return res.ok;
}

/** The tile's look with Motion from events, and "Missing connection details" on the chip and subtitle where the picture says it. */
const viewLook = (camera: Camera, stream: StreamStatus | undefined, events: readonly EventView[], now: number): TileLook =>
  withMissingDetails(lookWithEvents(camera, stream, events, now));

/** The control bar's height plus the gap above it (VideoPane's BAR_SPACE). */
const BAR_SPACE = 42;

/** No events yet: one shared empty list, so memos keep. */
const NO_EVENTS: EventView[] = [];

/** Anything open over the view (a dialog, popover, menu or list) keeps `[` and `]` for itself. */
const OVERLAY = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';
const inField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** `[` and `]` with no modifier, outside fields and overlays: -1 or 1, else null. */
export function stepKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): -1 | 1 | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  return e.key === "[" ? -1 : e.key === "]" ? 1 : null;
}

export function CameraView({ params }: PageProps) {
  const ref = params.id ?? "";
  // A wall entry already contains the full CameraView. Reuse it while a
  // background account refresh is slow or unavailable. Names still resolve
  // through camera.get when a route does not contain a listed ID.
  const list = useQuery<Camera[]>("camera.list", undefined, { poll: true });
  const listed = list.data?.find(c => c.id === ref);
  const got = useQuery<Camera>("camera.get", { camera: ref }, { poll: true, enabled: !listed && ref !== "" });
  const camera = listed ?? got.data;
  const source = listed ? list : got;
  const id = camera?.id;
  const playback = useMemo(() => new Playback(), [id]);
  const streams = useQuery<StreamStatus[]>("stream.status", { camera: id }, { poll: true, enabled: id !== undefined });
  const settings = useQuery<AppSettings>("app.settings.get");
  const commands = useCommands();
  const now = useNow(5000);
  const events = useEvents("elsewhere").data ?? NO_EVENTS;
  const [retrying, setRetrying] = useState(false);
  const [connected, setConnected] = useState<TileLook | null>(null);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const videoColumn = useRef<HTMLDivElement>(null);
  useTopBarUpdated(source.fetchedAt);

  const cameras = list.data ?? (camera ? [camera] : []);
  const stream = streams.data?.find((s) => s.camera === id);
  const has = (cmd: string) => commands?.some((c) => c.id === cmd) === true;
  const canPan = camera?.capabilities.includes("ptz") === true && has("camera.ptz.move");
  const ptzLive = camera !== undefined && viewLook(camera, stream, events, now).state === "live";
  const ptz = usePtz({ id: id ?? "", displayName: camera?.displayName ?? "" }, canPan && ptzLive, videoColumn);

  const step = useCallback(
    (dir: -1 | 1) => {
      if (!id) return;
      const to = stepCamera(cameras, id, dir);
      if (to) navigate(pathFor("camera", { id: to.id }));
    },
    [cameras, id],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dir = stepKey(e);
      if (dir === null || e.defaultPrevented || inField(e.target) || document.querySelector(OVERLAY)) return;
      e.preventDefault();
      step(dir);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  if (got.error && !camera) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-7 text-center text-[13px] text-muted-foreground">
        <span>Could not open this camera: {got.error.message}</span>
        <Button variant="outline" size="tool" disabled={got.loading} onClick={() => void got.refetch({ fresh: true })}>Retry</Button>
        <Button variant="outline" size="tool" render={<Link to={routeById("wall").path} />}>
          Back to Cameras
        </Button>
      </div>
    );
  }
  if (!camera) return <div className="flex-1" />;

  const viewed = viewLook(camera, stream, events, now);
  // Retry shows Connecting at once, before the stream server says so.
  const look = retrying ? retryingLook(viewed, camera.displayName) : viewed;
  const shown = connected && connected.state === look.state ? connected : look;
  const prev = stepCamera(cameras, camera.id, -1);
  const next = stepCamera(cameras, camera.id, 1);
  const savedQuality = settings.data?.cameras[camera.id]?.quality;
  const strip = camera.capabilities.includes("events");

  // Retry is `stream.restart`: the engine looks the camera up again and redials.
  const retry = async () => {
    setRetrying(true);
    await write("stream.restart", { camera: camera.id }, `Could not reconnect ${camera.displayName}`);
    await Promise.all([source.refetch({ fresh: true }), streams.refetch()]);
    setRetrying(false);
  };
  const turnOn: { run?: () => void; title: string } = !camera.capabilities.includes("power")
    ? { title: "This camera cannot be turned on from Cam UI" }
    : { run: () => void write("camera.on", { camera: camera.id }, `Could not turn on ${camera.displayName}`), title: `Turn on ${camera.displayName}` };
  const setQuality = async (q: Quality) => {
    await write("stream.quality.set", { camera: camera.id, quality: q }, `Could not change the quality of ${camera.displayName}`);
    // The saved quality lives in app.settings.get, which a stream write's own areas do not cover.
    invalidate(["app.settings.get"]);
  };
  const snapshot = camera.capabilities.includes("snapshot") ? { run: () => void takeSnapshot(camera), title: `Snapshot of ${camera.displayName}` } : null;

  return (
    <div data-camera-view className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-1 min-[1100px]:overflow-hidden">
      <TopBarTitle>
        <CameraSwitcher camera={camera} cameras={cameras} onPick={(to) => navigate(pathFor("camera", { id: to }))} />
      </TopBarTitle>
      <TopBarSubtitle>{cameraSubtitle(shown, stream)}</TopBarSubtitle>
      {/* Below 1100px the topbar is tight: Prev and Next drop their words so the crumbs keep room. */}
      <TopBarTools>
        <Button variant="outline" size="tool" disabled={!prev} title={prev ? `Previous camera: ${prev.displayName} ([)` : "Previous camera ([)"} onClick={() => step(-1)}>
          <ChevronLeft />
          <span className="max-[1099px]:sr-only">Prev</span>
        </Button>
        <Button variant="outline" size="tool" disabled={!next} title={next ? `Next camera: ${next.displayName} (])` : "Next camera (])"} onClick={() => step(1)}>
          <span className="max-[1099px]:sr-only">Next</span>
          <ChevronRight />
        </Button>
      </TopBarTools>

      <PlaybackContext value={playback}>
        <div className="flex flex-col gap-5 min-[1100px]:grid min-[1100px]:min-h-0 min-[1100px]:flex-1 min-[1100px]:grid-cols-[minmax(0,1fr)_340px] min-[1100px]:grid-rows-[minmax(0,1fr)]">
          <div ref={videoColumn} data-slot="camera-video-column" className="relative min-w-0 min-[1100px]:min-h-0 min-[1100px]:[container-type:size]">
            {/* With the strip, the player sizes to the column less the strip (its own size container, no taller than the video needs), and the strip matches the video's width. */}
            <div className="flex flex-col min-[1100px]:h-full">
              <div
                className={cn(strip && "min-[1100px]:h-[min(calc(100%-var(--strip-space)),calc(100cqw*9/16+var(--bar-space)))] min-[1100px]:[container-type:size]")}
                style={{ "--strip-space": `${STRIP_SPACE}px`, "--bar-space": `${BAR_SPACE}px` } as React.CSSProperties}
              >
                <VideoPane
                  key={camera.id}
                  camera={camera}
                  stream={stream}
                  look={look}
                  savedQuality={savedQuality}
                  onQuality={(q) => void setQuality(q)}
                  onRetry={() => void retry()}
                  retrying={retrying}
                  onTurnOn={turnOn.run}
                  turnOnTitle={turnOn.title}
                  snapshot={snapshot}
                  onLook={setConnected}
                  overlayRef={setOverlay}
                />
              </div>
              {strip && (
                <TodayStrip
                  key={`today-${camera.id}`}
                  camera={camera}
                  now={now}
                  className="mx-auto w-full pt-3 min-[1100px]:h-[var(--strip-space)] min-[1100px]:w-[min(100cqw,calc((100cqh-var(--strip-space)-var(--bar-space))*16/9))]"
                  style={{ "--strip-space": `${STRIP_SPACE}px`, "--bar-space": `${BAR_SPACE}px` } as React.CSSProperties}
                />
              )}
            </div>
            <PtzCrosshair drag={ptz.drag} />
          </div>

          <SettingsShell
            key={camera.id}
            camera={camera}
            stream={stream}
            overlay={overlay}
            failed={!!source.error}
            loading={source.loading}
            retry={() => void source.refetch({ fresh: true })}
            pan={canPan && <PtzSection {...ptz} disabledReason={ptzLive ? null : `${camera.displayName} is not playing`} />}
          />
        </div>
      </PlaybackContext>
    </div>
  );
}
