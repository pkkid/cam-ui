/**
 * The Actions section of the Camera panel (docs/ux/pages/camera.md, Panel),
 * last and apart from the rest: Sound siren… (cameras with a siren),
 * Restart camera… and Turn off camera…, each a neutral outline button with
 * its yellow "Disruptive" label (design-system.md, Confirmation). Each runs
 * as the palette and the wall's tile menu run commands (`performRun`): the
 * engine answers `needs_confirm`, the yellow confirm shows its message, and
 * a progress toast turns into the outcome. After the siren sounds, its row
 * offers Stop siren (a plain write) until it stops by itself. While the
 * camera is off the actions are disabled with the reason; Turn on camera is
 * in the video box. `actionRows` is pure, so it is tested in node
 * (controls.test.ts).
 */
import { Power, RotateCcw, Siren, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { toast } from "~/components/ui/toast";
import { performRun, type RunRequest } from "~/features/palette/search";
import { restartRequest } from "~/features/wall/TileMenu";
import type { CameraView, Capability } from "../../../../core/model";
import { offReason, useConfirm } from "./ControlsSection";

/** How long the siren sounds by itself (camera.siren.start), so Stop siren shows that long. */
export const SIREN_MS = 30_000;

export type ActionRow = {
  key: "siren" | "restart" | "off";
  label: string;
  icon: LucideIcon;
  needs: Capability;
  request: RunRequest;
};

/** The actions this camera has, in panel order. */
export function actionRows(camera: CameraView): ActionRow[] {
  const name = camera.displayName;
  const params = { camera: camera.id };
  const rows: ActionRow[] = [
    {
      key: "siren",
      label: "Sound siren…",
      icon: Siren,
      needs: "siren",
      request: {
        id: "camera.siren.start",
        effect: "disruptive",
        params,
        success: `Requested siren on ${name}`,
        failure: `Couldn't sound the siren on ${name}`,
        confirm: { title: `Sound siren on ${name}?`, confirmLabel: "Sound siren" },
      },
    },
    // The same request as the wall's tile menu, so both read alike.
    { key: "restart", label: "Restart camera…", icon: RotateCcw, needs: "restart", request: { ...restartRequest(camera), success: `Requested restart of ${name}` } },
    {
      key: "off",
      label: "Turn off camera…",
      icon: Power,
      needs: "power",
      request: {
        id: "camera.off",
        effect: "disruptive",
        params,
        success: `Requested power off for ${name}`,
        progress: `Turning off ${name}`,
        failure: `Couldn't turn off ${name}`,
        confirm: { title: `Turn off ${name}?`, confirmLabel: "Turn off camera" },
      },
    },
  ];
  return rows.filter((r) => camera.capabilities.includes(r.needs));
}

/** Stop siren: a plain write, no confirm. */
export function stopSirenRequest(camera: CameraView): RunRequest {
  const name = camera.displayName;
  return {
    id: "camera.siren.stop",
    effect: "write",
    params: { camera: camera.id },
    success: `Requested siren stop on ${name}`,
    failure: `Couldn't stop the siren on ${name}`,
    confirm: { title: `Stop the siren on ${name}?`, confirmLabel: "Stop siren" },
  };
}

export function ActionsSection({ camera }: { camera: CameraView }) {
  const rows = actionRows(camera);
  const { dialog, confirm } = useConfirm();
  const [running, setRunning] = useState(false);
  const [sirenUntil, setSirenUntil] = useState<number | null>(null);
  useEffect(() => {
    if (sirenUntil === null) return;
    const t = setTimeout(() => setSirenUntil(null), Math.max(0, sirenUntil - Date.now()));
    return () => clearTimeout(t);
  }, [sirenUntil]);
  // A camera that turns off stops its siren.
  useEffect(() => {
    if (!camera.on) setSirenUntil(null);
  }, [camera.on]);
  if (rows.length === 0) return null;

  const reason = offReason(camera);
  const run = async (req: RunRequest, after?: () => void) => {
    setRunning(true);
    const res = await performRun(req, { execute: (id, params) => execute(id, params), ask: confirm, notify: toast });
    setRunning(false);
    if (res) invalidate(affectedBy(req.id));
    if (res?.ok) after?.();
  };

  return (
    // Apart from the rest: at the foot of the panel when it has room.
    <Section title="Actions" className="min-[1100px]:mt-auto">
      <Card data-slot="camera-actions" className="divide-y divide-border/50">
        {rows.map((row) => {
          const Icon = row.icon;
          const sounding = row.key === "siren" && sirenUntil !== null;
          return (
            <div key={row.key} className="flex items-center gap-3 px-3.5 py-2.5">
              {sounding ? (
                <Button variant="outline" size="sm" disabled={running} onClick={() => void run(stopSirenRequest(camera), () => setSirenUntil(null))}>
                  <Icon />
                  Stop siren
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={reason !== null || running}
                  title={reason ?? undefined}
                  onClick={() => void run(row.request, row.key === "siren" ? () => setSirenUntil(Date.now() + SIREN_MS) : undefined)}
                >
                  <Icon />
                  {row.label}
                </Button>
              )}
              {!sounding && <span className="ms-auto text-warning-foreground text-xs">Disruptive</span>}
            </div>
          );
        })}
      </Card>
      {dialog}
    </Section>
  );
}
