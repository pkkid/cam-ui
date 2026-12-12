import { ChevronRight, type LucideIcon } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import { execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { trackWrite } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { CameraChange, CameraView, Capability, SettingsSnapshot } from "../../../../../../core/model";
import type { DetectionFields, DetectionKey, DetectionValue } from "../../../../../../core/settings-groups/camera-detection";
import { useConfirm, type ControlRow } from "../../ControlsSection";
import { QuickControls } from "../QuickControls";
import { FieldRow, SettingRow, UnavailableRow } from "../Rows";
import type { Category, SettingsPageProps } from "../search";
import { appWriteDeps, runCameraWrite, type WriteRequest } from "../useCameraWrite";

const controls = {
  motionSensitivity: ["motion_sensitivity", "Motion sensitivity"],
  motionTagging: ["motion_tagging", "Motion tagging"],
  motionWarning: ["motion_warning", "Motion warning"],
  warningSound: ["warning_sound", "Warning sound"],
  soundSensitivity: ["sound_sensitivity", "Sound sensitivity"],
} as const satisfies Record<DetectionKey, [Capability, string]>;
const sounds = { voice: "Voice message", tone: "Wyze tone" };
const display = (v: DetectionValue) => typeof v === "string" ? sounds[v] : typeof v === "boolean" ? v ? "On" : "Off" : v;

// The zone feature owns its capability and destination. Both must be present.
const hasZone = (capabilities: readonly Capability[]) => capabilities.includes("detection_zone");
export function zoneLink(capabilities: readonly Capability[], link: SettingsPageProps["link"]) {
  return hasZone(capabilities) ? link("zone") : undefined;
}

export function detectionCategory(camera: CameraView, rows: ControlRow[], icon: LucideIcon): Category | undefined {
  const master = rows.filter(row => row.key === "motionDetection");
  const available = Object.values(controls).filter(([cap]) => camera.capabilities.includes(cap));
  const shared = master.length > 0 && !camera.capabilities.includes("motion_detection");
  if (!master.length && !available.length) return;
  return {
    id: "detection", title: "Detection", icon, controls: master,
    description: [...master.map(row => row.title), ...available.map(([, title]) => title)].join(", "),
    keywords: [master.length ? "events" : "", camera.capabilities.includes("warning_sound") ? "voice tone" : ""].join(" "),
    Page: available.length || shared || hasZone(camera.capabilities) ? Detection : undefined,
  };
}

export function request(camera: CameraView, key: DetectionKey, expected: DetectionValue, value: DetectionValue): WriteRequest {
  const [cap, title] = controls[key];
  const warning = key === "motionWarning";
  const change = warning ? {} : key === "motionTagging" ? { enabled: value } : key === "warningSound" ? { sound: value } : { value };
  return {
    id: `camera.${cap}.${warning ? value ? "enable" : "disable" : "set"}`,
    params: { camera: camera.id, expected, ...change },
    ask: warning
      ? { effect: "disruptive", title: `Enable motion warning on ${camera.displayName}?`, confirmLabel: "Enable" }
      : { effect: "write", title: `Lower ${title.toLowerCase()} on ${camera.displayName}?`, confirmLabel: "Lower sensitivity" },
    failure: `Could not change ${title.toLowerCase()} on ${camera.displayName}`,
  };
}

type Range = Extract<DetectionFields["motionSensitivity"], { availability: "supported" }>;

/** React onChange fires on every input. Native change commits a drag or keyboard adjustment. */
export function onRangeCommit(input: HTMLInputElement, expected: number, commit: (value: number) => void) {
  const finish = () => {
    if (!input.disabled && expected !== input.valueAsNumber) commit(input.valueAsNumber);
  };
  input.addEventListener("change", finish);
  return () => input.removeEventListener("change", finish);
}

export function Sensitivity({ title, field, disabled, commit }: {
  title: string; field: Range; disabled: boolean; commit: (expected: number, value: number) => void;
}) {
  const [draft, setDraft] = useState<{ expected: number; value: number }>();
  return <div className="flex items-center gap-2">
    <input type="range" aria-label={title} min={field.min} max={field.max} step={field.step}
      className="h-5 w-28 cursor-pointer accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-64"
      value={draft?.value ?? field.value} disabled={disabled}
      onInput={e => {
        const expected = draft?.expected ?? field.value;
        const value = e.currentTarget.valueAsNumber;
        setDraft(value === expected ? undefined : { expected, value });
      }}
      onPointerCancel={() => setDraft(undefined)}
      ref={input => {
        if (!input) return;
        const expected = draft?.expected ?? field.value;
        return onRangeCommit(input, expected, value => {
          setDraft(undefined);
          commit(expected, value);
        });
      }} />
    <span className="w-7 text-end text-sm tabular-nums">{draft?.value ?? field.value}</span>
  </div>;
}

type Edit = { key: DetectionKey; expected: DetectionValue; value: DetectionValue; error?: string };

function Detection({ camera, link }: SettingsPageProps) {
  const master = use(QuickControls)?.motionDetection;
  const { dialog, confirm } = useConfirm();
  // Subscribe to the same entry as the overview. Only own the read on a camera without a master.
  const ownsRead = !master || (camera.settings.motionDetection === null && !camera.capabilities.includes("motion_detection"));
  const { data, loading, error, refetch } = useQuery<SettingsSnapshot<"detection">>(
    "camera.settings.get", { camera: camera.id, group: "detection" }, { enabled: ownsRead },
  );
  const [edit, setEdit] = useState<Edit>();
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const zone = zoneLink(camera.capabilities, link);
  const retry = async () => {
    const next = await refetch({ fresh: true });
    if (!next.error && next.data && !next.data.stale) setEdit(undefined);
  };
  const disabled = !!edit || loading || !!master?.saving || !!master?.paused || !camera.on || !camera.online;
  async function save(key: DetectionKey, expected: DetectionValue, value: DetectionValue) {
    if (running.current || disabled || expected === value) return;
    running.current = true;
    const pending = { key, expected, value };
    const req = request(camera, key, expected, value);
    const asksFirst = (key === "motionWarning" && value === true)
      || (typeof value === "number" && typeof expected === "number" && value < expected);
    const result = await runCameraWrite({
      ...appWriteDeps(async ask => mounted.current && await confirm(ask) && mounted.current),
      execute: (id, params) => {
        if (params.confirm || !asksFirst) setEdit(pending);
        return trackWrite(execute<CameraChange>(id, params));
      },
    }, req);
    if (result?.ok || result?.error.code === "not_supported") await refetch();
    running.current = false;
    if (!mounted.current) return;
    if (result && !result.ok && result.error.code !== "not_signed_in" && result.error.code !== "not_supported") {
      setEdit({ ...pending, error: result.error.message });
    } else setEdit(undefined);
  }

  const fields = data?.fields;
  const row = (key: DetectionKey, description?: string) => {
    const [cap, title] = controls[key];
    const field = fields?.[key];
    if (!field || (!camera.capabilities.includes(cap) && field.availability !== "read_only")) return null;
    if (field.availability === "unknown" || field.availability === "unsupported" || field.availability === "unentitled") return null;
    if (edit?.key === key) {
      return <SettingRow title={title} description={<span role={edit.error ? "alert" : "status"}>
        {edit.error ?? "Saving…"} Last confirmed {display(edit.expected)}. Requested {display(edit.value)}.
      </span>}>
        {edit.error && <Button variant="outline" size="tool" disabled={loading || master?.paused} onClick={retry}>Refresh</Button>}
      </SettingRow>;
    }
    return <FieldRow title={title} field={field} description={description} retry={retry}>
      {f => "step" in f ? <Sensitivity title={title} field={f} disabled={disabled} commit={(before, next) => save(key, before, next)} />
        : "choices" in f ? <ChoiceSelect aria-label={title} value={f.value} disabled={disabled}
          options={f.choices.map(value => ({ value, label: sounds[value] }))} onValueChange={next => save(key, f.value, next)} />
        : <Switch aria-label={title} checked={f.value} disabled={disabled} onCheckedChange={next => save(key, f.value, next)} />}
    </FieldRow>;
  };
  const warning = fields?.motionWarning;
  const motion = [
    row("motionSensitivity"),
    row("motionTagging", "Outline movement in video."),
    row("motionWarning", "Play a warning at the camera."),
    warning && "value" in warning && warning.value && row("warningSound", "Selection is silent."),
  ];
  const sound = row("soundSensitivity");
  return <>
    {zone && <Button variant="ghost-muted" size="tool" className="self-start" onClick={zone}>Detection zone <ChevronRight /></Button>}
    {error || data?.stale || !fields
      ? (ownsRead || master?.hidden) && <Card><UnavailableRow title="Detection settings" loading={loading || master?.paused} retry={retry} reason={error?.message} /></Card>
      : <>
        {motion.some(Boolean) && <Section title="Motion"><Card className="divide-y divide-border/50">
          {motion.map((item, i) => item && <div key={i}>{item}</div>)}
        </Card></Section>}
        {sound && <Section title="Sound"><Card>{sound}</Card></Section>}
      </>}
    {dialog}
  </>;
}
