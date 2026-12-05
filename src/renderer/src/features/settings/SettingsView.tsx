/**
 * Settings (docs/ux/pages/settings.md, mockup 04-settings): one scrolling
 * page in the 1000px column. A flat header ("Settings", with the signed-in
 * account under it), then the sections in order: Appearance, Wall, Cameras,
 * Camera account, Command line and agents, Keyboard shortcuts, About. Every
 * section and row title is plain text so the palette's Places can index it.
 *
 * Each section has a stable id for deep links: `#/settings/<section>` opens
 * the page scrolled to `settings-<section>` (SETTINGS_SECTIONS); the wall's
 * "Edit groups…" opens `#/settings/cameras`.
 *
 * Every change to app settings goes through an `app.*` command; theme, wall
 * view and shortcut choices are view state in localStorage, as Mesh UI.
 */
import { LogOut } from "lucide-react";
import { useEffect } from "react";

import { scrollToSection } from "~/app/router";
import type { PageProps } from "~/app/routes";
import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Status } from "~/components/ui/status";
import { TopBarSubtitle } from "~/features/shell/TopBar";
import { cn } from "~/lib/utils";
import { nameList } from "../../../../core/format";
import type { AccountSummary, AppInfo, AuthStatus } from "../../../../core/model";
import { AboutSection } from "./AboutSection";
import { AgentsSection } from "./AgentsSection";
import { AppearanceSection } from "./AppearanceSection";
import { CamerasSection } from "./CamerasSection";
import { headerLine, LATER, SETTINGS_SECTIONS, type SettingsSection, sectionId } from "./logic";
import { Group, Row } from "./parts";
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
        <AccountSection id={sectionId("account")} accounts={accounts.data} />
        <AgentsSection id={sectionId("agents")} />
        <ShortcutsSection id={sectionId("shortcuts")} />
        <AboutSection id={sectionId("about")} />
      </div>
    </>
  );
}

/**
 * Camera account (settings.md, section 4, "Wyze account" there): the signed-in
 * account's email, name and camera count, and Sign out (sign-in and sign-out
 * land in M3, so it is disabled). With nobody signed in, "No camera account
 * yet" and the brands Cam UI can sign in to. The API key ID row comes with
 * the Wyze client in M3. Brand neutral: it shows what `account.get` reports.
 */
function AccountSection({ id, accounts }: { id: string; accounts: AccountSummary[] | undefined }) {
  const signedIn = (accounts ?? []).filter((a) => a.signedIn);
  const account = signedIn[0];
  const brands = (accounts ?? []).map((a) => a.label);
  const description = !accounts ? "-" : account ? `${account.label} · ${account.cameras} ${account.cameras === 1 ? "camera" : "cameras"}` : "No camera account yet";
  return (
    <Group
      id={id}
      title="Camera account"
      description={description}
      note="Stored in your system keychain. Cam UI never sends them anywhere but the camera account and your cameras."
    >
      <Row
        title="Email"
        description={account ? (account.name ?? undefined) : brands.length ? `Sign in to ${nameList(brands)}` : "Wyze sign-in comes in a later milestone"}
        control={<span className="text-foreground/80 text-sm">{account?.email ?? "No camera account yet"}</span>}
      />
      <Row title="Plan" description="As the account reports it" control={<span className="text-foreground/80 text-sm">{account?.plan ?? "-"}</span>} />
      <Row
        title="Sign out"
        description="Forgets your session and camera keys on this computer"
        control={
          <span title={LATER("M3", "Signing out")} className="inline-flex">
            <Button size="sm" variant="outline" disabled>
              <LogOut />
              Sign out…
            </Button>
          </span>
        }
      />
    </Group>
  );
}
