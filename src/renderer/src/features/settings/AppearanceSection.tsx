/**
 * Settings, Appearance (docs/ux/pages/settings.md, section 1), ported from
 * Mesh UI's Application theme (features/account/ThemePicker.tsx and
 * ThemeImportDialog.tsx), itself modelled on T3 Code's theme settings:
 * System / Light / Dark tiles with the window wireframe, then a card per
 * theme or collection with a light and a dark circle. Light and dark are
 * picked separately; a collection's circles fan out its styles on hover
 * (Gruvbox Hard, Medium, Soft). Each card's menu has Duplicate (built-ins
 * too, into an editable copy), Edit (added themes) and Remove; Duplicate and
 * Edit open the floating theme editor (features/themeEditor). **Add theme…**
 * imports VS Code (or Cam UI, Mesh UI, T3 Code) theme files, dropped,
 * chosen or pasted. Theme choice is renderer view state in localStorage, not
 * a command.
 */
import { Copy, Ellipsis, FileUp, Moon, PenLine, Plus, Sun, Trash2 } from "lucide-react";
import { type DragEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toast } from "~/components/ui/toast";
import { openThemeEditor } from "~/features/themeEditor/themeEditorStore";
import { groupThemes, installThemes, isBuiltInTheme, removeThemes, useAllThemes } from "~/lib/themeLibrary";
import { getThemeModes, type ThemeAppearance, type ThemeDefinition } from "~/lib/themePalettes";
import { type AppearanceMode, pickThemeEverywhere, setThemeSettings, type ThemeSettings, themeFor, useResolvedAppearance, useThemeSettings } from "~/lib/themes";
import { cn } from "~/lib/utils";
import { collectionVariantLabels, themesFromFiles } from "~/lib/vscodeTheme";

import { appearanceSummary } from "./logic";
import { Footnote, FormDialog } from "./parts";
import { previewColors, ThemePreviewCircle, ThemeWireframe } from "./ThemePreview";

const MODE_TILES = [
  { mode: "system", label: "System", aria: "Follow the system appearance" },
  { mode: "light", label: "Light", aria: "Use light mode" },
  { mode: "dark", label: "Dark", aria: "Use dark mode" },
] as const;

const MODE_LABEL: Record<ThemeAppearance, string> = { light: "Light", dark: "Dark" };

export function AppearanceSection({ id }: { id?: string }) {
  const settings = useThemeSettings();
  const themes = useAllThemes();
  const [importOpen, setImportOpen] = useState(false);
  // The mode tiles take the width of one theme card column, centred above the cards, so they do not stretch
  // across the section. Measured from the cards' grid as it resizes; until then, three equal columns.
  const cardsRef = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = cardsRef.current;
    if (!el) return;
    const measure = () => {
      const first = Number.parseFloat(getComputedStyle(el).gridTemplateColumns.split(" ")[0] ?? "");
      setColumn(Number.isFinite(first) && first > 0 ? first : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pane = (mode: ThemeAppearance) => previewColors(themeFor(settings, mode), mode);

  return (
    <Section
      id={id}
      title="Appearance"
      description={appearanceSummary(settings.mode, themeFor(settings, "light").label, themeFor(settings, "dark").label)}
      className="gap-[15px]"
      tools={
        <Button variant="outline" onClick={() => setImportOpen(true)}>
          <Plus />
          Add theme…
        </Button>
      }
    >
      <Card padded className="flex flex-col gap-4">
        <div role="group" aria-label="Appearance mode" className={cn("gap-2", column ? "flex justify-center" : "grid grid-cols-3")}>
          {MODE_TILES.map(({ mode, label, aria }) => {
            const active = settings.mode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-label={aria}
                aria-pressed={active}
                onClick={() => setThemeSettings({ mode: mode as AppearanceMode })}
                style={column ? { width: column } : undefined}
                className={cn(
                  "flex cursor-pointer flex-col gap-1.5 rounded-xl border p-2 outline-none transition-colors focus-visible:outline-2 focus-visible:-outline-offset-7 focus-visible:outline-foreground/60",
                  active ? "border-transparent bg-accent/30 ring-2 ring-inset ring-ring" : "border-border/70 bg-card/60 hover:bg-accent/10",
                )}
              >
                <ThemeWireframe
                  className="h-24"
                  panes={
                    mode === "system"
                      ? [
                          { colors: pane("light"), clip: "left" },
                          { colors: pane("dark"), clip: "right" },
                        ]
                      : [{ colors: pane(mode) }]
                  }
                />
                <span className={cn("font-medium text-xs", active ? "text-foreground" : "text-muted-foreground")}>{label}</span>
              </button>
            );
          })}
        </div>

        <div ref={cardsRef} className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 13rem), 1fr))" }}>
          {groupThemes(themes).map((group) => (
            <ThemeCard key={group[0]?.collection?.id ?? group[0]?.id} themes={group} settings={settings} />
          ))}
        </div>
      </Card>
      <Footnote>Pick a light and a dark look. Themes are stored on this computer only.</Footnote>
      <AddThemeDialog open={importOpen} onClose={() => setImportOpen(false)} />
    </Section>
  );
}

