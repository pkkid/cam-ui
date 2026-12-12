import { ChevronRight } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Card, Empty } from "~/components/ui/card";
import type { Category, Destination } from "./search";

/** Normal Tab order plus arrow navigation between results. */
export function Navigation({ results, open, focusSearch }: {
  results: Category[];
  open: (id: Destination) => void;
  focusSearch: () => void;
}) {
  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: results.length - 1 }[e.key];
    if (next === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (next < 0) focusSearch();
    else e.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
  };
  return (
    <nav aria-label="Camera settings">
      <Card className="divide-y divide-border/50">
        {results.length === 0 && <Empty role="status">No matching settings on this camera.</Empty>}
        {results.map(({ id, icon: Icon, title, description }, index) => (
          <button key={id} type="button" data-category={id} onClick={() => open(id)} onKeyDown={e => move(e, index)}
            className="flex min-h-14 w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-start outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <Icon aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium">{title}</span>
              <span className="text-xs text-muted-foreground">{description}</span>
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </Card>
    </nav>
  );
}
