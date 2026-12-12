import { ChevronLeft } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { usePageNavigation } from "~/app/router";
import { Button } from "~/components/ui/button";
import { Card, Empty } from "~/components/ui/card";
import { ActionsSection } from "../ActionsSection";
import { ControlsSection, controlRows, useConfirm } from "../ControlsSection";
import { DetailsSection } from "../DetailsSection";
import { DirtyEditors, leaveSettings } from "./drafts";
import { Overview } from "./Overview";
import { QuickControls, useQuickControls } from "./QuickControls";
import { UnavailableRow } from "./Rows";
import { cameraCategories, type Destination, type SettingsPageProps } from "./search";

type Props = Omit<SettingsPageProps, "link"> & {
  pan: ReactNode;
  failed: boolean;
  loading: boolean;
  retry: () => void;
};

type ReturnPoint = {
  id: Destination | null;
  focus: HTMLElement | null;
  panelTop: number;
  viewTop: number;
};

export function SettingsShell({ camera, stream, overlay, pan, failed, loading, retry }: Props) {
  const panel = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<Destination | null>(null);
  const history = useRef<ReturnPoint[]>([]);
  const restoring = useRef<ReturnPoint | null>(null);
  const [editors] = useState(() => new Set<symbol>());
  const { confirm, dialog } = useConfirm();
  const switches = useQuickControls(camera, confirm);
  const categories = cameraCategories(camera, !!pan).filter(group => {
    if (group.Page) return true;
    if (group.id === "alerts") return !switches.notifications.hidden;
    if (group.id === "detection") return !switches.motionDetection.hidden;
    return true;
  });
  const active = categories.find(group => group.id === current);
  const Page = active?.Page;
  const overview = current === null && !query.trim();
  const device = overview || active?.id === "device";
  const quick = controlRows(camera).filter(row =>
    row.key === "nightVision" || row.key === "spotlight" || row.key === "floodlight" ||
    ((row.key === "motionDetection" || row.key === "notifications") && !switches[row.key].hidden));

  // All exits go through the same guard, including the topbar and camera shortcuts.
  const leave = useCallback((proceed: () => void) => {
    void leaveSettings(editors.size > 0, camera.displayName, confirm, proceed);
  }, [camera.displayName, editors, confirm]);
  const back = useCallback(() => leave(() => {
    const point = history.current.pop();
    if (!point) return;
    restoring.current = point;
    setCurrent(point.id);
  }), [leave]);
  usePageNavigation({ back: current ? back : undefined, leave });

  const open = (id: Destination) => {
    if (current === id || !panel.current) return;
    const point: ReturnPoint = {
      id: current,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      panelTop: panel.current.scrollTop,
      viewTop: panel.current.closest("[data-camera-view]")?.scrollTop ?? 0,
    };
    leave(() => {
      history.current.push(point);
      setCurrent(id);
    });
  };

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const view = el.closest<HTMLElement>("[data-camera-view]");
    const point = restoring.current;
    if (point) {
      restoring.current = null;
      const fallback = backButton.current ?? el.querySelector<HTMLElement>("input[type=search]");
      (point.focus?.isConnected ? point.focus : fallback)?.focus({ preventScroll: true });
      el.scrollTop = point.panelTop;
      if (view) view.scrollTop = point.viewTop;
    } else if (current) {
      el.scrollTop = 0;
      backButton.current?.focus({ preventScroll: true });
      // On a narrow window the view scrolls instead of the panel.
      if (view && view.scrollHeight > view.clientHeight) {
        view.scrollTop += el.getBoundingClientRect().top - view.getBoundingClientRect().top;
      }
    }
  }, [current]);

  return (
    <aside ref={panel} data-slot="camera-panel" aria-label="Camera panel"
      className="flex min-w-0 flex-col gap-6 pb-6 max-[1099px]:min-h-[calc(100dvh-60px)] min-[1100px]:overflow-y-auto min-[1100px]:pe-0.5">
      <div hidden={current !== null}>
        <Overview categories={categories} query={query} setQuery={setQuery} open={open} />
      </div>
      {current && (
        <Button ref={backButton} variant="ghost-muted" size="tool" className="self-start" onClick={back}>
          <ChevronLeft /> Back to {categories.find(group => group.id === history.current.at(-1)?.id)?.title ?? "Camera settings"}
        </Button>
      )}
      {current && !active && <Card><Empty role="status">These settings are no longer available on this camera.</Empty></Card>}
      {failed && <Card><UnavailableRow title="Camera settings" retry={retry} loading={loading} /></Card>}
      <QuickControls value={switches}>
        <ControlsSection camera={camera} title={active?.title ?? "Quick controls"} retry={retry} loading={loading}
          rows={overview ? quick : active?.controls ?? []} />
        {(overview || active?.id === "pan") && pan}
        <DirtyEditors value={editors}>
          {Page && <Page key={current} camera={camera} stream={stream} overlay={overlay}
            link={id => categories.some(group => group.id === id) && id !== current ? () => open(id) : undefined} />}
        </DirtyEditors>
      </QuickControls>
      {overview && <DetailsSection camera={camera} stream={stream} />}
      {/* Keep the siren countdown and pending actions across category changes. */}
      <div className={device ? "contents" : "hidden"}>
        <ActionsSection camera={camera} />
      </div>
      {dialog}
    </aside>
  );
}
