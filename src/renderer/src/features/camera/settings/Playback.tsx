import { invalidate, useQuery } from "~/app/useCommand";
import { Card, Section } from "~/components/ui/card";
import { pathChoices } from "~/features/settings/logic";
import { ChoiceSelect, useSettingsWrite } from "~/features/settings/parts";
import type { AppSettings, CameraView, Quality } from "../../../../../core/model";
import { viewQuality } from "../VideoPane";
import { SettingRow, UnavailableRow } from "./Rows";

const qualities = [{ value: "hd", label: "HD" }, { value: "sd", label: "SD" }] as const;

export function playbackOptions(camera: CameraView) {
  const paths = pathChoices(camera);
  return {
    paths: paths && paths.length > 1 ? paths : null,
    quality: camera.capabilities.includes("quality") ? qualities : null,
  };
}

export function Playback({ camera }: { camera: CameraView }) {
  const { paths, quality } = playbackOptions(camera);
  const settings = useQuery<AppSettings>("app.settings.get", undefined, { enabled: !!quality });
  const pin = useSettingsWrite<{ camera: string; path: string }>("stream.path.set", "Couldn’t change the stream path");
  const setQuality = useSettingsWrite<{ camera: string; quality: Quality }>("stream.quality.set", "Couldn’t change video quality");
  const pending = pin.running || setQuality.running;
  const onlinePath = paths?.find(p => p.path && p.note);
  if (!paths && !quality) return null;

  return (
    <Section title="Stream & playback" description="For this camera on this computer.">
      <Card className="divide-y divide-border/50">
        {paths && (
          <SettingRow title="Stream path" description={pin.running ? "Saving…" :
            onlinePath ? `${onlinePath.label} uses the internet.` : "Auto uses the usual path for this model."}>
            <ChoiceSelect aria-label="Stream path" className="w-32" disabled={pending}
              options={paths.map(p => ({ value: p.path ?? "auto", label: p.label }))}
              value={camera.path.override ?? "auto"}
              onValueChange={path => void pin.run({ camera: camera.id, path })} />
          </SettingRow>
        )}
        {quality && (settings.error ? (
          <UnavailableRow title="Video quality" loading={settings.loading} retry={() => void settings.refetch({ fresh: true })} />
        ) : (
          <SettingRow title="Video quality" description={setQuality.running ? "Saving…" : undefined}>
            <ChoiceSelect aria-label="Video quality" className="w-20" disabled={pending || !settings.data}
              options={quality} value={settings.data && viewQuality(settings.data.cameras[camera.id]?.quality)}
              onValueChange={async quality => {
                if (await setQuality.run({ camera: camera.id, quality })) invalidate(["app.settings.get"]);
              }} />
          </SettingRow>
        ))}
        <SettingRow title="Hardware decoding"
          description="The player chooses a decoder automatically. Cam UI can’t verify hardware acceleration for this stream.">
          {null}
        </SettingRow>
      </Card>
    </Section>
  );
}
