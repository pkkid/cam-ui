import { ChevronRight } from "lucide-react";
import { Button } from "~/components/ui/button";
import { AppGuidance } from "./Device";
import { Playback } from "./Playback";
import type { SettingsPageProps } from "./search";

export function Advanced({ camera, link }: SettingsPageProps) {
  const device = link("device");
  return (
    <>
      <Playback camera={camera} />
      <AppGuidance camera={camera} page="advanced" />
      {device && <Button variant="ghost-muted" size="tool" className="self-start" onClick={device}>
        Device &amp; access <ChevronRight />
      </Button>}
    </>
  );
}
