/**
 * The placeholder every route renders until its view is built, as Mesh UI's:
 * one muted sentence saying it comes in a later milestone and where its
 * design lives. Video views (Wall, Camera) centre it in the window under a
 * watermark glyph, in the off-watermark style; reading views (Events,
 * Settings) show it as a section in the content column. Camera says which
 * camera was asked for.
 */
import type { ReactNode } from "react";

import type { RouteDef } from "~/app/routes";
import { Card, Empty, Section } from "~/components/ui/card";
import { TopBarTitle } from "./TopBar";

type ComingSoonProps = {
  route: RouteDef;
  params?: Readonly<Record<string, string>>;
  /** Anything a placeholder view already offers. */
  children?: ReactNode;
};

export function ComingSoon({ route, params = {}, children }: ComingSoonProps) {
  const ids = Object.values(params);
  const line = `${route.title} is coming in a later milestone. Its design is in docs/ux/pages/${route.doc}.`;
  if (route.fullWidth) {
    const Icon = route.icon;
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 pb-[6vh] text-center">
        <Icon aria-hidden className="size-16 text-foreground/7" strokeWidth={1.5} />
        <h1 className="font-semibold text-foreground/40 text-lg">{route.title}</h1>
        <p className="max-w-md text-muted-foreground text-sm">{line}</p>
        {ids.length > 0 && <p className="font-mono text-muted-foreground text-xs">{ids.join(", ")}</p>}
        {children}
        {/* A detail view names itself in the last crumb; until it is built, the id it was asked for. */}
        {ids.length > 0 && <TopBarTitle>{ids.join(", ")}</TopBarTitle>}
      </div>
    );
  }
  return (
    <>
      {children ?? (
        <Section title={route.title} description="Coming in a later milestone">
          <Card>
            <Empty>{line}</Empty>
          </Card>
        </Section>
      )}
    </>
  );
}
