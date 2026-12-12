/**
 * Settings, About (docs/ux/pages/settings.md, section 7): the version from
 * `app.info`, update status (the updater lands in M7, so Check for updates
 * is disabled), links that open in the browser (main's window open handler
 * sends https links there, never into the app), and the third-party notices
 * (THIRD_PARTY_NOTICES.md, bundled as text) with go2rtc's MIT notice.
 */
import { ExternalLink, ScrollText } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import type { AppInfo } from "../../../../core/model";
import NOTICES from "../../../../../THIRD_PARTY_NOTICES.md?raw";
import { LATER, platformLine } from "./logic";
import { Group, Row } from "./parts";

const SOURCE_URL = "https://github.com/pkkid/cam-ui";
const LICENSE_URL = "https://github.com/pkkid/cam-ui/blob/main/LICENSE";

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded-sm text-foreground/80 text-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
    >
      {children}
      <ExternalLink />
    </a>
  );
}

export function AboutSection({ id }: { id?: string }) {
  const info = useQuery<AppInfo>("app.info");
  const [notices, setNotices] = useState(false);
  const app = info.data;
  return (
    <Group id={id} title="About" description={app ? `Cam UI ${app.version}` : "Cam UI"} note="Cam UI is an independent app, not made or endorsed by Wyze.">
      <Row
        title="Version"
        description={app ? platformLine(app) : "-"}
        control={<span className="font-medium text-foreground text-sm tabular-nums">{app?.version ?? "-"}</span>}
      />
      <Row
        title="Updates"
        description="Get new versions from the release page until automatic updates arrive."
        control={
          <span title={LATER("M7", "Checking for updates")} className="inline-flex">
            <Button size="sm" variant="outline" disabled>
              Check for updates
            </Button>
          </span>
        }
      />
      <Row
        title="Links"
        control={
          <span className="flex items-center gap-4">
            <Link href={SOURCE_URL}>GitHub</Link>
            <Link href={LICENSE_URL}>MIT License</Link>
          </span>
        }
      />
      <Row
        title="Third-party notices"
        description="Includes code from go2rtc (MIT, Alexey Khit)"
        control={
          <Button size="sm" variant="outline" onClick={() => setNotices(true)}>
            <ScrollText />
            View notices
          </Button>
        }
      />
      <Dialog open={notices} onOpenChange={setNotices}>
        <DialogPopup className="max-w-2xl bg-background">
          <div className="flex min-h-0 flex-col gap-3 px-5 pt-5 pb-5">
            <DialogTitle className="text-base">Third-party notices</DialogTitle>
            <DialogDescription className="text-xs">The projects Cam UI is built on, and their licences.</DialogDescription>
            <pre className="min-h-0 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-mono text-muted-foreground text-xs">{NOTICES}</pre>
          </div>
        </DialogPopup>
      </Dialog>
    </Group>
  );
}
