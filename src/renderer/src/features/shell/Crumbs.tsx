/**
 * The topbar crumbs (docs/ux/overview.md#topbar), as T3 Code's breadcrumb
 * and Mesh UI's topbar: "Cameras", "Cameras / Front door", "Cameras /
 * Events", "Settings". Earlier crumbs are muted links (foreground on hover),
 * the separator `text-icon-muted`, the last crumb `text-foreground`. A view
 * can replace the last crumb (Camera names its camera, with its switcher)
 * and fill the subtitle after it with live data from its main query; both
 * are portals into the slots this renders (TopBar.tsx).
 */
import { Link } from "~/app/router";
import { type RouteDef, routeById } from "~/app/routes";

/** A crumb that links somewhere: muted, foreground on hover, as T3 Code's project crumb. */
const CRUMB_LINK =
  "no-drag min-w-0 truncate rounded-sm transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

type CrumbsProps = {
  route: RouteDef;
  /** Where a view portals its own last crumb (TopBarTitle). */
  titleRef: (el: HTMLElement | null) => void;
  /** Where a view portals its subtitle (TopBarSubtitle). */
  subtitleRef: (el: HTMLElement | null) => void;
};

export function Crumbs({ route, titleRef, subtitleRef }: CrumbsProps) {
  const parent = route.parent ? routeById(route.parent) : null;
  // Detail views (a camera) show nothing until the view names itself, rather than flashing "Camera" first.
  const detail = route.path.includes(":") && parent !== null;
  return (
    <nav aria-label="Breadcrumb" className="ms-1.5 flex min-w-0 items-baseline gap-3">
      <ol className="m-0 flex min-w-0 max-w-full shrink-0 list-none items-center gap-3 p-0 font-medium text-sm">
        {parent && (
          <>
            <li className="flex shrink-0 items-center text-muted-foreground">
              <Link to={parent.path} className={CRUMB_LINK}>
                {parent.title}
              </Link>
            </li>
            <li aria-hidden className="flex shrink-0 items-center text-icon-muted">
              /
            </li>
          </>
        )}
        <li aria-current="page" className="flex min-w-0 items-center text-foreground">
          <h1 className="flex min-w-0 font-medium text-sm">
            <span ref={titleRef} className="peer truncate empty:hidden" />
            {!detail && <span className="truncate peer-[:not(:empty)]:hidden">{route.title}</span>}
          </h1>
        </li>
      </ol>
      {/* The crumbs keep their width (up to the whole bar) and the subtitle gives way, so a long one never squeezes the title. */}
      <span ref={subtitleRef} className="min-w-0 truncate whitespace-nowrap text-muted-foreground text-xs empty:hidden" />
    </nav>
  );
}
