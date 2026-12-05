/**
 * The screen started without `--demo` while no brand is signed in
 * (docs/roadmap.md, M1). Wyze sign-in (docs/ux/pages/sign-in.md) comes in a
 * later milestone, so until then this stands in for it, outside the shell as
 * sign-in will be: the app mark, one line on why there is nothing to show,
 * and **Restart in demo mode** (`app.demo.set`). Nothing here calls a brand.
 */
import { FlaskConical } from "lucide-react";

import { useCommand } from "~/app/useCommand";
import { AppIcon, AppWordmark } from "~/components/cam/AppIcon";
import { Button } from "~/components/ui/button";
import type { ExecuteError } from "../../../../core/errors";
import { WindowControls } from "./WindowControls";

type BrandLike = { brand?: unknown; signedIn?: unknown };

/**
 * What the window shows, from `auth.status` (per brand: signed in or not;
 * demo shows the demo account): `demo` for the topbar's Demo badge, and
 * `noBrand` when this screen replaces the shell. Takes the per-brand list,
 * or an object holding it as `brands`. When `auth.status` itself fails the
 * shell shows with its missing states, as Mesh UI does.
 */
export function shellMode(data: unknown, error: ExecuteError | null): { demo: boolean; noBrand: boolean } {
  if (error || data === undefined) return { demo: false, noBrand: false };
  const holder = data as { brands?: unknown; demo?: unknown } | null;
  const brands: BrandLike[] = Array.isArray(data) ? data : Array.isArray(holder?.brands) ? (holder.brands as BrandLike[]) : [];
  const demo = holder?.demo === true || brands.some((b) => b?.brand === "demo");
  const signedIn = brands.some((b) => b?.signedIn === true);
  return { demo, noBrand: !demo && !signedIn };
}

export function NoBrandYet() {
  const demo = useCommand<{ enabled: boolean }, { demo: boolean; restarting: boolean }>("app.demo.set");
  // A successful answer means the app is about to restart; keep the button busy until it does.
  const restarting = demo.running || demo.result?.restarting === true;
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="drag-region flex h-(--titlebar-height) shrink-0 items-center ps-[calc(var(--titlebar-inset-left)+0.875rem)] pe-3">
        <div className="ms-auto" />
        <WindowControls />
      </div>
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-[10vh]">
        <div className="flex w-full max-w-[400px] flex-col items-center gap-5 text-center">
          <div className="flex items-center gap-2.5">
            <AppIcon className="size-9" />
            <AppWordmark className="text-xl" />
          </div>
          <div className="flex flex-col gap-2">
            <h1 className="font-semibold text-base text-foreground">Wyze sign-in comes in a later milestone</h1>
            <p className="text-muted-foreground text-sm">
              No camera account is signed in, so there is nothing to show yet. Demo mode runs the whole app on invented cameras, and nothing real changes.
            </p>
          </div>
          <Button disabled={restarting} onClick={() => void demo.run({ enabled: true })}>
            <FlaskConical />
            {restarting ? "Restarting…" : "Restart in demo mode"}
          </Button>
          {demo.error && <p className="text-destructive-foreground text-xs">{demo.error.message}</p>}
        </div>
      </main>
    </div>
  );
}
