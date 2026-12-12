/**
 * The selected event (docs/ux/pages/events.md#list-and-player): its clip
 * from `cam-media://` (plays on select, muted, with the browser's controls
 * so it can seek), then type, camera, time and length, **Save clip**
 * (`event.clip.save` into the snapshot folder) and **Open camera**. An
 * event without a clip shows its thumbnail.
 *
 * Test hooks (M5.11's e2e): the `<video>` is named "Event clip" with
 * `data-testid="event-player"`; the buttons are "Save clip" and "Open camera".
 */
import { Cctv, Download } from "lucide-react";
import { useState } from "react";

import { Link, pathFor } from "~/app/router";
import { execute } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { toast } from "~/components/ui/toast";
import { EVENT_TYPE_LABEL } from "~/lib/chartColors";
import { formatDuration } from "../../../../core/format";
import type { EventView, SavedClip } from "../../../../core/model";
import type { ExecuteResult } from "../../../../shared/types";
import { EventImage, exactTime, mediaRef, TypeDot } from "./EventList";

/** The toast for one Save clip. Pure, for tests. */
export function saveClipToast(res: ExecuteResult<SavedClip>): { kind: "success" | "error"; title: string; detail?: string } {
  if (!res.ok) return { kind: "error", title: "Couldn't save the clip", detail: res.error.message };
  return { kind: "success", title: "Saved clip", detail: res.result.path };
}

/** Saves an event's clip to the snapshot folder, with its toast. */
export async function saveClip(event: Pick<EventView, "id">): Promise<ExecuteResult<SavedClip>> {
  const res = await execute<SavedClip>("event.clip.save", { event: event.id });
  const t = saveClipToast(res);
  if (t.kind === "error") toast.error(t.title, t.detail ? { detail: t.detail } : {});
  else toast.success(t.title, t.detail ? { detail: t.detail } : {});
  return res;
}

export function EventPlayer({ event, model, clips, now }: { event: EventView; model: string | null; clips: boolean; now: number }) {
  const [clipFailed, setClipFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const hasClip = event.hasClip && clips;
  const save = async () => {
    setSaving(true);
    try {
      await saveClip(event);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-muted shadow-[0_0_0_1px_var(--color-border)]">
        {hasClip && !clipFailed ? (
          // A new key per event: the element restarts, so it plays from the top on select.
          <video
            key={event.id}
            src={mediaRef(event.id, "clip")}
            poster={mediaRef(event.id, "thumbnail")}
            onError={() => setClipFailed(true)}
            autoPlay
            muted
            controls
            playsInline
            aria-label="Event clip"
            data-testid="event-player"
            className="size-full object-contain"
          />
        ) : (
          <EventImage key={event.id} id={event.id} large />
        )}
      </div>
      {clipFailed && <div data-testid="clip-error" className="mt-2 flex items-center gap-2 text-muted-foreground text-xs">
        Couldn't play this clip.
        <Button size="sm" variant="outline" onClick={() => setClipFailed(false)}>Retry clip</Button>
      </div>}
      <div className="mt-4 flex items-center gap-1.5 text-sm">
        <TypeDot type={event.type} />
        <span className="font-medium">{EVENT_TYPE_LABEL[event.type]}</span>
        <span className="truncate text-muted-foreground">at {event.name}</span>
      </div>
      <dl className="mt-3.5 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Time</dt>
        <dd className="tabular-nums">{exactTime(Date.parse(event.at), now)}</dd>
        <dt className="text-muted-foreground">Length</dt>
        <dd className="tabular-nums">{hasClip ? formatDuration(event.durationSec) : "No clip"}</dd>
        <dt className="text-muted-foreground">Camera</dt>
        <dd className="truncate">{model ? `${event.name} · ${model}` : event.name}</dd>
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {hasClip && (
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void save()}>
            <Download />
            Save clip
          </Button>
        )}
        <Button variant="outline" size="sm" render={<Link to={pathFor("camera", { id: event.camera })} />}>
          <Cctv />
          Open camera
        </Button>
      </div>
    </div>
  );
}
