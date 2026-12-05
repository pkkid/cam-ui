/**
 * The command palette (docs/ux/pages/command-palette.md, mockup
 * 06-command-palette), ported from Mesh UI: one search over every registry
 * command, camera and Settings place, with a preview that shows the same call
 * as a CLI line and an MCP tool call.
 *
 * Opened by its shortcut (F1 by default, the `palette.open` action, which the
 * topbar search runs too) or by typing `>` outside a text field. It is a
 * surface like the CLI: commands come from `window.cam.commands()` and run
 * through `window.cam.execute`; nothing here knows what a command does.
 * Cameras and places navigate. Queries run and show their result; anything
 * else runs through `performRun` (search.ts): when the engine answers
 * `needs_confirm`, a confirm dialog nested over the palette asks with the
 * engine's own words, and only then does it run with `confirm: true`.
 */
import { Search, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { navigate, pathFor } from "~/app/router";
import { ROUTES } from "~/app/routes";
import { affectedBy, execute, invalidate, useCommands, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { toast } from "~/components/ui/toast";
import { revealPlace } from "~/lib/places";
import { isMac, useShortcut } from "~/lib/shortcuts";
import PLACES from "virtual:places";
import type { ExecuteResult } from "../../../../core/errors";
import type { AppSettings, AuthStatus, CameraView } from "../../../../core/model";
import { KIND_LABEL, Keys, PaletteResults, useCommandIcons } from "./PaletteResults";
import type { EntityOptions } from "./ParamsForm";
import { PalettePreview, type RunState } from "./PalettePreview";
import { placeShown, usePlaceContext } from "./placeRules";
import {
  type Access,
  camerasFor,
  cameraItems,
  chosenParams,
  cliLine,
  cliRefusal,
  commandItems,
  defaultParams,
  type Item,
  KINDS,
  missingRequired,
  pageItems,
  paramFields,
  performRun,
  placeItems,
  type RunAsk,
  runRequest,
  type Scope,
  search,
  surfacesFor,
  validateParams,
} from "./search";

// ---------------------------------------------------------------------------
// Open state, shared with the topbar search

let isOpen = false;
const listeners = new Set<() => void>();
const setOpen = (open: boolean) => {
  isOpen = open;
  listeners.forEach((l) => l());
};

/** What the palette shows when it opens again: the last query, scope and selection. */
let memory: { query: string; scope: Scope; selected: string | null } = { query: "", scope: "all", selected: null };
/** Commands run from the palette in this session, newest first. */
const recent: string[] = [];

/** Opens the palette; a query replaces the last one (`openPalette(">camera.")`). */
export function openPalette(query?: string): void {
  if (query !== undefined) memory = { ...memory, query, selected: null };
  setOpen(true);
}

/** Whether a key press lands in something that takes text (where `>` is just a character). */
const inTextField = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

/** Mounted once in the shell. Its shortcut (F1 by default, Settings > Keyboard shortcuts) toggles it. */
export function CommandPalette() {
  const open = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => isOpen,
  );

  useShortcut("palette.open", () => setOpen(!isOpen));

  // `>` outside a text field opens the palette on commands by id (docs/ux/overview.md, Command palette).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (isOpen || e.key !== ">" || e.ctrlKey || e.metaKey || e.altKey || inTextField(e.target)) return;
      if (document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) return;
      e.preventDefault();
      openPalette(">");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    // Only Esc and the close button close it, never a click outside. Esc with focus anywhere but the search box
    // first takes focus back to the search box; a second Esc closes.
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") {
          const input = document.querySelector<HTMLInputElement>("[data-palette-input]");
          if (input && document.activeElement !== input) {
            details.cancel();
            input.focus();
            return;
          }
        }
        setOpen(next);
      }}
    >
      <DialogPopup
        placement="palette"
        showCloseButton={false}
        aria-label="Command palette"
        // Exactly the main content's surface: the flat canvas.
        className="h-[min(640px,calc(100vh-80px))] w-[min(1000px,calc(100vw-48px))] overflow-hidden bg-background"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <PaletteBody close={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}

const STALE_MS = 60_000;

