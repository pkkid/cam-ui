import { use } from "react";
import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import type { CameraView } from "../../../../../../core/model";
import { offReason } from "../../ControlsSection";
import { QuickControls, QuickSwitch } from "../QuickControls";
import { SettingRow, UnavailableRow } from "../Rows";
import { activeNotifications, ruleMasters, typeNames, type Rules } from "../rules/choices";
import type { SettingsPageProps } from "../search";

export function AlertsPage({ camera, link }: Pick<SettingsPageProps, "camera" | "link">) {
  const quick = use(QuickControls);
  const manage = link("rules");
  return (
    <>
      {manage && quick && !quick.notifications.hidden && <EventAlerts camera={camera} manage={manage} />}
      <Alarms camera={camera} />
    </>
  );
}

function EventAlerts({ camera, manage }: { camera: CameraView; manage: () => void }) {
  const query = useQuery<Rules>("camera.settings.get", { camera: camera.id, group: "rules" });
  if (query.error?.code === "not_supported") return null;
  return (
    <Section title="Event alerts" tools={<Button variant="link" size="sm" aria-label="Manage notifications" onClick={manage}>Manage</Button>}>
      <Card>
        <NotifyFor camera={camera} snapshot={query.error ? undefined : query.data}
          loading={query.loading} retry={() => void query.refetch({ fresh: true })} />
      </Card>
    </Section>
  );
}

export function NotifyFor({ camera, snapshot, loading, retry }: {
  camera: CameraView; snapshot?: Rules; loading: boolean; retry: () => void;
}) {
  const quick = use(QuickControls);
  const masters = ruleMasters(quick);
  const active = activeNotifications(camera, snapshot, masters);
  if (active === null) {
    const missing = masters.notifications === null ? quick?.notifications
      : masters.motionDetection === null ? quick?.motionDetection : undefined;
    return <UnavailableRow title="Notify for" retry={missing?.refresh ?? retry}
      loading={loading || missing?.loading || missing?.paused} />;
  }
  const summary = masters.notifications === false ? "Notifications are off. Your alert choices are saved."
    : active.map(type => typeNames[type]).join(", ") || "No active event alerts.";
  const paused = masters.notifications && masters.motionDetection === false;
  return (
    <SettingRow title="Notify for" description={<span role="status">
      {summary}{paused && <span className="block">Motion alerts are paused.</span>}
    </span>}>{null}</SettingRow>
  );
}

const alarms = [
  { key: "smokeAlarm", title: "Smoke alarm sound", label: "smoke", id: "camera.smoke_alarm.set" },
  { key: "coAlarm", title: "CO alarm sound", label: "CO", id: "camera.co_alarm.set" },
] as const;

function Alarms({ camera }: { camera: CameraView }) {
  const controls = use(QuickControls);
  const offered = alarms.filter(({ key }) => controls?.[key]?.hidden === false);
  if (!offered.length) return null;
  return (
    <Section title="Alarm sounds">
      <Card className="divide-y divide-border/50">
        {offered.map(({ key, title, label, id }) => (
          <QuickSwitch key={key} name={key} row={{ title }} reason={offReason(camera)}
            request={enabled => ({
              id, params: { enabled },
              failure: `Could not change ${label} alarm recognition on ${camera.displayName}`,
              ask: {
                effect: "write", offline: true, confirmLabel: "Stop listening",
                title: `Stop listening for the ${label} alarm on ${camera.displayName}?`,
              },
            })} />
        ))}
        <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
          The camera listens for alarm sounds. These switches don’t change sound-triggered recording, recorded audio or the siren.
        </p>
      </Card>
    </Section>
  );
}
