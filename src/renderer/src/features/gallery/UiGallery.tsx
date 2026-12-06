/**
 * Dev-only gallery of every UI primitive (components/ui/, plus the hero,
 * chart and filter bar in HeaderPieces.tsx) and the theme controls, with
 * invented data, so they can be checked in every theme in light and dark. Shown at #/dev/ui only when import.meta.env.DEV is true
 * (app/routes.ts), as Mesh UI's chart gallery at #/dev/charts. Not linked from
 * anywhere. Nothing here runs a command.
 */
import { Bell, Camera, Copy, Maximize2, MoreHorizontal, Palette, Pencil, Power, RotateCw, Search, Trash2, Volume2, VolumeX } from "lucide-react";
import { useState } from "react";

import { CAMERA_STATES } from "../../../../core/model";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, Empty, Section } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import { type ConfirmAsk, ConfirmDialog } from "~/components/ui/confirm";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Segmented } from "~/components/ui/segmented";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { CameraStatus, Status } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { TimeAgo } from "~/components/ui/time-ago";
import { type Toast, ToastCard, toast } from "~/components/ui/toast";
import { VideoChip, VideoChipButton } from "~/components/ui/video-chip";
import { ChartGallery, FilterBarGallery, HeroGallery } from "./HeaderPieces";
import { openThemeEditor } from "~/features/themeEditor/themeEditorStore";
import { isBuiltInTheme, useAllThemes } from "~/lib/themeLibrary";
import { getThemeModes } from "~/lib/themePalettes";
import { type AppearanceMode, resolveAppearance, setThemeSettings, themeFor, useResolvedAppearance, useThemeSettings } from "~/lib/themes";

export function UiGallery() {
  return (
    <div className="h-full overflow-y-auto bg-background topbar-scroll-fade">
      <div className="mx-auto flex max-w-[1056px] flex-col gap-14 px-7 pt-[22px] pb-[100px]">
        <header className="flex flex-col gap-1 border-b pb-5">
          <h1 className="font-semibold text-[28px]">UI gallery</h1>
          <p className="text-muted-foreground text-xs">Dev only. Every primitive in components/ui with invented data.</p>
        </header>
        <ThemeControls />
        <Buttons />
        <Controls />
        <States />
        <VideoChips />
        <Popups />
        <Feedback />
        <HeroGallery />
        <ChartGallery />
        <FilterBarGallery />
      </div>
    </div>
  );
}

