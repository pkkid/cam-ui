/** Settings, About. Update checks and installation run in the window host. */
import { Status, type StatusTone } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { formatPercent, formatRelative } from "../../../../core/format";
import { ExternalLink, ScrollText } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import type { AppInfo, AppSettings, InstallKind, UpdateStatus } from "../../../../core/model";
import NOTICES from "../../../../../THIRD_PARTY_NOTICES.md?raw";
import { platformLine } from "./logic";
import { Group, Row, useSettingsWrite } from "./parts";

const SOURCE_URL = "https://github.com/pkkid/cam-ui";
const LICENSE_URL = "https://github.com/pkkid/cam-ui/blob/main/LICENSE";

const RELEASES_URL = SOURCE_URL + "/releases";

/** Why this copy does not update itself, for install kinds that report `unsupported`. */
function unsupportedLine(install: InstallKind): string {
  if (install === "deb" || install === "rpm") return "Installed with a package manager. Update with apt or dnf.";
  if (install === "portable") return "Portable copy. Download new versions from the release page.";
  return "Development build. Updates are off.";
}

/** The status dot and words for an update state. */
export function updateStatusLine(u: UpdateStatus, install: InstallKind, now: number): { tone: StatusTone; label: string } {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const checked = u.checkedAt ? `checked ${formatRelative(u.checkedAt, now, tz)}` : null;
  switch (u.state) {
    case "idle":
      return checked ? { tone: "success", label: `Up to date · ${checked}` } : { tone: "muted", label: "Not checked yet" };
    case "off":
      return { tone: "muted", label: checked ? `Automatic updates off · ${checked}` : "Automatic updates off" };
    case "checking":
      return { tone: "muted", label: "Checking for updates" };
    case "available":
      return { tone: "info", label: `Version ${u.version ?? "-"} is available` };
    case "downloading":
      return { tone: "info", label: `Downloading ${u.version ?? "update"} · ${formatPercent((u.progress ?? 0) * 100)}` };
    case "ready":
      return { tone: "info", label: `Version ${u.version ?? "-"} is ready` };
    case "error":
      return { tone: "warning", label: u.error ?? "Update check failed." };
    case "unsupported":
      return { tone: "muted", label: unsupportedLine(install) };
  }
}

/** The GitHub release page for a version (tags are `v<version>`), else the releases list. */
export function releaseUrl(version: string | null): string {
  return version ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL;
}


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
  const settings = useQuery<AppSettings>("app.settings.get").data;
  const prefs = useSettingsWrite<Partial<Pick<AppSettings, "autoUpdate" | "updateChannel">>>("app.settings.set", "Couldn't change update settings");
  const check = useSettingsWrite("app.update.check", "Couldn't check for updates");
  const install = useSettingsWrite("app.update.install", "Couldn't install update");
  const update = app?.update;
  const supported = !!update && update.state !== "unsupported";
  const busy = check.running || update?.state === "checking" || update?.state === "downloading";
  const line = app && update ? updateStatusLine(update, app.install, Date.now()) : null;
  return (
    <Group id={id} title="About" description={app ? `Cam UI ${app.version}` : "Cam UI"} note="Cam UI is an independent app, not made or endorsed by Wyze.">
      <Row
        title="Version"
        description={app ? platformLine(app) : "-"}
        control={<span className="font-medium text-foreground text-sm tabular-nums">{app?.version ?? "-"}</span>}
      />
      <Row
        title="Updates"
        description={line && <Status tone={line.tone}>{line.label}</Status>}
        control={supported && (
          <>
            {update.state === "available" && <Link href={releaseUrl(update.version)}>Download</Link>}
            {update.state === "ready" ? (
              <Button size="sm" variant="outline" disabled={install.running} onClick={() => void install.run({})}>Restart to update</Button>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void check.run({})}>Check for updates</Button>
            )}
          </>
        )}
      >
        {update?.state === "available" && <p className="text-muted-foreground text-xs">Download the new version and replace the app. This Mac build cannot install updates itself.</p>}
        {update?.state === "downloading" && <progress aria-label="Update download" className="w-full accent-primary" value={update.progress ?? 0} max={1} />}
      </Row>
      <Row
        title="Automatic updates"
        description={!supported ? "Get new versions from the release page or your package manager." : "Check at launch and every 6 hours. Download updates in the background where supported."}
        control={<Switch aria-label="Automatic updates" checked={supported && !!settings?.autoUpdate} disabled={!supported || !settings || prefs.running}
          onCheckedChange={(autoUpdate) => void prefs.run({ autoUpdate })} />}
      />
      <Row
        title="Beta updates"
        description="Include pre-release versions when checking for updates."
        control={<Switch aria-label="Beta updates" checked={supported && settings?.updateChannel === "beta"} disabled={!supported || !settings || prefs.running}
          onCheckedChange={(beta) => void prefs.run({ updateChannel: beta ? "beta" : "latest" })} />}
      />
      <Row
        title="Links"
        control={
          <span className="flex items-center gap-4">
            <Link href="https://camui.pkarma.com/">Website</Link>
            <Link href={RELEASES_URL}>Releases</Link>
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