type Option = { theme: ThemeDefinition; label: string };

/** One theme, or one collection whose styles fan out of each circle. */
function ThemeCard({ themes, settings }: { themes: ReadonlyArray<ThemeDefinition>; settings: ThemeSettings }) {
  const [open, setOpen] = useState<ThemeAppearance | null>(null);
  const first = themes[0] as ThemeDefinition;
  const isCollection = themes.length > 1;
  const labels = isCollection ? collectionVariantLabels(themes) : [first.label];
  const name = first.collection?.label ?? first.label;
  const custom = !isBuiltInTheme(first.id);
  const appearance = useResolvedAppearance();

  const groups = (["light", "dark"] as const).flatMap((mode) => {
    const options: Option[] = themes.flatMap((theme, i) => (getThemeModes(theme).includes(mode) ? [{ theme, label: labels[i] ?? theme.label }] : []));
    const selected = options.find((o) => o.theme.id === settings[mode]) ?? options[0];
    return selected ? [{ mode, options, selected, active: selected.theme.id === settings[mode] }] : [];
  });
  const lone = groups.length === 1;
  // Duplicate and Edit act on the style showing for the current appearance (a collection's picked one).
  const shown = (groups.find((g) => g.mode === appearance) ?? groups[0])?.selected.theme ?? first;
  const style = isCollection ? ` ${labels[themes.indexOf(shown)] ?? shown.label}` : "";
  const duplicate = () => openThemeEditor({ editingThemeId: null, seedThemeId: shown.id, seedName: `${shown.label} copy`.slice(0, 48), initialAppearance: appearance });
  const edit = () => openThemeEditor({ editingThemeId: shown.id, seedThemeId: null, seedName: null, initialAppearance: appearance });

  const pickCard = () => {
    if (!isCollection) return pickThemeEverywhere(first);
    const next: Partial<ThemeSettings> = {};
    for (const g of groups) next[g.mode] = g.selected.theme.id;
    setThemeSettings(next);
  };

  return (
    <div
      data-slot="theme-card"
      className="flex cursor-pointer select-none flex-col overflow-hidden rounded-xl border border-border/70 bg-card/60 transition-colors hover:bg-accent/10"
      onClick={pickCard}
      onMouseLeave={() => setOpen(null)}
    >
      <div
        role="group"
        aria-label={`${name}: light and dark`}
        className="relative h-[5.5rem]"
        onKeyDown={(e) => e.key === "Escape" && setOpen(null)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(null)}
      >
        {groups.map(({ mode, options, selected, active }) => {
          const x = lone ? 0 : mode === "light" ? -40 : 40;
          const fan = options.length > 1;
          const isOpen = open === mode && fan;
          return (
            <div key={mode} className="contents">
              <button
                type="button"
                title={fan ? `${MODE_LABEL[mode]}: ${selected.label}` : `Use for ${mode} mode`}
                aria-label={`Use ${name}${isCollection ? ` ${selected.label}` : ""} for ${mode} mode`}
                aria-pressed={active}
                onClick={(e) => {
                  e.stopPropagation();
                  setThemeSettings({ [mode]: selected.theme.id });
                }}
                onMouseEnter={() => setOpen(mode)}
                onFocus={() => setOpen(mode)}
                className="absolute top-2 left-1/2 z-10 flex size-[60px] cursor-pointer items-center justify-center rounded-full outline-none transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-foreground/60"
                style={{ transform: `translateX(calc(-50% + ${x}px))` }}
              >
                <ThemePreviewCircle colors={previewColors(selected.theme, mode)} mode={mode} />
                {active && <ActiveMark mode={mode} />}
              </button>
              <span
                className="pointer-events-none absolute bottom-1 left-1/2 inline-flex max-w-24 -translate-x-1/2 items-center gap-1 font-medium text-2xs text-muted-foreground"
                style={{ marginLeft: x }}
              >
                <span className="truncate">{isCollection ? selected.label : MODE_LABEL[mode]}</span>
                {fan && <span className="shrink-0 rounded-full bg-muted px-1 text-3xs text-muted-foreground">+{options.length - 1}</span>}
              </span>
              {fan &&
                options.map((option, i) => {
                  const progress = i / (options.length - 1) - 0.5;
                  const optionActive = option.theme.id === settings[mode];
                  return (
                    <button
                      key={option.theme.id}
                      type="button"
                      title={`Use ${option.label} for ${mode} mode`}
                      aria-label={`Use ${name} ${option.label} for ${mode} mode`}
                      aria-pressed={optionActive}
                      tabIndex={isOpen ? 0 : -1}
                      onClick={(e) => {
                        e.stopPropagation();
                        setThemeSettings({ [mode]: option.theme.id });
                      }}
                      onMouseEnter={() => setOpen(mode)}
                      onFocus={() => setOpen(mode)}
                      className={cn(
                        "absolute top-1 left-1/2 z-20 flex size-7 cursor-pointer items-center justify-center rounded-full bg-background shadow-sm outline-none transition-[opacity,transform] duration-200 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none",
                        optionActive ? "ring-2 ring-ring ring-inset" : "ring-1 ring-border/70",
                      )}
                      style={{
                        opacity: isOpen ? 1 : 0,
                        pointerEvents: isOpen ? "auto" : "none",
                        transform: `translate(calc(-50% + ${isOpen ? x + progress * 64 : x}px), ${isOpen ? Math.abs(progress) * 10 : 28}px) scale(${isOpen ? 1 : 0.55})`,
                        transitionDelay: isOpen ? `${i * 35}ms` : "0ms",
                      }}
                    >
                      <span className="pointer-events-none scale-[0.43]">
                        <ThemePreviewCircle colors={previewColors(option.theme, mode)} mode={mode} />
                      </span>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      <div className="flex min-h-9 items-center gap-1 px-3 pt-1 pb-2">
        <button
          type="button"
          aria-label={`Use ${name}`}
          title={name}
          onClick={(e) => {
            e.stopPropagation();
            pickCard();
          }}
          className="min-w-0 flex-1 cursor-pointer truncate rounded-sm text-left font-medium text-foreground text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {name}
          {custom && <span className="ms-1.5 font-normal text-muted-foreground text-xs">Added</span>}
        </button>
        {/* The menu is portalled, but React still bubbles its clicks here: stop them so they never pick the card. */}
        <span className="flex shrink-0" onClick={(e) => e.stopPropagation()}>
          <Menu>
            <MenuTrigger
              aria-label={`Options for ${name}`}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted"
            >
              <Ellipsis className="size-[15px]" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={duplicate}>
                <Copy />
                Duplicate{style}
              </MenuItem>
              {custom && (
                <MenuItem onClick={edit}>
                  <PenLine />
                  Edit{style}
                </MenuItem>
              )}
              {custom && (
                <MenuItem variant="destructive" onClick={() => removeThemes(themes.map((t) => t.id))}>
                  <Trash2 />
                  {isCollection ? "Remove these themes" : "Remove theme"}
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </span>
      </div>
    </div>
  );
}

/** The ring and sun or moon badge on the circle in use for a mode. */
function ActiveMark({ mode }: { mode: ThemeAppearance }) {
  const Icon = mode === "light" ? Sun : Moon;
  return (
    <>
      <span aria-hidden className="pointer-events-none absolute inset-0.5 rounded-full ring-2 ring-ring ring-inset" />
      <span aria-hidden className="pointer-events-none absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full border border-border/70 bg-background text-foreground shadow-sm">
        <Icon className="size-3" />
      </span>
    </>
  );
}

const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 40;

type Picked = { name: string; text: string };

/**
 * Add theme, as Mesh UI's ThemeImportDialog: drop or choose VS Code (or Cam
 * UI, Mesh UI, T3 Code) theme files, or paste one. Several files from one
 * theme ("X Light", "X Dark") become one card, paired into light and dark. A
 * bad file keeps the dialog open with the error.
 */
function AddThemeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Picked[]>([]);
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  // Each opening starts empty, however the last one ended.
  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setJson("");
    setError(null);
  }, [open]);

  const readFiles = async (list: ReadonlyArray<File>) => {
    setError(null);
    if (list.length > MAX_FILES) return setError(`Choose up to ${MAX_FILES} files at a time.`);
    const tooBig = list.find((file) => file.size > MAX_FILE_BYTES);
    if (tooBig) return setError(`${tooBig.name} is larger than 512 KB, too big for a theme file.`);
    const picked = await Promise.all(list.map(async (file) => ({ name: file.name, text: await file.text() })));
    setFiles(picked);
    setJson(picked.length === 1 ? (picked[0]?.text ?? "") : "");
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropping(false);
    void readFiles([...event.dataTransfer.files]);
  };

  const add = () => {
    try {
      const sources = files.length > 1 ? files : [{ name: files[0]?.name ?? "theme.json", text: json }];
      const installed = installThemes(themesFromFiles(sources));
      const first = installed[0];
      pickThemeEverywhere(...installed);
      toast.success(`${first?.collection?.label ?? first?.label ?? "Theme"} added`);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That theme file is invalid.");
      return false;
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Add theme"
      subtitle="Import VS Code color themes. Themes are stored on this computer only."
      saveLabel="Add theme"
      canSave={files.length > 1 || json.trim() !== ""}
      error={error}
      onSave={add}
      className="max-w-xl"
    >
      <div
        className={cn(
          "flex items-center justify-between gap-3 rounded-xl border border-dashed px-3 py-3 transition-colors",
          dropping ? "border-ring bg-accent/20" : "border-border/80 bg-muted/20",
        )}
        onDragEnter={(e) => (e.preventDefault(), setDropping(true))}
        onDragOver={(e) => (e.preventDefault(), setDropping(true))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
        onDrop={onDrop}
      >
        <div className="min-w-0">
          <p className="font-medium text-sm">Theme files</p>
          <p className="truncate text-muted-foreground text-xs">
            {files.length > 1 ? `${files.length} files: ${files.map((f) => f.name).join(", ")}` : (files[0]?.name ?? "Drop .json files here")}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
          <FileUp />
          Choose files
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          multiple
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const list = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            void readFiles(list);
          }}
        />
      </div>
      {files.length <= 1 && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="theme-json" className="font-medium text-xs">
            Theme JSON
          </label>
          <textarea
            id="theme-json"
            rows={files.length === 1 ? 6 : 3}
            value={json}
            spellCheck={false}
            onChange={(e) => {
              setJson(e.target.value);
              setError(null);
            }}
            className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 font-mono text-foreground text-xs outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/24 dark:bg-input/32"
            placeholder={'{ "name": "My Theme", "type": "dark", "colors": { "editor.background": "#1e1e1e" } }'}
          />
        </div>
      )}
    </FormDialog>
  );
}
