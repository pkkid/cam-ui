import { useRef, useState } from "react";

import { useCommand } from "~/app/useCommand";
import { Card, Section } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import type { CameraGuidance, CameraView } from "../../../../../core/model";
import { DetailsSection } from "../DetailsSection";
import { DraftActions } from "./drafts";
import { SettingRow } from "./Rows";
import type { SettingsPageProps } from "./search";

const instructions: Record<CameraGuidance, [string, string]> = {
  firmware_updates: ["Firmware updates", "Check for updates in Device Info."],
  sharing: ["Sharing", "The camera owner can manage who can view this camera."],
  access_history: ["Device Access History", "Review live views from the last 14 days."],
  reset_services: ["Reset Services", "If offered, review the effects first. A reset can clear service settings and assignments."],
  rtsp: ["RTSP", "Check Advanced Settings for RTSP. Availability depends on the installed firmware."],
  sync_time: ["Sync time", "To use the time on your phone or tablet, open the camera’s Settings → Advanced Settings and tap Sync if available."],
};

export function guidanceRows(camera: CameraView, page: "device" | "advanced") {
  return (camera.guidance?.topics ?? [])
    .filter(topic => (topic === "rtsp" || topic === "sync_time") === (page === "advanced"))
    .map(topic => instructions[topic]);
}

export function AppGuidance({ camera, page }: { camera: CameraView; page: "device" | "advanced" }) {
  const rows = guidanceRows(camera, page);
  if (!rows.length) return null;
  return (
    <Section title={camera.guidance?.app}>
      <Card className="divide-y divide-border/50">
        {rows.map(([title, description]) => (
          <SettingRow key={title} title={title} description={description}>{null}</SettingRow>
        ))}
      </Card>
    </Section>
  );
}

function LocalName({ camera }: { camera: CameraView }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ value: string; original: string | null } | null>(null);
  const write = useCommand("app.cameras.set");
  const value = draft?.value ?? camera.displayName;
  const name = value.trim() === camera.name ? null : value.trim() || null;
  const stale = draft && draft.original !== camera.localName;
  const dirty = name !== camera.localName;

  function reset() {
    setDraft(null);
    write.reset();
    input.current?.focus();
  }
  async function save() {
    if (!dirty || stale || write.running) return;
    const result = await write.run({ camera: camera.id, name });
    if (result.ok) reset();
  }

  return (
    <Section title="Device & access">
      <Card className="flex flex-col gap-2 px-3.5 py-3">
        <label htmlFor="local-camera-name" className="text-sm font-medium">Camera name</label>
        <Input ref={input} id="local-camera-name" aria-describedby="local-name-help" maxLength={64}
          value={value} placeholder={camera.name} readOnly={write.running}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(); }}
          onChange={e => {
            write.reset();
            setDraft({ value: e.target.value, original: draft ? draft.original : camera.localName });
          }} />
        <p id="local-name-help" className="text-xs text-muted-foreground">On this computer only. Clear to use the original name.</p>
        {stale && <p role="alert" className="text-xs">The saved name changed. Cancel to reload it.</p>}
        {write.error && <p role="alert" className="text-xs">{write.error.message}</p>}
        {draft && <DraftActions dirty={dirty} saving={write.running} canSave={!stale} onCancel={reset} onSave={save} />}
      </Card>
    </Section>
  );
}

export function Device({ camera, stream }: SettingsPageProps) {
  return (
    <>
      <LocalName camera={camera} />
      <DetailsSection camera={camera} stream={stream} />
      <AppGuidance camera={camera} page="device" />
    </>
  );
}
