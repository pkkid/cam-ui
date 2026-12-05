/**
 * The building blocks every Settings section shares, ported from Mesh UI's
 * features/advanced/SettingsGroups.tsx (Group, Row), components/ui/page.tsx
 * (Footnote), features/account/CliAgents.tsx (CodeLine) and its Sheet,
 * trimmed to what Cam UI uses. Section and row titles are plain strings so
 * the palette's Places can index them (docs/ux/pages/settings.md).
 */
import { Check, Copy } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { useCommand } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { toast } from "~/components/ui/toast";
import { placeAnchor } from "~/lib/places";
import { cn } from "~/lib/utils";

/**
 * A Settings write: runs an `app.*` command (every change on this page goes
 * through one) and shows the outcome as a toast. The control keeps its old
 * state on failure; nothing is applied optimistically. Resolves true on success.
 */
export function useSettingsWrite<P extends Record<string, unknown>, R = unknown>(id: string, failure: string) {
  const command = useCommand<P, R>(id);
  const run = async (params: P, success?: string): Promise<boolean> => {
    const res = await command.run(params);
    if (!res.ok) toast.error(failure, { detail: res.error.message });
    else if (success) toast.success(success);
    return res.ok;
  };
  return { run, running: command.running };
}

/**
 * One settings row, as T3 Code's SettingsRow: title over a muted description
 * on the left, the control 32px away on the right. Children go under both,
 * full width (a problem line, a code block).
 */
export function Row({
  title,
  description,
  control,
  children,
  dim = false,
}: {
  title: string;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  dim?: boolean;
}) {
  return (
    // `data-place` is the anchor the palette's Places jumps to (lib/places.ts).
    <div className="flex flex-col gap-3 px-4 py-3" data-place={placeAnchor(title)}>
      <div className={cn("flex items-center gap-8", dim && "opacity-50")}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-h-5 flex-wrap items-center gap-2 font-medium text-foreground text-sm">{title}</div>
          {description && <div className="max-w-2xl text-pretty text-muted-foreground text-xs leading-normal">{description}</div>}
        </div>
        {control && <div className="ms-auto flex shrink-0 items-center gap-2.5">{control}</div>}
      </div>
      {children}
    </div>
  );
}

/** A section of settings rows in one card, with an optional footnote under it. */
export function Group({
  id,
  title,
  description,
  tools,
  children,
  note,
}: {
  id?: string;
  title: string;
  description: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <Section id={id} title={title} description={description} tools={tools} className="gap-[15px]">
      <Card className="divide-y divide-border/50">{children}</Card>
      {note && <Footnote>{note}</Footnote>}
    </Section>
  );
}

/** A footnote under a card (design-system.md, Footnotes are extra dim). */
export function Footnote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-muted-foreground/50 text-xs", className)}>{children}</p>;
}

export type Choice<T extends string> = { value: T; label: string };

/** A choice between a few values as a dropdown (design-system.md: dropdowns, not pill toggles). */
export function ChoiceSelect<T extends string>({
  value,
  options,
  onValueChange,
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: {
  value: T | null | undefined;
  options: ReadonlyArray<Choice<T>>;
  onValueChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
  "aria-label": string;
}) {
  const known = options.some((o) => o.value === value);
  return (
    <Select items={options.map((o) => ({ value: o.value, label: o.label }))} value={known ? value : null} onValueChange={(v) => v && onValueChange(v as T)}>
      <SelectTrigger className={cn("w-40", className)} aria-label={ariaLabel} disabled={disabled || !known}>
        <SelectValue placeholder="-" />
      </SelectTrigger>
      <SelectPopup>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Copies text to the clipboard. False when the clipboard refuses it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** One line of shell to copy: a `$` prompt, the text, a copy button. Muted, as the palette shows code. */
export function CodeLine({ text, label, prompt = true }: { text: string; label: string; prompt?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else toast.error("Couldn't copy", { detail: "The clipboard refused the text." });
  };
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 py-1 ps-3 pe-1 font-mono text-xs">
      {prompt && <span className="select-none text-muted-foreground/70">$</span>}
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={text}>
        {text}
      </span>
      <Button variant="ghost-muted" size="icon-xs" aria-label={`Copy ${label}`} onClick={() => void copy()}>
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

/**
 * A small form in a modal (Mesh UI's Sheet, trimmed): title and subtitle, the
 * fields, then the confirm dialog's footer band with Cancel and the save
 * button. `onSave` resolves true to close; false keeps it open (the caller
 * shows the problem in `error`).
 */
export function FormDialog({
  open,
  onClose,
  title,
  subtitle,
  saveLabel = "Save",
  canSave = true,
  error,
  onSave,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: ReactNode;
  saveLabel?: string;
  canSave?: boolean;
  error?: string | null;
  onSave: () => Promise<boolean> | boolean;
  className?: string;
  children: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    try {
      if (await onSave()) onClose();
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className={cn("max-w-md bg-background", className)}>
        <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-col">
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-5 pb-6">
            <div className="flex flex-col gap-1 pe-8">
              <DialogTitle className="text-base">{title}</DialogTitle>
              {subtitle && <DialogDescription className="text-xs">{subtitle}</DialogDescription>}
            </div>
            {children}
            {error && (
              <p role="alert" className="text-destructive-foreground text-xs">
                {error}
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2 rounded-b-[17px] border-t bg-muted/72 px-5 py-4">
            <Button size="sm" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" type="submit" disabled={!canSave || saving}>
              {saveLabel}
            </Button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
