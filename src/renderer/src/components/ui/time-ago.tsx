/**
 * A relative time ("16h ago", "Nov 3") whose tooltip gives the exact time in
 * the computer's time zone ("Tue, Oct 20, 2026, 9:41:07 AM EDT"). Use it
 * wherever a relative time is shown as text, so the precise time is a hover
 * away (docs/design/design-system.md, Numbers and copy). Ported from Mesh UI,
 * which shows times in the network's zone; cameras have none, so Cam UI uses
 * the computer's.
 */
import { formatRelative } from "../../../../core/format";

const EXACT = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});

/** The local zone, so relative dates ("Nov 3") fall on the computer's calendar day. */
const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function TimeAgo({ at, now, className }: { at: string | null | undefined; now: number; className?: string }) {
  const text = formatRelative(at, now, LOCAL_ZONE);
  const time = at ? Date.parse(at) : Number.NaN;
  if (!at || !Number.isFinite(time)) return <span className={className}>{text}</span>;
  return (
    <time dateTime={at} title={EXACT.format(time)} className={className}>
      {text}
    </time>
  );
}
