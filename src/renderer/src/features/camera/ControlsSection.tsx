/**
 * The Controls section of the Camera panel (docs/ux/pages/camera.md, Panel):
 * switch rows for Motion detection, Notifications, Status light, Flip
 * picture and Logo, Night vision as a dropdown, and Spotlight or Floodlight
 * as a switch. A row shows only when the camera has its capability. Each change
 * shows at once (optimistic) and goes back when the write fails, with a
 * toast. Turning motion detection or notifications off asks first: the
 * engine answers `needs_confirm` (`confirmWhen`) and the confirm dialog shows
 * its message. While the camera is off the section is dimmed and its
 * controls disabled, the reason in their tooltip.
 *
 * `runCameraWrite` and `useConfirm` are shared with ActionsSection.tsx.
 * `controlRows` is pure, so it is tested in node (controls.test.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { Card, Section } from "~/components/ui/card";
import { type ConfirmAsk, ConfirmDialog } from "~/components/ui/confirm";
import { trackWrite } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { toast } from "~/components/ui/toast";
import { ChoiceSelect } from "~/features/settings/parts";
import { cn } from "~/lib/utils";
import type { ExecuteResult } from "../../../../core/errors";
import type { CameraView, Capability, NightVision } from "../../../../core/model";

// ---------------------------------------------------------------------------
// Writes: confirm, optimistic state, rollback

export type WriteDeps = {
  execute: (id: string, params: Record<string, unknown>) => Promise<ExecuteResult>;
  /** Shows the confirm dialog; resolves true when the person confirms. */
  confirm: (ask: ConfirmAsk) => Promise<boolean>;
  /** A failed write: the toast. */
  failed: (failure: string, detail: string) => void;
};

export type WriteRequest = {
  id: string;
  params: Record<string, unknown>;
  /** What the confirm says, when the engine asks; its message is the engine's. */
  ask: Omit<ConfirmAsk, "message">;
  /** The toast title when the write fails. */
  failure: string;
  /** Shows the new value at once. */
  apply?: () => void;
  /** Shows the camera's own value again: on a cancelled confirm and on a failed write. */
  rollback?: () => void;
};

export type WriteOutcome = "done" | "cancelled" | "failed";

/**
 * Runs a camera write the way every panel control does: apply the new value,
 * run the command; on `needs_confirm` put the old value back while the
 * confirm shows its message, and on yes apply again and run with
 * `confirm: true`. A failure rolls back and toasts.
 */
export async function runCameraWrite(deps: WriteDeps, req: WriteRequest): Promise<WriteOutcome> {
  req.apply?.();
  let res = await deps.execute(req.id, req.params);
  if (!res.ok && res.error.code === "needs_confirm") {
    req.rollback?.();
    const ok = await deps.confirm({ ...req.ask, message: res.error.message });
    if (!ok) return "cancelled";
    req.apply?.();
    res = await deps.execute(req.id, { ...req.params, confirm: true });
  }
  if (!res.ok) {
    req.rollback?.();
    deps.failed(req.failure, res.error.message);
    return "failed";
  }
  return "done";
}

/** The confirm dialog for one section: `confirm(ask)` opens it and resolves with the answer. */
export function useConfirm(): { dialog: React.ReactNode; confirm: (ask: ConfirmAsk) => Promise<boolean> } {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const confirm = useCallback(
    (next: ConfirmAsk) =>
      new Promise<boolean>((resolve) => {
        answer.current?.(false);
        answer.current = resolve;
        setAsk(next);
      }),
    [],
  );
  const onAnswer = (ok: boolean) => {
    answer.current?.(ok);
    answer.current = null;
    setAsk(null);
  };
  return { dialog: <ConfirmDialog ask={ask} onAnswer={onAnswer} />, confirm };
}

/** The app's deps: the bridge (a slow write shows "Waiting for Wyze…", `trackWrite`), a refetch of what the command changes, and a toast. */
export function appWriteDeps(confirm: WriteDeps["confirm"]): WriteDeps {
  return {
    execute: async (id, params) => {
      const res = await trackWrite(execute(id, params));
      // Only a write that went through changes the camera; a needs_confirm or failed run leaves the last read as it is.
      if (res.ok) invalidate(affectedBy(id));
      return res;
    },
    confirm,
    failed: (failure, detail) => toast.error(failure, { detail }),
  };
}

/** Why the panel's controls are disabled, or null when they work. */
export function offReason(camera: CameraView): string | null {
  return camera.on ? null : `${camera.displayName} is off. Turn it on to change its controls.`;
}

// ---------------------------------------------------------------------------
// Rows

type Settings = CameraView["settings"];
type SwitchKey = "motionDetection" | "notifications" | "statusLight" | "flipped" | "logo" | "spotlight" | "floodlight";

export type SwitchRow = {
  kind: "switch";
  key: SwitchKey;
  title: string;
  description?: string;
  needs: Capability;
  command: string;
  /** The command's value param. */
  param: "enabled" | "flipped" | "on";
  /** The confirm when turning it off asks (`confirmWhen`). */
  offAsk?: (name: string) => Omit<ConfirmAsk, "message">;
};

export type NightVisionRow = { kind: "night_vision"; key: "nightVision"; title: string; needs: Capability; command: string };

export type ControlRow = SwitchRow | NightVisionRow;

