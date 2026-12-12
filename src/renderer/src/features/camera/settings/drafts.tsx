import { createContext, use, useLayoutEffect } from "react";
import { Button } from "~/components/ui/button";
import type { ConfirmAsk } from "~/components/ui/confirm";

/** Drafts live in their editor. Only the mounted, dirty editors block navigation. */
export const DirtyEditors = createContext<Set<symbol> | null>(null);

export function useCameraDraft(dirty: boolean) {
  const editors = use(DirtyEditors);
  useLayoutEffect(() => {
    if (!editors || !dirty) return;
    const token = Symbol();
    editors.add(token);
    return () => { editors.delete(token); };
  }, [dirty, editors]);
}

export async function leaveSettings(
  dirty: boolean,
  camera: string,
  confirm: (ask: ConfirmAsk) => Promise<boolean>,
  proceed: () => void,
) {
  if (!dirty || await confirm({
    effect: "write",
    title: `Discard changes to ${camera}?`,
    message: "Your unsaved changes will be lost.",
    confirmLabel: "Discard changes",
  })) proceed();
}

/** Explicit edits register here. Instant switches do not create a draft. */
export function DraftActions({ dirty, saving, canSave = true, onCancel, onSave }: {
  dirty: boolean;
  saving: boolean;
  canSave?: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  useCameraDraft(dirty);
  return (
    <div className="flex items-center justify-end gap-2">
      <span role="status" className="me-auto text-xs text-muted-foreground">{saving ? "Saving…" : dirty ? "Unsaved changes" : ""}</span>
      <Button size="sm" variant="outline" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button size="sm" disabled={!dirty || !canSave || saving} onClick={onSave}>Save</Button>
    </div>
  );
}
