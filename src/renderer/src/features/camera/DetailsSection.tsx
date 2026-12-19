/**
 * The Details section of the Camera panel (docs/ux/pages/camera.md, Panel):
 * a key-value list from `camera.get` and `stream.status`. Model, Firmware,
 * IP address (mono, with a copy button), Wi-Fi signal (bars plus dBm),
 * Stream path ("LAN", "Wyze cloud, direct"), Why (the path's reason, also
 * while the camera is not playing), Resolution and Bitrate. A value the
 * camera does not report shows "-". `detailRows` is pure, so it is tested in node.
 */
import { Check, Copy } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { Card, Section } from "~/components/ui/card";
import { cn } from "~/lib/utils";
import { formatDbm, formatFps, formatKbps, formatResolution, MISSING } from "../../../../core/format";
import type { CameraView, StreamStatus } from "../../../../core/model";
import { PlaybackContext, type Playback } from "~/features/wall/playback";
import { pathReason, pathRouteText } from "~/features/wall/cameraState";

/** Wi-Fi bars, 0 to 4, from dBm: -55 and up 4, -65 3, -72 2, -80 1, below 0. */
export function signalBars(dbm: number | null): number {
  if (dbm === null || !Number.isFinite(dbm)) return 0;
  if (dbm >= -55) return 4;
  if (dbm >= -65) return 3;
  if (dbm >= -72) return 2;
  if (dbm >= -80) return 1;
  return 0;
}

/** "LAN", "LAN, relay", "Wyze cloud, direct": the route only while playing; "-" with no path. */
export function streamPathText(stream: StreamStatus | undefined): string {
  if (!stream?.path) return MISSING;
  return pathRouteText(stream.path, stream.state === "live" ? stream.route : null);
}

export type DetailRow = {
  label: string;
  value: string;
  /** Monospace, with a copy button when there is a value. */
  mono?: boolean;
  /** Wi-Fi bars before the value. */
  bars?: number;
  /** A sentence: wraps instead of truncating. */
  wrap?: boolean;
};

export function detailRows(camera: CameraView, stream: StreamStatus | undefined): DetailRow[] {
  const live = stream?.state === "live";
  const resolution = live ? formatResolution(stream.width, stream.height) : MISSING;
  const fps = live ? formatFps(stream.fps) : MISSING;
  const reason = pathReason(camera, stream);
  return [
    { label: "Model", value: camera.modelName || camera.model },
    { label: "Firmware", value: camera.firmware ?? MISSING },
    { label: "IP address", value: camera.lanIp ?? MISSING, mono: true },
    { label: "Wi-Fi signal", value: formatDbm(camera.signalDbm), bars: camera.signalDbm === null ? undefined : signalBars(camera.signalDbm) },
    { label: "Stream path", value: streamPathText(stream) },
    ...(reason ? [{ label: "Why", value: reason, wrap: true }] : []),
    { label: "Resolution", value: resolution === MISSING ? MISSING : fps === MISSING ? resolution : `${resolution}, ${fps}` },
    { label: "Bitrate", value: live ? formatKbps(stream.kbps) : MISSING },
  ];
}

export function playbackRows(player: Playback, now: number): DetailRow[] {
  const age = (at: number | null) => at === null ? MISSING : now - at < 1000 ? "Under 1 s ago" : `${Math.floor((now - at) / 1000)} s ago`;
  return [
    { label: "First picture", value: player.first === null ? MISSING : `${player.first} ms` },
    { label: "Displayed", value: player.fps === null ? MISSING : formatFps(player.fps) },
    { label: "Last received", value: age(player.receivedAt) },
    { label: "Last displayed", value: age(player.last) },
    { label: "Player packets lost", value: String(player.sample?.lost ?? MISSING) },
    { label: "Frames dropped", value: String(player.sample?.dropped ?? MISSING) },
    { label: "Player reconnects", value: String(player.reconnects) },
  ];
}