const offAsk = (what: string, prep: string) => (name: string) => ({
  effect: "write" as const,
  offline: true,
  title: `Turn off ${what} ${prep} ${name}?`,
  confirmLabel: `Turn off ${what}`,
});

/** Every control, in panel order. */
const ROWS: ControlRow[] = [
  {
    kind: "switch",
    key: "motionDetection",
    title: "Motion detection",
    description: "Records a clip and tags motion events",
    needs: "motion_detection",
    command: "camera.motion_detection.set",
    param: "enabled",
    offAsk: offAsk("motion detection", "on"),
  },
  {
    kind: "switch",
    key: "notifications",
    title: "Notifications",
    description: "Sends alerts to your phone",
    needs: "notifications",
    command: "camera.notifications.set",
    param: "enabled",
    offAsk: offAsk("notifications", "for"),
  },
  { kind: "night_vision", key: "nightVision", title: "Night vision", needs: "night_vision", command: "camera.night_vision.set" },
  { kind: "switch", key: "statusLight", title: "Status light", needs: "status_light", command: "camera.status_light.set", param: "enabled" },
  {
    kind: "switch",
    key: "flipped",
    title: "Flip picture",
    description: "For a camera mounted upside down",
    needs: "flip",
    command: "camera.flip.set",
    param: "flipped",
  },
  {
    kind: "switch",
    key: "logo",
    title: "Logo",
    description: "The brand's logo on the picture",
    needs: "logo",
    command: "camera.logo.set",
    param: "enabled",
  },
  { kind: "switch", key: "spotlight", title: "Spotlight", needs: "spotlight", command: "camera.spotlight.set", param: "on" },
  { kind: "switch", key: "floodlight", title: "Floodlight", needs: "floodlight", command: "camera.floodlight.set", param: "on" },
];

/** The rows this camera has, in panel order. */
export function controlRows(camera: Pick<CameraView, "capabilities">): ControlRow[] {
  return ROWS.filter((r) => camera.capabilities.includes(r.needs));
}

const NIGHT_VISION: { value: NightVision; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The write a control row runs for `value`. */
export function controlWrite(camera: CameraView, row: ControlRow, value: boolean | NightVision): Omit<WriteRequest, "apply" | "rollback"> {
  const name = camera.displayName;
  const params = row.kind === "switch" ? { camera: camera.id, [row.param]: value } : { camera: camera.id, mode: value };
  const ask = row.kind === "switch" && row.offAsk ? row.offAsk(name) : { effect: "write" as const, title: `Change ${lower(row.title)} on ${name}?`, confirmLabel: "Change" };
  return { id: row.command, params, ask, failure: `Could not change ${lower(row.title)} on ${name}` };
}

// ---------------------------------------------------------------------------
// Section

export function ControlsSection({ camera }: { camera: CameraView }) {
  const rows = controlRows(camera);
  const { dialog, confirm } = useConfirm();
  // Values shown ahead of the camera while a write runs or until the next read.
  const [pending, setPending] = useState<Partial<Settings>>({});
  // Rows with a write or confirm under way: one change at a time per row.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // The same rows, read by the effect below without waiting for a render.
  const running = useRef(new Set<string>());
  const settings = camera.settings;
  useEffect(() => {
    // A fresh read is the truth for every row with nothing under way.
    setPending((p) => Object.fromEntries(Object.entries(p).filter(([key]) => running.current.has(key))));
  }, [settings]);
  if (rows.length === 0) return null;

  const reason = offReason(camera);
  const shown = { ...settings, ...pending };
  const change = (row: ControlRow, value: boolean | NightVision) => {
    if (busy.has(row.key)) return;
    running.current.add(row.key);
    setBusy((b) => new Set(b).add(row.key));
    void runCameraWrite(appWriteDeps(confirm), {
      ...controlWrite(camera, row, value),
      apply: () => setPending((p) => ({ ...p, [row.key]: value })),
      rollback: () =>
        setPending((p) => {
          const { [row.key]: _, ...rest } = p;
          return rest;
        }),
    }).finally(() => {
      running.current.delete(row.key);
      setBusy((b) => {
        const next = new Set(b);
        next.delete(row.key);
        return next;
      });
    });
  };

  return (
    <Section title="Controls">
      <Card data-slot="camera-controls" aria-disabled={reason !== null || undefined} title={reason ?? undefined} className="divide-y divide-border/50">
        {rows.map((row) => {
          const labelId = `control-${row.key}`;
          return (
            <div key={row.key} className={cn("flex min-h-[52px] items-center gap-4 px-3.5 py-2.5", reason && "opacity-50")}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span id={labelId} className="text-foreground text-sm font-medium">
                  {row.title}
                </span>
                {row.kind === "switch" && row.description && <span className="text-muted-foreground text-xs">{row.description}</span>}
              </div>
              {row.kind === "switch" ? (
                <Switch
                  aria-labelledby={labelId}
                  checked={shown[row.key]}
                  disabled={reason !== null || busy.has(row.key)}
                  title={reason}
                  onCheckedChange={(next) => change(row, next)}
                />
              ) : (
                <ChoiceSelect
                  aria-label={`${row.title} for ${camera.displayName}`}
                  className="w-24"
                  value={shown.nightVision}
                  options={NIGHT_VISION}
                  disabled={reason !== null || busy.has(row.key)}
                  onValueChange={(v) => v !== shown.nightVision && change(row, v)}
                />
              )}
            </div>
          );
        })}
      </Card>
      {dialog}
    </Section>
  );
}
