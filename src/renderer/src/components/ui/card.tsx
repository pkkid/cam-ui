// Section cards from docs/design/design-system.md (Layout, Sections).
// Ported from Mesh UI. A clickable card navigates by setting the hash (the
// router follows it) and `CardLink` is a plain anchor. A section renders
// `data-place` from its title (lib/places.ts), the anchor the command
// palette's Places jump to; `when` names its show-if rule
// (features/palette/placeRules.ts) and is read only by scripts/places.ts.
import type * as React from "react";

import { ButtonSizeContext, SECTION_TOOL_SIZE } from "~/components/ui/button";
import { SegmentedSizeContext } from "~/components/ui/segmented";
import { placeAnchor } from "~/lib/places";
import { cn } from "~/lib/utils";

/** Clicks on these, inside a clickable card, do their own thing and never open the card's page. */
const CARD_IGNORE = "a,button,input,select,textarea,label,[role=menuitem],[role=checkbox],[data-card-ignore]";

/**
 * A subtle card, styled as T3 Code's settings groups: `bg-card/40`, a 1px
 * `border-border/60`, a faint `shadow-xs/5`, 12px radius. Row dividers inside
 * use `divide-border/50`. Keep it flat
 * inside: no nested cards, faint row dividers only. `padded` gives the
 * standard 18px 20px; tables and settings rows go in an unpadded card.
 *
 * With `to` it is a clickable card (docs/design/design-system.md, Clickable
 * cards): a click anywhere opens `to`, hover brightens the background and
 * border, and there is no chevron button. Put the title in a `CardLink`, the
 * keyboard focus target; focusing it gives the card the hover look plus the
 * focus ring. Buttons, links, inputs and anything under `data-card-ignore`
 * keep their own clicks, and a click that ends a text selection does nothing.
 */
function Card({
  className,
  padded = false,
  to,
  onClick,
  ...props
}: React.ComponentProps<"div"> & { padded?: boolean; to?: string }) {
  const open = (e: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(e);
    if (!to || e.defaultPrevented || e.button !== 0) return;
    const target = e.target as Element;
    // React bubbles clicks out of portals (menus, popovers); only clicks inside the card count.
    if (!e.currentTarget.contains(target) || target.closest(CARD_IGNORE)) return;
    if (window.getSelection()?.type === "Range") return;
    window.location.hash = to.startsWith("#") ? to : `#${to}`;
  };
  return (
    <div
      data-slot="card"
      className={cn(
        "rounded-(--card-radius) border border-border/60 bg-card/40 text-card-foreground shadow-xs/5",
        padded ? "px-5 py-[18px]" : "overflow-hidden",
        to &&
          // Hover only lightens the background; the border stays as it is (a brighter outline was too loud).
          "cursor-pointer transition-colors hover:bg-muted/30 has-[[data-card-link]:focus-visible]:bg-muted/30 has-[[data-card-link]:focus-visible]:ring-2 has-[[data-card-link]:focus-visible]:ring-ring",
        className,
      )}
      onClick={open}
      {...props}
    />
  );
}

/** The title link of a clickable card: the card's keyboard focus target (Enter opens it). The focus ring goes on the card. */
function CardLink({ className, ...props }: React.ComponentProps<"a">) {
  return <a data-card-link="" className={cn("truncate outline-none", className)} {...props} />;
}

type SectionProps = Omit<React.ComponentProps<"section">, "title"> & {
  title: React.ReactNode;
  /** Muted line beside the title ("Last 24 hours for all cameras"). */
  subtitle?: React.ReactNode;
  /** Muted line under the title ("Showing all 7 cameras"). */
  description?: React.ReactNode;
  /** Controls on the right of the heading: segmented toggle, small buttons, "See all" links. */
  tools?: React.ReactNode;
  /** The show-if rule of a section shown only sometimes, for Places (features/palette/placeRules.ts). */
  when?: string;
};

/**
 * A page section: heading row (title, subtitle, tools) over its body, 12px
 * apart. The title matches T3 Code's settings section titles (16px
 * semibold). The row aligns on baselines and the title takes the row's 28px
 * line, so the title and a 12px subtitle share one baseline. A
 * `description` sits under the title instead, making a two-line header the
 * whole body sits under (20px gap), with the tools aligned to its bottom. The title and
 * tools never wrap; a long subtitle truncates with an ellipsis (full text in
 * its tooltip) so the row stays one line. Every tool is 28px, the height of
 * the title's line: buttons take `SECTION_TOOL_SIZE` and Segmented its `tool`
 * size from context, so callers leave `size` off.
 */
function Section({ title, subtitle, description, tools, when: _when, className, children, ...props }: SectionProps) {
  return (
    <section data-slot="section" data-place={placeAnchor(title)} className={cn("flex flex-col", description ? "gap-5" : "gap-3", className)} {...props}>
      <div className={cn("flex min-h-7 min-w-0 gap-2.5", description ? "items-end" : "items-baseline")}>
        {description ? (
          <div className="flex min-w-0 flex-col">
            <h2 className="whitespace-nowrap font-semibold text-base text-foreground leading-7">{title}</h2>
            <p className="truncate text-muted-foreground text-xs">{description}</p>
          </div>
        ) : (
          <h2 className="shrink-0 whitespace-nowrap font-semibold text-base text-foreground leading-7">{title}</h2>
        )}
        {subtitle && (
          <span className="min-w-0 truncate text-muted-foreground text-xs" title={typeof subtitle === "string" ? subtitle : undefined}>
            {subtitle}
          </span>
        )}
        {tools && (
          <div className="ms-auto flex shrink-0 items-center gap-2">
            <ButtonSizeContext value={SECTION_TOOL_SIZE}>
              <SegmentedSizeContext value="tool">{tools}</SegmentedSizeContext>
            </ButtonSizeContext>
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

/** One centred muted sentence for an empty section body. */
function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("px-7 py-7 text-center text-[13px] text-muted-foreground", className)} {...props} />;
}

export { Card, CardLink, Empty, Section };
