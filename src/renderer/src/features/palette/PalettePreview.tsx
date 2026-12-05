/**
 * The palette preview (docs/ux/pages/command-palette.md, Preview panel),
 * ported from Mesh UI: what the selected result is, its params form, and the
 * same call as a CLI line and an MCP tool call, so every surface reads the
 * same. A camera shows its picture, state and quick actions. After a command
 * runs, its result JSON shows under the MCP call. Confirms open in a dialog
 * over the palette (CommandPalette).
 */
import { ArrowRight, Bell, Check, Copy, Maximize2, Play } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { CameraStatus } from "~/components/ui/status";
import type { ExecuteResult } from "../../../../core/errors";
import { DEMO_IDS } from "../../../../core/demo/fixtures";
import { SCENE_IDS, type SceneId, sceneDataUrl } from "../../../../core/demo/scenes";
import type { CameraView } from "../../../../core/model";
import { cn } from "~/lib/utils";
import { EffectTag, Keys } from "./PaletteResults";
import { type EntityOptions, ParamsForm } from "./ParamsForm";
import { type CameraItem, cliLine, type Item, mcpCall, needsConfirm, type ParamField } from "./search";

export type RunState = { running: boolean; result: ExecuteResult | null };

type Props = {
  item: Item;
  fields: ReadonlyArray<ParamField>;
  /** Everything in the form, defaults included. */
  values: Record<string, unknown>;
  /** What the CLI and MCP lines show: only the params the user chose. */
  chosen: Record<string, unknown>;
  onValuesChange: (values: Record<string, unknown>) => void;
  errors: Record<string, string>;
  entities: EntityOptions;
  run: RunState;
  onRun: () => void;
  /** Runs the selected camera's details read (`camera.get`) and shows the result in line. */
  onRunDetails: () => void;
  /** Goes to a path (a camera's quick actions). */
  onGo: (path: string) => void;
  /** Why the run button is disabled, or null. */
  blocked: string | null;
  /** Whether the command line's and MCP's levels allow a camera's details read. */
  details: { cli: boolean; mcp: boolean };
  runLabel: string;
  onCopy: () => Promise<boolean>;
  /** The copy shortcut's keys, for the hint beside the MCP tool. */
  copyKeys: ReadonlyArray<string>;
};

