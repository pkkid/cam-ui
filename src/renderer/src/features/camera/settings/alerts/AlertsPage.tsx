import { use } from "react";
import { Card, Section } from "~/components/ui/card";
import type { CameraView } from "../../../../../../core/model";
import { offReason } from "../../ControlsSection";
import { QuickControls, QuickSwitch } from "../QuickControls";

const alarms = [
  { key: "smokeAlarm", title: "Smoke alarm sound", label: "smoke", id: "camera.smoke_alarm.set" },
  { key: "coAlarm", title: "CO alarm sound", label: "CO", id: "camera.co_alarm.set" },
] as const;

export function AlertsPage({ camera }: { camera: CameraView }) {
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