/** Copies text; the app denies web permission checks, so it falls back to a selected textarea. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.append(el);
    el.select();
    try {
      return document.execCommand("copy");
    } finally {
      el.remove();
    }
  }
}

function PaletteBody({ close }: { close: () => void }) {
  const [query, setQuery] = useState(memory.query);
  const [scope, setScope] = useState<Scope>(memory.scope);
  const [selected, setSelected] = useState<string | null>(memory.selected);
  const inputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  // Data: the registry, the cameras (cached from the wall's own poll) and the access levels.
  useCommandIcons();
  const registry = useCommands();
  const auth = useQuery<AuthStatus>("auth.status");
  const signedIn = auth.data ? auth.data.signedIn || auth.data.demo : true;
  const cameras = useQuery<CameraView[]>("camera.list", undefined, { enabled: signedIn });
  // The command line and MCP access levels: commands neither allows are not listed, the preview shows only the
  // calls each allows, and Run follows the command line's level (the palette runs a command as the CLI would).
  const settings = useQuery<AppSettings>("app.settings.get");
  const access: Access | undefined = settings.data
    ? { cli: settings.data.cliAccess, mcp: settings.data.mcpAccess, secrets: settings.data.revealSecrets === true, images: settings.data.allowImages === true }
    : undefined;
  const accessKey = access ? `${access.cli}|${access.mcp}|${access.secrets}|${access.images}` : "";
  /** What each surface may do for a camera's details read (`camera.get`, a query). */
  const details = surfacesFor({ effect: "query", sensitive: null, access: null, surfaces: ["ui", "cli", "mcp"] }, access);

  // Refetch the camera list when it is older than a minute as the palette opens.
  useEffect(() => {
    if (cameras.fetchedAt !== null && Date.now() - cameras.fetchedAt > STALE_MS) void cameras.refetch();
    // Only on open.
  }, []);

  // What the show-if rules read: cached reads the views share; a cold one is read once on open, never per keystroke.
  const placeCtx = usePlaceContext(true);

  const sources = useMemo(() => {
    const list = cameras.data ?? null;
    return {
      commands: commandItems(registry ?? [], { signedIn, access, cameras: list }),
      cameras: signedIn ? cameraItems(list) : [],
      // Places: the views, then every Settings section and row the view would show now (placeRules.ts).
      pages: [...pageItems(ROUTES), ...placeItems(PLACES, ROUTES, (rule) => placeShown(rule, placeCtx))],
      recent,
    };
    // accessKey stands for access, a new object each render.
  }, [registry, signedIn, cameras.data, placeCtx.auth, placeCtx.settings, accessKey]);

  const result = useMemo(() => search(query, sources, scope), [query, sources, scope]);
  const hit = result.flat.find((h) => h.item.key === selected) ?? result.flat[0] ?? null;
  const item = hit?.item ?? null;

  useEffect(() => {
    memory = { query, scope, selected: item?.key ?? null };
  }, [query, scope, item?.key]);

  // Params for the selected command: defaults and preset, reset when the selection changes.
  const fields = useMemo(() => (item?.kind === "command" ? paramFields(item.info.params) : []), [item]);
  const [form, setForm] = useState<{ key: string | null; values: Record<string, unknown> }>({ key: null, values: {} });
  const values = form.key === item?.key ? form.values : item?.kind === "command" ? defaultParams(item.info.params, item.params) : {};
  const setValues = (v: Record<string, unknown>) => setForm({ key: item?.key ?? null, values: v });
  const chosen = item?.kind === "command" ? chosenParams(item.info.params, values) : {};
  const missing = item?.kind === "command" ? missingRequired(item.info.params, chosen) : [];
  // A required field nobody has filled in yet is marked, not an error message.
  const errors = Object.fromEntries(
    Object.entries(item?.kind === "command" ? validateParams(item.info.params, chosen) : {}).filter(([k]) => !missing.includes(k)),
  );

  const [run, setRun] = useState<{ key: string | null; state: RunState }>({ key: null, state: { running: false, result: null } });
  const runState = run.key === item?.key ? run.state : { running: false, result: null };

  // The camera picker lists the cameras that can run the selected command, by name (as the CLI takes it) unless
  // two share a name; then by id.
  const needs = item?.kind === "command" ? item.info.needs : null;
  const entities: EntityOptions = useMemo(() => {
    const list = camerasFor({ needs }, cameras.data ?? []);
    const seen = new Map<string, number>();
    for (const c of list) seen.set(c.displayName.toLowerCase(), (seen.get(c.displayName.toLowerCase()) ?? 0) + 1);
    return {
      camera: list.map((c) => {
        const dup = (seen.get(c.displayName.toLowerCase()) ?? 0) > 1;
        return { value: dup ? c.id : c.displayName, label: dup ? `${c.displayName} (${c.id})` : c.displayName, hint: c.modelName };
      }),
    };
  }, [cameras.data, needs]);

  const blocked =
    item === null
      ? "Nothing selected"
      : item.kind !== "command"
        ? null
        : !item.cli && !item.windowOnly
          ? cliRefusal(access)
          : (item.unavailable ?? (missing.length > 0 ? `Set ${missing.join(", ")} first` : Object.keys(errors).length > 0 ? "Fix the params first" : null));

  // A command that asks first ends in an ellipsis; a query runs at once.
  const runLabel =
    !item || item.kind === "command" ? (item && (item.info.effect === "disruptive" || item.info.effect === "destructive") ? "Run command…" : "Run command") : `Go to ${item.label}`;

  // The nested confirm: one at a time, answered by its dialog or dropped when the selection moves on.
  const [ask, setAsk] = useState<{ key: string; ask: RunAsk; answer: (ok: boolean) => void } | null>(null);
  const answer = useCallback(
    (ok: boolean) => {
      ask?.answer(ok);
      setAsk(null);
      inputRef.current?.focus(); // the confirm had focus; keep the keyboard on the palette
    },
    [ask],
  );
  useEffect(() => {
    if (ask && ask.key !== item?.key) answer(false);
  }, [item?.key, ask, answer]);
  const busy = runState.running || ask !== null;

  const remember = (key: string) => recent.splice(0, recent.length, key, ...recent.filter((k) => k !== key).slice(0, 9));

  const go = (path: string) => {
    close();
    navigate(path);
  };

  const runItem = async (target: Item | null) => {
    if (!target) return;
    if (target.kind === "page") {
      go(target.path);
      // A section or row: scroll to it once its view draws it, and brighten it briefly.
      if (target.anchor) revealPlace(target.anchor);
      return;
    }
    if (target.kind === "camera") return go(pathFor("camera", { id: target.id }));
    if (target !== item || blocked !== null || busy) return; // rows other than the selected one run after being selected
    const key = target.key;
    setRun({ key, state: { running: true, result: null } });
    const res: ExecuteResult | null = await performRun(runRequest(target.info, chosen, fields), {
      execute: (id, params) => execute(id, params),
      ask: (a) => new Promise<boolean>((resolve) => setAsk({ key, ask: a, answer: resolve })),
      notify: toast,
    });
    if (res?.ok && target.info.effect !== "query") invalidate(affectedBy(target.info.id));
    if (res) remember(key);
    setRun((r) => (r.key === key ? { key, state: { running: false, result: res } } : r));
  };

  /** Runs the selected camera's details read (`camera.get`) in line, as a query command runs. */
  const runDetails = async () => {
    if (item?.kind !== "camera" || !details.cli) return;
    const key = item.key;
    setRun({ key, state: { running: true, result: null } });
    const res = await execute("camera.get", { camera: item.label });
    setRun((r) => (r.key === key ? { key, state: { running: false, result: res } } : r));
  };

  /** The highlighted result's CLI line: the command with its chosen params, or a camera's details read. */
  const copyCli = async (): Promise<boolean> => {
    let line: string | null = null;
    if (item?.kind === "command") line = item.cli ? cliLine(item.info.id, chosen, item.info.effect) : null;
    else if (item?.kind === "camera" && details.cli) line = cliLine("camera.get", { camera: item.label }, "query");
    if (line === null) return false; // a place has no command, and the command line's level may not allow it
    const ok = await copyText(line).catch(() => false);
    if (ok) toast.success("Copied the CLI command");
    else toast.error("Couldn't copy", { detail: "The clipboard refused the text." });
    return ok;
  };

  const move = (step: number) => {
    const list = result.flat;
    if (list.length === 0) return;
    const at = item ? list.findIndex((h) => h.item.key === item.key) : -1;
    const next = list[(at + step + list.length) % list.length];
    if (next) setSelected(next.item.key);
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      void runItem(item);
    } else if (e.key === "Tab" && !e.shiftKey) {
      const first = previewRef.current?.querySelector<HTMLElement>("[data-params] :is(input, select, button, [role=combobox]):not(:disabled)");
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  /**
   * Ctrl+Shift+C (Cmd+Shift+C) copies the highlighted result's CLI line whenever the palette is open, wherever focus
   * is. Plain Ctrl+C is the system copy and is never taken over.
   */
  const mac = isMac();
  const copyRef = useRef(copyCli);
  copyRef.current = copyCli;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!((mac ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "c")) return;
      e.preventDefault();
      void copyRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [mac]);
  const copyKeys = mac ? ["⌘", "⇧", "C"] : ["Ctrl", "⇧", "C"];

  // Enter in a params field runs too (not on buttons, which have their own Enter).
  const onPreviewKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.key === "Enter" && (t.tagName === "INPUT" || t.tagName === "SELECT")) {
      e.preventDefault();
      void runItem(item);
    }
  };

  const chips: { scope: Scope; label: string; count: number }[] = [
    { scope: "all", label: "All", count: result.total },
    ...KINDS.filter((k) => result.mode === "text" || k === "command").map((k) => ({ scope: k as Scope, label: KIND_LABEL[k], count: result.counts[k] })),
  ];

  // An id search ("camera.") shows commands only; "All" then reads as the active scope unless Commands is picked.
  const activeScope: Scope = result.mode === "id" && scope !== "command" ? "all" : scope;
  const camerasLoading =
    signedIn && cameras.data === undefined && result.mode === "text" && query.trim() !== "" && (scope === "all" || scope === "camera");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[58px] shrink-0 items-center gap-3 px-[18px]">
        <Search className="size-[18px] shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          data-palette-input=""
          autoFocus
          onFocus={(e) => {
            // `>` opens on an id search: the caret goes after it instead of selecting it.
            const el = e.currentTarget;
            if (el.value === ">") el.setSelectionRange(1, 1);
            else el.select();
          }}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(null);
          }}
          onKeyDown={onInputKey}
          placeholder="Search commands, cameras and places"
          aria-label="Search or run a command"
          role="combobox"
          aria-expanded
          aria-controls="palette-results"
          aria-activedescendant={item ? `palette-${item.key}` : undefined}
          className="min-w-0 flex-1 bg-transparent font-medium text-[17px] outline-none placeholder:font-normal placeholder:text-muted-foreground/70"
        />
        <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">
          {result.total} {result.total === 1 ? "result" : "results"}
        </span>
        {/* Search in: a dropdown (calmer than a row of pills), each kind with its count. */}
        <Select
          items={chips.map((c) => ({ value: c.scope, label: c.label }))}
          value={activeScope}
          onValueChange={(v) => {
            if (!v) return;
            setScope(v as Scope);
            setSelected(null);
          }}
          // Picking a scope or Esc closes the list: typing goes on in the search box. The dropdown hands focus back to
          // its trigger as it closes, so this waits a frame and takes it after.
          onOpenChange={(open) => {
            if (!open) requestAnimationFrame(() => inputRef.current?.focus());
          }}
        >
          <SelectTrigger size="tool" className="w-36 shrink-0" aria-label="Search in">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {chips.map((c) => (
              <SelectItem key={c.scope} value={c.scope}>
                <span className="flex w-full items-center gap-2">
                  <span className="flex-1">{c.label}</span>
                  <span className="text-muted-foreground tabular-nums">{c.count}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button size="icon-sm" variant="ghost-muted" aria-label="Close" title="Close (Esc)" onClick={close}>
          <X />
        </Button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_400px]" id="palette-results">
        <PaletteResults
          groups={result.groups}
          counts={result.counts}
          selectedKey={item?.key ?? null}
          onSelect={setSelected}
          onRun={(key) => {
            const target = result.flat.find((h) => h.item.key === key)?.item ?? null;
            if (target && target.kind !== "command") void runItem(target);
            else setSelected(key);
          }}
          loading={camerasLoading}
          empty={result.total === 0 && registry !== null && !camerasLoading}
        />
        {/* The preview is its own panel running to the palette's right and bottom edges, in the sidebar's surface. */}
        <div
          ref={previewRef}
          onKeyDown={onPreviewKey}
          data-sidebar-surface=""
          className="ms-2.5 flex min-h-0 flex-col overflow-hidden rounded-tl-xl border-t border-l bg-sidebar surface-grain"
        >
          {item ? (
            <PalettePreview
              item={item}
              fields={fields}
              values={values}
              chosen={chosen}
              onValuesChange={setValues}
              errors={errors}
              entities={entities}
              run={ask ? { ...runState, running: false } : runState}
              onRun={() => void runItem(item)}
              onRunDetails={() => void runDetails()}
              onGo={go}
              blocked={blocked}
              details={details}
              runLabel={runLabel}
              onCopy={copyCli}
              copyKeys={copyKeys}
            />
          ) : (
            <div className="grid flex-1 place-items-center px-6 text-center text-muted-foreground text-sm">
              {registry === null ? "Loading commands..." : "Nothing to preview."}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog ask={ask?.ask ?? null} onAnswer={answer} />

      <div className="flex h-[42px] shrink-0 items-center gap-4 border-t bg-muted/60 px-4 text-[11.5px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Keys keys={["↑", "↓"]} />
          Move
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Keys keys={["↵"]} />
          {item?.kind === "command" ? "Run" : "Open"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Keys keys={["Tab"]} />
          Params
        </span>
        <span className="ms-auto inline-flex items-center gap-1.5">
          <Keys keys={["Esc"]} />
          Close
        </span>
      </div>
    </div>
  );
}
