/**
 * Camera accounts (docs/ux/pages/settings.md, section 4): one block per
 * registered brand, side by side, so more providers can sit beside Wyze.
 * Its id is `settings-account` (`#/settings/account` deep-links here; the
 * no-account wall's Open Settings uses it).
 *
 * A signed-in brand shows its account from `account.get` and `auth.status`:
 * email, Key ID (last 4, mono), signed in since, plan (read only) and
 * **Sign out…**, which confirms first because the camera keys are forgotten
 * on this computer. A brand not signed in shows **Sign in…**, which opens the
 * sign-in dialog (signin/SignInDialog.tsx). Brand neutral: labels and fields
 * come from what the brand reports.
 */
import { LogIn, LogOut } from "lucide-react";
import { type ReactNode, useState } from "react";

import { execute } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm";
import { Status } from "~/components/ui/status";
import { toast } from "~/components/ui/toast";
import type { AccountSummary, AuthStatus } from "../../../../core/model";
import { type AccountRow, accountRows, accountsSummary, canSignIn, MEMORY_ONLY, signOutAsk, sinceText } from "./logic";
import { Group } from "./parts";
import { SignInDialog } from "./signin/SignInDialog";

export function AccountSection({ id, accounts, auth }: { id: string; accounts: AccountSummary[] | undefined; auth: AuthStatus | undefined }) {
  const rows = accounts ? accountRows(accounts, auth) : null;
  const [signingIn, setSigningIn] = useState<AccountRow | null>(null);
  const [signingOut, setSigningOut] = useState<AccountRow | null>(null);
  const memoryOnly = (rows ?? []).some((r) => r.signedIn && r.storage === "memory");

  const signOut = async (ok: boolean) => {
    const row = signingOut;
    setSigningOut(null);
    if (!ok || !row) return;
    const res = await execute("auth.logout", { brand: row.brand });
    if (res.ok) toast.success(`Signed out of ${row.label}`);
    else toast.error(`Couldn't sign out of ${row.label}`, { detail: res.error.message });
  };

  return (
    <>
      <Group
        id={id}
        title="Camera accounts"
        description={rows ? accountsSummary(rows) : "-"}
        note={memoryOnly ? MEMORY_ONLY : "Stored in your system keychain. Cam UI never sends them anywhere but the camera account and your cameras."}
      >
        {rows?.length === 0 && <Detail title="No camera brand" description="This copy of Cam UI has no camera brand to sign in to." />}
        {rows?.map((row) => (
          <BrandRows key={row.brand} row={row} onSignIn={() => setSigningIn(row)} onSignOut={() => setSigningOut(row)} />
        ))}
      </Group>
      <SignInDialog account={signingIn} onClose={() => setSigningIn(null)} demo={auth?.demo ?? false} />
      <ConfirmDialog ask={signingOut ? { effect: "write", ...signOutAsk(signingOut.label) } : null} onAnswer={(ok) => void signOut(ok)} />
    </>
  );
}

/** One brand: a header with its state and Sign in… or Sign out…, then its account details when signed in. */
export function BrandRows({ row, onSignIn, onSignOut }: { row: AccountRow; onSignIn: () => void; onSignOut: () => void }) {
  const can = canSignIn(row.setup);
  const state = row.signedIn
    ? `Signed in · ${row.cameras} ${row.cameras === 1 ? "camera" : "cameras"}`
    : row.pending
      ? "Waiting for a sign-in code"
      : can
        ? "Not signed in"
        : "Added camera by camera (comes later)";
  const value = (text: string, mono = false) => <span className={mono ? "font-mono text-foreground/80 text-xs" : "text-foreground/80 text-sm"}>{text}</span>;
  return (
    <div data-brand={row.brand} data-signed-in={row.signedIn} className="divide-y divide-border/50">
      {/* The brand's own header: its name is data, so it is not a Row (Places indexes Row titles). */}
      <div className="flex items-center gap-8 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="font-semibold text-foreground text-sm">{row.label}</div>
          <Status tone={row.signedIn ? "success" : "muted"} className="text-xs">
            {state}
          </Status>
        </div>
        {row.signedIn ? (
          <Button size="sm" variant="outline" onClick={onSignOut}>
            <LogOut />
            Sign out…
          </Button>
        ) : (
          can && (
            <Button size="sm" onClick={onSignIn}>
              <LogIn />
              Sign in…
            </Button>
          )
        )}
      </div>
      {row.signedIn && (
        <>
          <Detail title="Email" control={value(row.email ?? row.name ?? "-")} />
          {row.keyIdLast4 && <Detail title="API key ID" description="Last 4 characters" control={value(`…${row.keyIdLast4}`, true)} />}
          <Detail title="Signed in since" control={value(sinceText(row.since))} />
          <Detail title="Plan" description="As the account reports it, read only" control={value(row.plan ?? "-")} />
        </>
      )}
    </div>
  );
}

/**
 * A row of one brand's account, laid out as parts.tsx's Row. Not a Row: these
 * rows exist per brand and only while it is signed in, so Places indexes the
 * section ("Camera accounts"), not each brand's details.
 */
function Detail({ title, description, control }: { title: string; description?: string; control?: ReactNode }) {
  return (
    <div className="flex items-center gap-8 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-h-5 items-center font-medium text-foreground text-sm">{title}</div>
        {description && <div className="text-muted-foreground text-xs leading-normal">{description}</div>}
      </div>
      {control && <div className="ms-auto flex shrink-0 items-center gap-2.5">{control}</div>}
    </div>
  );
}