export function PalettePreview(props: Props) {
  const { item } = props;
  const canRun = item.kind !== "command" || item.cli || item.windowOnly;
  return (
    // The panel's own background and corners come from its frame in CommandPalette (the sidebar colour).
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-fade-y flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4">
        {item.kind === "command" ? (
          <CommandPreview {...props} item={item} />
        ) : item.kind === "camera" ? (
          <CameraPreview {...props} item={item} />
        ) : (
          <PlacePreview item={item} />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 px-5 py-3">
        {/* A command the command line's level does not allow has no Run: the palette runs it as the CLI would. */}
        {canRun && (
          <span title={props.blocked ?? undefined} className="inline-flex">
            {/* Outline: the palette has no call to action, so nothing in it is a filled button. */}
            <Button size="sm" variant="outline" onClick={props.onRun} disabled={props.blocked !== null || props.run.running}>
              {/* Play runs a command; an arrow goes to a place or camera. */}
              {item.kind === "command" ? <Play /> : <ArrowRight />}
              {props.runLabel}
            </Button>
          </span>
        )}
        {!canRun && <span className="text-muted-foreground text-xs">{props.blocked}.</span>}
        {/* A camera also runs its details read in line; Enter still opens it. */}
        {item.kind === "camera" && props.details.cli && (
          <Button size="sm" variant="outline" onClick={props.onRunDetails} disabled={props.run.running}>
            <Play />
            Run command
          </Button>
        )}
      </div>
    </div>
  );
}

/** A run's result under the MCP tool call: "Running...", then the envelope as the CLI prints it. */
function RunResult({ run }: { run: RunState }) {
  return (
    <>
      {run.running && <p className="mt-1.5 text-muted-foreground text-xs">Running...</p>}
      {run.result && (
        <pre
          data-selectable
          className="m-0 mt-1.5 max-h-80 overflow-auto whitespace-pre rounded-[10px] bg-muted px-3 py-2.5 font-mono text-[11px] text-foreground/85 leading-[1.5]"
        >
          <span className="text-muted-foreground/70">{"// the same result the CLI and agents get\n"}</span>
          {JSON.stringify(run.result, null, 2)}
        </pre>
      )}
    </>
  );
}

function Label({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    // A sub heading in the panel: normal case in the text colour, as section titles are (never uppercase).
    <div className="mb-1.5 flex min-h-5 items-center gap-2 font-medium text-[13px] text-foreground">
      {children}
      {right && <span className="ms-auto flex items-center gap-1.5 font-normal text-muted-foreground text-xs">{right}</span>}
    </div>
  );
}

function Code({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre
      data-selectable
      className={cn(
        "m-0 whitespace-pre-wrap break-words rounded-[10px] bg-muted px-3 py-2.5 font-mono text-[11.5px] text-muted-foreground leading-[1.55]",
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** The CLI line with its copy button, and the MCP tool call, for one call. */
function Calls({
  id,
  params,
  effect,
  cli,
  mcp,
  onCopy,
  copyKeys,
}: {
  id: string;
  params: Record<string, unknown>;
  effect: Parameters<typeof cliLine>[2];
  cli: boolean;
  mcp: boolean;
  onCopy: () => Promise<boolean>;
  copyKeys: ReadonlyArray<string>;
}) {
  const [copied, setCopied] = useState(false);
  const call = mcpCall(id, params, effect);
  return (
    <>
      {cli && (
        <div>
          <Label
            right={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Copy command"
                title="Copy command"
                onClick={async () => {
                  if (await onCopy()) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            }
          >
            Command line
          </Label>
          <Code>
            <span className="select-none text-muted-foreground/70">$ </span>
            {cliLine(id, params, effect)}
          </Code>
        </div>
      )}
      {mcp && (
        <div>
          <Label right={cli ? <><Keys keys={copyKeys} /> Copy</> : undefined}>
            MCP tool <span className="font-mono font-normal text-muted-foreground text-xs">{call.name}</span>
          </Label>
          <Code>{JSON.stringify(call)}</Code>
        </div>
      )}
    </>
  );
}

function CommandPreview({ item, fields, values, chosen, onValuesChange, errors, entities, run, onCopy, copyKeys }: Props & { item: Extract<Item, { kind: "command" }> }) {
  const { info } = item;
  const confirmNote = needsConfirm(info.effect)
    ? "Asks first, and needs confirm: true on every surface."
    : info.confirmsWhen
      ? "Asks first when the change would stop a camera watching."
      : info.effect === "query"
        ? "Read-only."
        : "Reversible, no confirm needed.";

  return (
    <>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 truncate font-semibold text-base">{item.label}</span>
          <EffectTag effect={info.effect} className="ms-auto" />
        </div>
        <div className="mt-1 truncate font-mono text-muted-foreground text-xs">{info.id}</div>
      </div>
      <p className="-mt-1 text-[13px] text-muted-foreground">
        {info.description ? `${info.description} ` : ""}
        {confirmNote}
        {item.unavailable && ` Can't run here: ${item.unavailable}.`}
        {item.windowOnly && " Only in the Cam UI window."}
      </p>

      <div data-params>
        <Label>Params</Label>
        <ParamsForm key={item.key} fields={fields} values={values} onChange={onValuesChange} errors={errors} entities={entities} />
      </div>

      <Calls id={info.id} params={chosen} effect={info.effect} cli={item.cli} mcp={item.mcp} onCopy={onCopy} copyKeys={copyKeys} />
      <RunResult run={run} />
    </>
  );
}

/** Demo cameras in fixture order match the scenes in order; any other camera gets one from its id. */
const DEMO_SCENE = new Map<string, SceneId>(Object.values(DEMO_IDS).map((id, i) => [id, SCENE_IDS[i % SCENE_IDS.length] as SceneId]));

/** The placeholder picture for a camera until real snapshots arrive (M2): its demo scene. */
export function sceneFor(camera: Pick<CameraView, "id">): SceneId {
  const demo = DEMO_SCENE.get(camera.id);
  if (demo) return demo;
  let h = 0;
  for (const ch of camera.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SCENE_IDS[h % SCENE_IDS.length] as SceneId;
}

const scenes = new Map<string, string>();
/** Scene pictures are built once per camera and kept in memory, never per keystroke. */
function scenePicture(camera: CameraView): string {
  const key = `${camera.id}|${camera.settings.nightVision === "on" ? "n" : "d"}`;
  let url = scenes.get(key);
  if (!url) {
    url = sceneDataUrl(sceneFor(camera), { night: camera.settings.nightVision === "on", label: camera.displayName });
    scenes.set(key, url);
  }
  return url;
}

function CameraPreview({ item, run, details, onGo, onCopy, copyKeys }: Props & { item: CameraItem }) {
  const c = item.camera;
  const showPicture = c.state !== "offline" && c.state !== "off";
  return (
    <>
      <div className="relative aspect-video w-full overflow-hidden rounded-(--card-radius) bg-muted">
        {showPicture ? (
          <img src={scenePicture(c)} alt={`${item.label} placeholder picture`} className="size-full object-cover" draggable={false} />
        ) : (
          <div className="grid size-full place-items-center text-muted-foreground text-xs">{c.state === "off" ? "Camera off" : "Offline"}</div>
        )}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate font-semibold text-base">{item.label}</span>
          <CameraStatus state={c.state} className="ms-auto" />
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">
          Opens the camera. {[c.modelName, c.group ? `in ${c.group}` : null, c.hidden ? "hidden from the wall" : null].filter(Boolean).join(", ")}.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" variant="outline" onClick={() => onGo(`/camera/${encodeURIComponent(c.id)}`)}>
          <Maximize2 />
          Open
        </Button>
        <Button size="xs" variant="outline" onClick={() => onGo("/events")}>
          <Bell />
          Events
        </Button>
      </div>
      <Calls id="camera.get" params={{ camera: item.label }} effect="query" cli={details.cli} mcp={details.mcp} onCopy={onCopy} copyKeys={copyKeys} />
      <RunResult run={run} />
    </>
  );
}

function PlacePreview({ item }: { item: Extract<Item, { kind: "page" }> }) {
  const what = item.place === "section" ? "Section" : item.place === "setting" ? "Setting" : "View";
  return (
    <>
      <div className="min-w-0">
        <span className="block truncate font-semibold text-base">{item.label}</span>
        <div className="mt-1 truncate text-muted-foreground text-xs">
          {what}
          {item.context ? ` · ${item.context}` : ""}
          {!item.anchor ? ` · #${item.path}` : ""}
        </div>
      </div>
      <p className="text-[13px] text-muted-foreground">{item.anchor ? `Opens ${item.context} at ${item.label}.` : `Opens ${item.label}.`}</p>
    </>
  );
}