export function inputRows(stream?: StreamStatus): DetailRow[] {
  const input = stream?.input;
  const interval = input?.intervalMs;
  return [
    { label: "Incoming", value: [formatFps(stream?.fps ?? null), formatKbps(stream?.kbps ?? null)].filter(v => v !== MISSING).join(", ") || MISSING },
    { label: "Packets missing", value: String(input?.missing ?? MISSING) },
    { label: "Out of order", value: String(input?.reordered ?? MISSING) },
    { label: "Incomplete frames", value: String(input?.incomplete ?? MISSING) },
    { label: "Keyframes", value: String(input?.keyframes ?? MISSING) },
    { label: "Last keyframe interval", value: interval == null ? MISSING : (interval / 1000).toFixed(1) + " s" },
  ];
}

function PlaybackDetails({ stream }: { stream?: StreamStatus }) {
  const playback = useContext(PlaybackContext);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!playback) return;
    const timer = setInterval(() => {
      const time = performance.now();
      playback.tick(time);
      setNow(time);
    }, 1000);
    return () => clearInterval(timer);
  }, [playback]);
  if (!playback) return null;
  return (
    <div data-playback className="mt-4 border-t border-border pt-3">
      <h4 className="mb-2.5 text-sm font-medium">Camera feed</h4>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-[13px]">
        {inputRows(stream).map(row => (
          <div className="contents" key={row.label}>
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="text-right tabular-nums">{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">Estimates for this connection from the camera to the stream worker. Out-of-order packets can still arrive in time.</p>
      {!!stream?.history?.length && (
        <>
          <h4 className="mb-2.5 mt-4 text-sm font-medium">Recent connections</h4>
          <ul className="space-y-1 text-xs">
            {stream.history.map(({ at, event }) => (
              <li key={at + event} className="flex justify-between gap-2">
                <span className="capitalize">{event.replaceAll("_", " ")}</span>
                <time className="tabular-nums text-muted-foreground" dateTime={at}>{new Date(at).toLocaleTimeString()}</time>
              </li>
            ))}
          </ul>
        </>
      )}
      <h4 className="mb-2.5 mt-4 border-t border-border pt-3 text-sm font-medium">Playback</h4>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-[13px]">
        {playbackRows(playback, now).map(row => (
          <div className="contents" key={row.label}>
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="text-right tabular-nums">{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">Loss and drops cover the current connection from the stream worker to this player.</p>
    </div>
  );
}

export function DetailsSection({ camera, stream }: { camera: CameraView; stream: StreamStatus | undefined }) {
  const offline = (stream?.state ?? camera.state) === "offline";
  return (
    <Section title="Details" description={offline ? "Offline. Showing last reported network details." : undefined}>
      <Card padded data-camera-details="">
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5 text-[13px]">
          {detailRows(camera, stream).map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className={cn("m-0 flex min-w-0 items-center gap-1.5 text-foreground", row.mono && "font-mono text-[12.5px]")}>
                {row.bars !== undefined && <SignalBars n={row.bars} />}
                <span className={cn("min-w-0", row.wrap ? "text-pretty text-muted-foreground text-xs leading-snug" : "truncate")}>{row.value}</span>
                {row.mono && row.value !== MISSING && <CopyButton value={row.value} label={row.label} />}
              </dd>
            </div>
          ))}
        </dl>
        <PlaybackDetails stream={stream} />
      </Card>
    </Section>
  );
}

/** Four rising bars, the first `n` lit. */
function SignalBars({ n }: { n: number }) {
  return (
    <span aria-hidden className="inline-flex h-3 shrink-0 items-end gap-[2px]">
      {[0, 1, 2, 3].map((i) => (
        <i key={i} className={cn("w-[3px] rounded-[1px]", i < n ? "bg-foreground/80" : "bg-foreground/15")} style={{ height: `${4 + i * 2.5}px` }} />
      ))}
    </span>
  );
}

/** A small ghost copy button; a check shows for a moment after copying. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => {})}
      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3"
    >
      {copied ? <Check /> : <Copy />}
    </button>
  );
}
