/** Overview and detail controls share one mounted panel. The typed switches
 * keep their verified values and drafts in the camera-scoped shell. */
import { useCallback, useEffect, useRef, useState } from "react";

import { Card, Section } from "~/components/ui/card";
import { type ConfirmAsk, ConfirmDialog } from "~/components/ui/confirm";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import { QuickSwitch } from "./settings/QuickControls";
import { SettingRow, UnavailableRow } from "./settings/Rows";
import { appWriteDeps, runCameraWrite, type WriteRequest } from "./settings/useCameraWrite";
import type { CameraView, Capability, NightVision } from "../../../../core/model";

/** The confirm dialog for one section: `confirm(ask)` opens it and resolves with the answer. */
export function useConfirm(): { dialog: React.ReactNode; confirm: (ask: ConfirmAsk) => Promise<boolean> } {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  useEffect(() => () => answer.current?.(false), []);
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

/** Why the panel's controls are disabled, or null when they work. */
export function offReason(camera: CameraView): string | null {
  return camera.on ? null : `${camera.displayName} is off. Turn it on to change its controls.`;
}

// ---------------------------------------------------------------------------
// Rows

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
    description: "Detects motion and records motion events",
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
export function controlRows(camera: Pick<CameraView, "capabilities" | "settings">): ControlRow[] {
  return ROWS.filter((r) => camera.capabilities.includes(r.needs) ||
    // A shared camera may report the value without granting write access.
    ((r.key === "notifications" || r.key === "motionDetection") && camera.settings[r.key] !== null));
}

const NIGHT_VISION: { value: NightVision; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The write a control row runs for `value`. */
export function controlWrite(camera: CameraView, row: ControlRow, value: boolean | NightVision): WriteRequest {
  const name = camera.displayName;
  const params = row.kind === "switch" ? { camera: camera.id, [row.param]: value } : { camera: camera.id, mode: value };
  const ask = row.kind === "switch" && row.offAsk ? row.offAsk(name) : { effect: "write" as const, title: `Change ${lower(row.title)} on ${name}?`, confirmLabel: "Change" };
  return { id: row.command, params, ask, failure: `Could not change ${lower(row.title)} on ${name}` };
}

// ---------------------------------------------------------------------------
// Section

export function ControlsSection({ camera, rows = controlRows(camera), title = "Controls", retry, loading }: {
  camera: CameraView;
  rows?: ControlRow[];
  title?: string;
  retry?: () => void;
  loading?: boolean;
}) {
  const { dialog, confirm } = useConfirm();
  // Rows with a write or confirm under way: one change at a time per row.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const running = useRef(new Set<string>());
  if (rows.length === 0) return null;

  const reason = offReason(camera);
  const shown = camera.settings;
  const change = (row: ControlRow, value: boolean | NightVision) => {
    if (running.current.has(row.key)) return;
    running.current.add(row.key);
    setBusy((b) => new Set(b).add(row.key));
    void runCameraWrite(appWriteDeps(confirm), controlWrite(camera, row, value)).finally(() => {
      running.current.delete(row.key);
      setBusy((b) => {
        const next = new Set(b);
        next.delete(row.key);
        return next;
      });
    });
  };

  return (
    <Section title={title}>
      <Card data-slot="camera-controls" aria-disabled={reason !== null || undefined} title={reason ?? undefined} className="divide-y divide-border/50">
        {rows.map((row) => {
          if (row.key === "notifications" || row.key === "motionDetection") {
            return <QuickSwitch key={row.key} name={row.key} row={row} reason={reason}
              request={next => controlWrite(camera, row, next)} />;
          }
          const labelId = `control-${row.key}`;
          if (retry && shown[row.key] == null && !reason) {
            return <UnavailableRow key={row.key} title={row.title} retry={retry} loading={loading} />;
          }
          return (
            <SettingRow key={row.key} title={row.title} labelId={labelId} dim={!!reason}
              description={busy.has(row.key) ? <span role="status">Saving…</span> : row.kind === "switch" && row.description}>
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
            </SettingRow>
          );
        })}
      </Card>
      {dialog}
    </Section>
  );
}
