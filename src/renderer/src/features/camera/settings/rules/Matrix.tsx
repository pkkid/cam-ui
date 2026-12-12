import { AudioLines, CarFront, Package, PawPrint, ScanFace, ScanLine, UserRound } from "lucide-react";
import { Card } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import type { CameraView, SettingEventType } from "../../../../../../core/model";
import type { RuleValues } from "../../../../../../core/settings-groups/camera-rules";
import { toggle, typeNames } from "./choices";

const icons = {
  person: UserRound, friendly_face: ScanFace, pet: PawPrint, vehicle: CarFront,
  package: Package, other_motion: ScanLine, sound: AudioLines,
};

export function Matrix({ types, value, settings, disabled, onChange }: {
  types: SettingEventType[];
  value: RuleValues;
  settings: CameraView["settings"];
  disabled: boolean;
  onChange: (changes: Partial<RuleValues>) => void;
}) {
  return (
    <Card>
      <table aria-label="Event rules" className="w-full table-fixed text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr className="h-9">
            <th scope="col" className="ps-3.5 text-start font-medium">Event type</th>
            <th scope="col" className="w-16 font-medium">Record</th>
            <th scope="col" className="w-16 pe-2 font-medium">Notify</th>
          </tr>
        </thead>
        <tbody>
          {types.map(type => {
            const name = typeNames[type];
            const Icon = icons[type];
            const sound = type === "sound";
            const all = value.mode === "all";
            const detection = sound || settings.motionDetection === true;
            const canRecord = sound || (detection && value.motion && !all);
            const canNotify = detection && settings.notifications === true;
            return (
              <tr key={type} className="h-10 border-t border-border/50">
                <th scope="row" className="ps-3.5 text-start font-normal">
                  <span className="flex items-center gap-2"><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />{name}</span>
                </th>
                <td className="text-center">
                  <Checkbox aria-label={`Record ${name}`} className="align-middle"
                    checked={sound ? value.sound : all || value.record.includes(type)}
                    disabled={disabled || !canRecord}
                    title={!canRecord ? all ? "Choose Smart events to edit individual types." : "Motion recording is paused." : undefined}
                    onCheckedChange={next => onChange(sound ? { sound: next } : { record: toggle(value.record, type) })} />
                </td>
                <td className="pe-2 text-center">
                  <Checkbox aria-label={`Notify about ${name}`} className="align-middle"
                    checked={value.notify.includes(type)} disabled={disabled || !canNotify}
                    title={!canNotify ? "This alert is paused. Your selection is saved." : undefined}
                    onCheckedChange={() => onChange({ notify: toggle(value.notify, type) })} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
