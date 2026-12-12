import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SettingsSnapshot } from "../../../../../core/model";

/** The same compact layout for quick controls, detail fields and failed reads. */
export function SettingRow({ title, labelId, description, dim, children }: {
  title: string;
  labelId?: string;
  description?: ReactNode;
  dim?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-h-[52px] items-center gap-4 px-3.5 py-2.5", dim && "opacity-50")}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={labelId} className="text-sm font-medium text-foreground">{title}</span>
        {description && <span className="text-xs text-muted-foreground">{description}</span>}
      </div>
      {children}
    </div>
  );
}

export function UnavailableRow({ title, retry, loading, reason = "Unavailable" }: {
  title: string;
  retry: () => void;
  loading?: boolean;
  reason?: string;
}) {
  return (
    <SettingRow title={title} description={<span role="status">{loading ? "Checking…" : reason}</span>}>
      <Button variant="outline" size="tool" aria-label={`Retry ${title}`} disabled={loading} onClick={retry}>Retry</Button>
    </SettingRow>
  );
}

type FieldsOf<S extends SettingsSnapshot> = S extends SettingsSnapshot ? S["fields"][keyof S["fields"]] : never;
type Field = NonNullable<FieldsOf<SettingsSnapshot>>;
const readOnly = {
  device: "This camera only reports this setting.",
  permission: "Your account can only view this setting.",
  unverified: "Changes to this setting can’t be verified.",
};
const unavailable = {
  read_failed: "Unavailable",
  offline: "Unavailable while the camera is offline.",
  session_required: "A live connection is needed.",
};

/** A feature supplies a control only for a supported field, using its reported choices. */
export function FieldRow<T extends Field>({ title, field, description, retry, children }: {
  title: string;
  field: T;
  description?: string;
  retry: () => void;
  children: (field: Extract<T, { availability: "supported" }>) => ReactNode;
}) {
  switch (field.availability) {
    case "supported":
      return <SettingRow title={title} description={description}>{children(field as Extract<T, { availability: "supported" }>)}</SettingRow>;
    case "read_only":
      return (
        <SettingRow title={title} description={readOnly[field.reason]}>
          <span className="text-sm">{typeof field.value === "boolean" ? field.value ? "On" : "Off" : field.value}</span>
        </SettingRow>
      );
    case "unavailable":
      return <UnavailableRow title={title} reason={unavailable[field.reason]} retry={retry} />;
    default:
      return null;
  }
}
