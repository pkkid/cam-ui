import { DoorOpen } from "lucide-react";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge, execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { trackWrite } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { CameraView } from "../../../../../../core/model";
import type { Doorbell, DoorbellEdit } from "../../../../../../core/settings-groups/camera-doorbell";
import { useConfirm } from "../../ControlsSection";
import { useCameraDraft } from "../drafts";
import { QuickControls } from "../QuickControls";
import { ruleMasters } from "../rules/choices";
import { FieldRow, SettingRow, UnavailableRow } from "../Rows";
import type { Category, SettingsPageProps } from "../search";

const labels = { mechanical: "Mechanical", digital: "Digital", off: "Off" };
const instructions = {
  calls: ["Doorbell calls", "Manage phone calls under Account, Notifications.", "phone VOIP"],
  quick_responses: ["Quick responses", "Choose a recorded reply in live view, if available.", "quick replies"],
} as const;

function guidance(camera: CameraView) {
  return camera.guidance?.doorbell?.map(key => instructions[key]) ?? [];
}

export function doorbellCategory(camera: CameraView): Category[] {
  const rows = guidance(camera);
  const description = [
    camera.capabilities.includes("chime") && "Chime",
    camera.capabilities.includes("ring_notifications") && "Ring notifications",
    ...rows.map(([title]) => title),
  ].filter(Boolean).join(", ");
  if (!description) return [];
  return [{
    id: "doorbell", title: "Doorbell", icon: DoorOpen, description, Page: DoorbellPage,
    keywords: ["door bell", ...rows.map(([, , terms]) => terms), rows.length ? camera.guidance?.app : ""].join(" "),
  }];
}

export function DoorbellPage({ camera, link }: SettingsPageProps) {
  const rows = guidance(camera);
  const controls = camera.capabilities.some(c => c === "chime" || c === "ring_notifications");
  const zone = link("zone");
  return (
    <div data-slot="doorbell-settings" className="flex flex-col gap-6">
      {controls && <DoorbellControls camera={camera} alerts={link("alerts")} />}
      {!!rows.length && <Section title={camera.guidance?.app}>
        <Card className="divide-y divide-border/50">
          {rows.map(([title, text]) => <SettingRow key={title} title={title} description={text}>{null}</SettingRow>)}
        </Card>
      </Section>}
      {zone && <Section title="Detection">
        <Card><SettingRow title="Detection zone" description="Choose the area near your door.">
          <Button size="tool" variant="outline" onClick={zone}>Edit zone</Button>
        </SettingRow></Card>
      </Section>}
    </div>
  );
}

export function PausedPush({ open }: { open: () => void }) {
  const { notifications } = ruleMasters(use(QuickControls));
  if (notifications !== false) return null;
  return (
    <SettingRow title="Push alerts paused" description="Turn on Notifications to receive ring and event alerts.">
      <Button size="tool" variant="outline" onClick={open}>Notifications</Button>
    </SettingRow>
  );
}

function DoorbellControls({ camera, alerts }: { camera: CameraView; alerts?: () => void }) {
  const { data, error, loading, refetch } = useQuery<Doorbell>("camera.settings.get", { camera: camera.id, group: "doorbell" });
  const { confirm, dialog } = useConfirm();
  const [edit, setEdit] = useState<DoorbellEdit | null>(null);
  const [failure, setFailure] = useState("");
  const generation = useRef(0);
  const busy = useRef(false);
  useCameraDraft(!!failure);
  useEffect(() => { void refetch(); }, [refetch, camera.on, camera.online]);
  useLayoutEffect(() => {
    const stop = bridge().on?.(event => {
      if (event.type === "session.changed" || event.type === "demo.changed") {
        generation.current++;
        busy.current = false;
        setEdit(null);
        setFailure("");
      }
    });
    return () => { generation.current++; stop?.(); };
  }, []);

  async function refresh() {
    const current = generation.current;
    const result = await refetch({ fresh: true });
    if (current !== generation.current || result.error || !result.data || result.data.stale) return;
    if (edit && !("value" in result.data.fields[edit.key])) return;
    setFailure("");
    setEdit(null);
  }

  async function change(next: DoorbellEdit) {
    if (busy.current || loading || failure || next.expected === next.value) return;
    const current = generation.current;
    const chime = next.key === "chime";
    const id = chime ? "camera.chime.set" : "camera.ring_notifications.set";
    const params = { camera: camera.id, expected: next.expected, [chime ? "type" : "enabled"]: next.value };
    const send = (confirmed: boolean) => trackWrite(execute<Doorbell>(id, { ...params, confirm: confirmed }));
    const trigger = document.querySelector<HTMLElement>(chime ? '[aria-label="Chime"]' : '[aria-label="Ring notifications"]');
    busy.current = true;
    setEdit(next);
    try {
      let result = await send(false);
      if (current !== generation.current) return;
      if (!result.ok && result.error.code === "needs_confirm") {
        const action = chime ? "Turn off chime" : "Turn off ring notifications";
        const accepted = await confirm({
          effect: "write", offline: true, title: `${action} for ${camera.displayName}?`,
          message: result.error.message, confirmLabel: action,
        });
        if (current !== generation.current) return;
        if (!accepted) {
          setEdit(null);
          requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
          return;
        }
        result = await send(true);
      }
      if (current !== generation.current) return;
      if (result.ok) {
        setEdit(null);
        await refetch({ fresh: true });
      } else if (result.error.code === "not_signed_in") setEdit(null);
      else {
        setFailure(result.error.message);
        if (result.error.code === "brand_error" && result.error.detail?.setting?.state !== "unverified") await refetch({ fresh: true });
      }
    } finally {
      if (current === generation.current) busy.current = false;
    }
  }

  const disabled = loading || !!edit || !camera.on || !camera.online;
  return (
    <Section title="Doorbell">
      <Card className="divide-y divide-border/50">
        {edit && <div role="status"><SettingRow title={failure || "Saving…"} description={<span>
          Requested {edit.key === "chime" ? `chime · ${labels[edit.value]}` : `ring notifications · ${edit.value ? "On" : "Off"}`}
        </span>}>
          {failure && <Button size="tool" variant="outline" disabled={loading} onClick={refresh}>Reload</Button>}
        </SettingRow></div>}
        {error || !data || data.stale
          ? <UnavailableRow title="Doorbell settings" reason={error?.message} retry={refresh} loading={loading} />
          : <>
            {camera.capabilities.includes("chime") && <FieldRow title="Chime" field={data.fields.chime} retry={refresh}
              description="Changes are silent.">
              {field => <ChoiceSelect aria-label="Chime" className="w-32" value={field.value}
                options={field.choices.map(value => ({ value, label: labels[value] }))}
                disabled={disabled || field.choices.length < 2}
                onValueChange={value => change({ key: "chime", expected: field.value, value })} />}
            </FieldRow>}
            {camera.capabilities.includes("ring_notifications") && <FieldRow title="Ring notifications"
              field={data.fields.ringNotifications} retry={refresh} description="Push alerts for doorbell presses only.">
              {field => <Switch aria-label="Ring notifications" checked={field.value} disabled={disabled}
                onCheckedChange={value => change({ key: "ringNotifications", expected: field.value, value })} />}
            </FieldRow>}
            {alerts && "value" in data.fields.ringNotifications && camera.capabilities.includes("ring_notifications") &&
              <PausedPush open={alerts} />}
          </>}
      </Card>
      {dialog}
    </Section>
  );
}
