/**
 * Settings (docs/ux/pages/settings.md, mockup 04-settings): one scrolling
 * page in the 1000px column. A flat header ("Settings", with the signed-in
 * account under it), then the sections in order: Appearance, Wall, Cameras,
 * Camera accounts, Command line and agents, Keyboard shortcuts, About. Every
 * section and row title is plain text so the palette's Places can index it.
 *
 * Each section has a stable id for deep links: `#/settings/<section>` opens
 * the page scrolled to `settings-<section>` (SETTINGS_SECTIONS); the wall's
 * "Edit groups…" opens `#/settings/cameras`, and the no-account wall opens
 * `#/settings/account` (Camera accounts, id `settings-account`).
 *
 * Every change to app settings goes through an `app.*` command; theme, wall
 * view and shortcut choices are view state in localStorage, as Mesh UI.
 */
import { useEffect } from "react";

import { scrollToSection } from "~/app/router";
import type { PageProps } from "~/app/routes";
import { useQuery } from "~/app/useCommand";
import { Status } from "~/components/ui/status";
import { TopBarSubtitle } from "~/features/shell/TopBar";
import { cn } from "~/lib/utils";
import type { AccountSummary, AppInfo, AuthStatus } from "../../../../core/model";
import { AboutSection } from "./AboutSection";
import { AccountSection } from "./AccountSection";
import { AgentsSection } from "./AgentsSection";
import { AppearanceSection } from "./AppearanceSection";
import { CamerasSection } from "./CamerasSection";
import { headerLine, SETTINGS_SECTIONS, type SettingsSection, sectionId } from "./logic";
import { ShortcutsSection } from "./ShortcutsSection";
import { WallSection } from "./WallSection";

export function SettingsView({ params }: PageProps) {
  const section = params.section;
  useEffect(() => {
    if (!section || !(SETTINGS_SECTIONS as readonly string[]).includes(section)) return;
    scrollToSection(sectionId(section as SettingsSection));
  }, [section]);

  const accounts = useQuery<AccountSummary[]>("account.get", undefined, { poll: true });
  const auth = useQuery<AuthStatus>("auth.status");
  const info = useQuery<AppInfo>("app.info");
  const signedIn = (accounts.data ?? []).filter((a) => a.signedIn);
  const email = signedIn[0]?.email ?? null;

  return (
    <>
      {email && <TopBarSubtitle>{email}</TopBarSubtitle>}
      <header data-slot="settings-header" className={cn("mb-7 border-b pt-6 pb-8 transition-opacity", accounts.fading && "opacity-40")}>
        <h1 className="font-semibold text-[28px] leading-tight tracking-tight">Settings</h1>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
          {auth.data && (
            <Status tone={auth.data.signedIn ? "success" : "muted"}>{auth.data.demo ? "Demo cameras" : auth.data.signedIn ? "Signed in" : "Signed out"}</Status>
          )}
          <span>{accounts.data ? headerLine(accounts.data, info.data?.version ?? null) : "-"}</span>
        </div>
      </header>
      <div className="flex flex-col gap-14 pb-14">
        <AppearanceSection id={sectionId("appearance")} />
        <WallSection id={sectionId("wall")} />
        <CamerasSection id={sectionId("cameras")} />
        <AccountSection id={sectionId("account")} accounts={accounts.data} auth={auth.data} />
        <AgentsSection id={sectionId("agents")} />
        <ShortcutsSection id={sectionId("shortcuts")} />
        <AboutSection id={sectionId("about")} />
      </div>
    </>
  );
}