const MODES: ReadonlyArray<{ value: AppearanceMode; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

function ThemeControls() {
  const settings = useThemeSettings();
  const appearance = useResolvedAppearance();
  const themes = useAllThemes();
  const current = themeFor(settings, appearance);
  const editCurrent = () =>
    isBuiltInTheme(current.id)
      ? openThemeEditor({ editingThemeId: null, seedThemeId: current.id, seedName: `${current.label} copy`.slice(0, 48), initialAppearance: appearance })
      : openThemeEditor({ editingThemeId: current.id, seedThemeId: null, seedName: null, initialAppearance: appearance });

  return (
    <Section
      title="Theme"
      subtitle={`${current.label}, ${appearance}`}
      tools={
        <Button variant="outline" onClick={editCurrent} data-gallery="theme-editor">
          <Palette />
          {isBuiltInTheme(current.id) ? "Duplicate and edit" : "Edit theme"}
        </Button>
      }
    >
      <Card>
        <Row title="Appearance" description="Light, dark, or follow the system">
          <Segmented aria-label="Appearance" value={settings.mode} onValueChange={(mode) => setThemeSettings({ mode })} options={MODES} />
        </Row>
        {(["light", "dark"] as const).map((mode) => {
          const choices = themes.filter((t) => getThemeModes(t).includes(mode));
          const items = choices.map((t) => ({ value: t.id, label: t.label }));
          return (
            <Row key={mode} title={mode === "light" ? "Light theme" : "Dark theme"} description={resolveAppearance(settings.mode) === mode ? "In use now" : "Used in the other appearance"}>
              <Select items={items} value={settings[mode]} onValueChange={(id) => id && setThemeSettings({ [mode]: id })}>
                <SelectTrigger className="w-48" aria-label={mode === "light" ? "Light theme" : "Dark theme"}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {items.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Row>
          );
        })}
      </Card>
    </Section>
  );
}

function Row({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-8 border-border/50 border-b px-4 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-col">
        <span className="font-medium text-sm">{title}</span>
        <span className="text-muted-foreground text-xs">{description}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

const VARIANTS = ["default", "outline", "secondary", "ghost", "ghost-muted", "warning", "destructive", "link"] as const;
const SIZES = ["lg", "default", "sm", "tool", "xs"] as const;

function Buttons() {
  return (
    <Section title="Buttons" subtitle="Variants, sizes and the danger tone">
      <Card padded className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {VARIANTS.map((variant) => (
            <Button key={variant} variant={variant}>
              {variant === "warning" ? <RotateCw /> : variant === "destructive" ? <Trash2 /> : <Camera />}
              {variant}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {SIZES.map((size) => (
            <Button key={size} size={size} variant="outline">
              <Camera />
              {size}
            </Button>
          ))}
          <Button size="icon" variant="outline" aria-label="Snapshot" title="Snapshot">
            <Camera />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Events" title="Events">
            <Bell />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="More" title="More">
            <MoreHorizontal />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" tone="danger">
            <Trash2 />
            Format SD card…
          </Button>
          <Button variant="ghost" tone="danger">
            Delete events…
          </Button>
          <Button variant="outline" disabled>
            <Power />
            Disabled
          </Button>
        </div>
      </Card>
    </Section>
  );
}

const GROUPS = [
  { value: "all", label: "All cameras" },
  { value: "outside", label: "Outside" },
  { value: "inside", label: "Inside" },
];

function Controls() {
  const [on, setOn] = useState(true);
  const [checked, setChecked] = useState(true);
  const [layout, setLayout] = useState<"auto" | "2x2" | "3x3">("auto");
  const [group, setGroup] = useState("all");
  return (
    <Section title="Controls" subtitle="Inputs, switches, checkboxes, dropdowns and keys">
      <Card>
        <Row title="Name" description="Input with and without an icon">
          <Input className="w-44" defaultValue="Front door" aria-label="Name" />
          <Input className="w-44" icon={<Search />} placeholder="Search cameras" aria-label="Search" />
        </Row>
        <Row title="Motion detection" description="Switch on, off, unknown and disabled">
          <Switch checked={on} onCheckedChange={setOn} aria-label="Motion detection" />
          <Switch checked={null} onCheckedChange={() => {}} aria-label="Unknown" />
          <Switch checked={false} disabled title="Not supported on this camera" onCheckedChange={() => {}} aria-label="Disabled" />
        </Row>
        <Row title="Show on wall" description="Checkbox, mixed and disabled">
          <Checkbox checked={checked} onCheckedChange={setChecked} aria-label="Show on wall" />
          <Checkbox checked={false} indeterminate aria-label="Some" />
          <Checkbox checked disabled aria-label="Disabled" />
        </Row>
        <Row title="Layout" description="Segmented and a dropdown">
          <Segmented
            aria-label="Layout"
            value={layout}
            onValueChange={setLayout}
            options={[
              { value: "auto", label: "Auto" },
              { value: "2x2", label: "2 x 2" },
              { value: "3x3", label: "3 x 3" },
            ]}
          />
          <Select items={GROUPS} value={group} onValueChange={(v) => v && setGroup(v)}>
            <SelectTrigger className="w-40" aria-label="Group">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {GROUPS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Row>
        <Row title="Shortcuts" description="Key caps">
          <Kbd>F1</Kbd>
          <Kbd>Ctrl</Kbd>
          <Kbd>,</Kbd>
          <Kbd>Esc</Kbd>
        </Row>
      </Card>
    </Section>
  );
}

function States() {
  return (
    <Section title="Camera states" subtitle="The one dot and word per state">
      <Card padded className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <CameraStatus state="motion" />
          {CAMERA_STATES.map((state) => (
            <CameraStatus key={state} state={state} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Status tone="info">Updating</Status>
          <Badge>Secondary</Badge>
          <Badge variant="outline">Outline</Badge>
          <Badge variant="success">Success</Badge>
          <Badge variant="warning">Warning</Badge>
          <Badge variant="error">Error</Badge>
          <Badge variant="info">Info</Badge>
          <Badge variant="default">Default</Badge>
        </div>
      </Card>
    </Section>
  );
}

function VideoChips() {
  const [muted, setMuted] = useState(true);
  return (
    <Section title="Video chips" subtitle="Labels and tools over video on the one videoChip surface">
      <div className="grid gap-2 md:grid-cols-2">
        <Tile name="Front door" badge="WebRTC 1080p 2.1 Mbps" motion>
          <VideoChipButton aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"} onClick={() => setMuted(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </VideoChipButton>
          <VideoChipButton aria-label="Snapshot" title="Snapshot">
            <Camera />
          </VideoChipButton>
          <VideoChipButton aria-label="Open" title="Open">
            <Maximize2 />
          </VideoChipButton>
        </Tile>
        <Tile name="Garage" badge="LAN 720p 15 fps" />
      </div>
    </Section>
  );
}

/** A stand-in tile: neutral theme surfaces in stripes where M2 puts the video, so the chips' blur shows. */
function Tile({ name, badge, motion = false, children }: { name: string; badge: string; motion?: boolean; children?: React.ReactNode }) {
  return (
    <div className="relative aspect-video overflow-hidden rounded-xl border border-border/60 bg-muted">
      <div aria-hidden className="absolute inset-0 grid grid-cols-6">
        {["bg-card", "bg-foreground/30", "bg-muted", "bg-foreground/60", "bg-secondary", "bg-foreground/15"].map((c) => (
          <div key={c} className={c} />
        ))}
      </div>
      <VideoChip mono className="absolute top-2.5 left-2.5">
        {badge}
      </VideoChip>
      {children && <div className="absolute top-2.5 right-2.5 flex gap-1">{children}</div>}
      <div className="absolute bottom-2.5 left-2.5 flex gap-1">
        <VideoChip>{name}</VideoChip>
        {motion && (
          <VideoChip>
            <CameraStatus state="motion" />
          </VideoChip>
        )}
      </div>
    </div>
  );
}

const ASKS: Record<"disruptive" | "destructive" | "write", ConfirmAsk> = {
  disruptive: {
    effect: "disruptive",
    title: "Restart Front door?",
    message: "Front door stops recording and alerting for about a minute while it restarts.",
    confirmLabel: "Restart camera",
  },
  destructive: {
    effect: "destructive",
    title: "Format the SD card in Garage?",
    message: "Every recording on the card is deleted. This cannot be undone.",
    confirmLabel: "Format SD card",
    typeToConfirm: "Garage",
  },
  write: {
    effect: "write",
    title: "Turn off motion detection on Backyard?",
    message: "Backyard keeps streaming but stops sending motion events.",
    confirmLabel: "Turn off",
    offline: true,
  },
};

function Popups() {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const [dialog, setDialog] = useState(false);
  return (
    <Section title="Popups" subtitle="Menus, popovers, dialogs and confirms">
      <Card padded className="flex flex-wrap items-center gap-2">
        <Menu>
          <MenuTrigger render={<Button variant="outline" />}>
            <MoreHorizontal />
            Menu
          </MenuTrigger>
          <MenuPopup>
            <MenuItem>
              <Maximize2 />
              Open camera
            </MenuItem>
            <MenuItem>
              <Pencil />
              Rename…
            </MenuItem>
            <MenuItem>
              <Copy />
              Copy camera id
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive">
              <Trash2 />
              Delete events…
            </MenuItem>
          </MenuPopup>
        </Menu>
        <Popover>
          <PopoverTrigger render={<Button variant="outline" />}>Popover</PopoverTrigger>
          <PopoverPopup className="w-64 p-3">
            <div className="font-medium text-sm">Stream</div>
            <p className="text-muted-foreground text-xs">WebRTC over the LAN, 1080p at 20 fps.</p>
          </PopoverPopup>
        </Popover>
        <Button variant="outline" onClick={() => setDialog(true)} data-gallery="open-dialog">
          Dialog
        </Button>
        <Button variant="outline" onClick={() => setAsk(ASKS.disruptive)} data-gallery="open-disruptive">
          <RotateCw />
          Restart camera…
        </Button>
        <Button variant="outline" tone="danger" onClick={() => setAsk(ASKS.destructive)} data-gallery="open-destructive">
          <Trash2 />
          Format SD card…
        </Button>
        <Button variant="outline" onClick={() => setAsk(ASKS.write)}>
          Turn off motion…
        </Button>
      </Card>
      <ConfirmDialog ask={ask} onAnswer={() => setAsk(null)} />
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogPopup className="max-w-md">
          <div className="flex flex-col gap-3 p-5">
            <DialogTitle>About this camera</DialogTitle>
            <DialogDescription>Front door, a doorbell on 192.168.4.21, firmware 4.25.1.</DialogDescription>
          </div>
        </DialogPopup>
      </Dialog>
    </Section>
  );
}

const SAMPLE_TOASTS: Toast[] = [
  { id: -1, kind: "success", title: "Saved snapshot", action: { label: "Show", run: () => {} } },
  { id: -2, kind: "progress", title: "Restarting Front door", detail: "About a minute" },
  { id: -3, kind: "error", title: "Couldn't rename Garage", detail: "The camera did not answer.", action: { label: "Retry", run: () => {} } },
];

function Feedback() {
  const [now] = useState(() => Date.now());
  return (
    <Section title="Feedback" subtitle="Toasts, spinner, relative times and empty states">
      <div className="grid gap-2 md:grid-cols-2">
        <Card padded className="flex flex-col gap-2" data-gallery="toasts">
          {SAMPLE_TOASTS.map((t) => (
            <ToastCard key={t.id} t={t} onDismiss={() => {}} />
          ))}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="xs" variant="outline" onClick={() => toast.success("Saved snapshot")}>
              Show success
            </Button>
            <Button size="xs" variant="outline" onClick={() => toast.progress("Restarting Front door", { detail: "About a minute" })}>
              Show progress
            </Button>
            <Button size="xs" variant="outline" onClick={() => toast.error("Couldn't rename Garage", { detail: "The camera did not answer." })}>
              Show error
            </Button>
          </div>
        </Card>
        <Card padded className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <Spinner />
            Loading cameras
          </div>
          <div className="flex flex-wrap gap-4 text-xs">
            <TimeAgo at={new Date(now - 20_000).toISOString()} now={now} />
            <TimeAgo at={new Date(now - 5 * 60_000).toISOString()} now={now} />
            <TimeAgo at={new Date(now - 3 * 3_600_000).toISOString()} now={now} />
            <TimeAgo at={new Date(now - 10 * 86_400_000).toISOString()} now={now} />
            <TimeAgo at={null} now={now} />
          </div>
          <Empty className="border-t px-0 pb-0">No events in the last 24 hours.</Empty>
        </Card>
      </div>
    </Section>
  );
}
