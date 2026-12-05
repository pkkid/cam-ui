/**
 * Settings, Keyboard shortcuts (docs/ux/pages/settings.md, section 6),
 * ported from Mesh UI's features/account/KeyboardShortcuts.tsx (after T3
 * Code's KeybindingsSettings): one row per rebindable action with its keys
 * on the right as a pill that looks like a button on hover. Clicking it
 * turns it into a "Press shortcut" field that records the next key
 * combination (Esc, Tab or clicking away cancels). A menu beside it, shown on
 * row hover, has Reset to default (once changed) and Remove. A refused
 * combination (no modifier, taken by another action, kept by the app or the
 * system) shows why under the row and is not saved. Reset all in the header
 * when anything is changed. The registry and its rules are lib/shortcuts.ts;
 * fixed shortcuts are not listed. View state in localStorage, not a command.
 */
import { Ellipsis } from "lucide-react";
import { useEffect, useState } from "react";

import { comboKeys, comboText } from "@shared/shortcuts";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  bindingFor,
  isChanged,
  isMac,
  recordNextCombo,
  removeBinding,
  resetAllBindings,
  resetBinding,
  SHORTCUTS,
  type ShortcutAction,
  type ShortcutId,
  setBinding,
  useAnyChanged,
  useBinding,
} from "~/lib/shortcuts";

import { shortcutsSummary } from "./logic";
import { Row } from "./parts";

function KeyCaps({ combo }: { combo: string }) {
  return (
    <span className="flex items-center gap-1">
      {comboKeys(combo, isMac()).map((k, i) => (
        // The caps of one combination never reorder.
        <Kbd key={i} className="text-foreground">
          {k}
        </Kbd>
      ))}
    </span>
  );
}

type Recording = { id: ShortcutId; pressed: string | null; problem: string | null };

/** The menu: Reset to default once the keys differ, Remove while the action has keys. Shown on row hover or focus. */
function RowMenu({ action, combo }: { action: ShortcutAction; combo: string }) {
  const changed = isChanged(action.id);
  if (!changed && !combo) return null;
  return (
    <span className="flex items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
      <Menu>
        <MenuTrigger render={<Button variant="ghost-muted" size="icon-sm" aria-label={`Actions for ${action.label}`} />}>
          <Ellipsis className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          {changed && <MenuItem onClick={() => resetBinding(action.id)}>Reset to default</MenuItem>}
          {combo && (
            <MenuItem variant="destructive" onClick={() => removeBinding(action.id)}>
              Remove
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
    </span>
  );
}

function ShortcutRow({ action, recording, onRecord, onCancel }: { action: ShortcutAction; recording: Recording | null; onRecord: () => void; onCancel: () => void }) {
  const combo = useBinding(action.id);
  return (
    <div className="group/row">
      <Row
        title={action.label}
        control={
          <div className="flex items-center justify-end gap-1.5">
            <RowMenu action={action} combo={combo} />
            {recording ? (
              <Input
                autoFocus
                readOnly
                aria-label={`Keyboard shortcut for ${action.label}`}
                aria-invalid={recording.problem ? true : undefined}
                value={recording.pressed ? comboText(recording.pressed, isMac()) : ""}
                placeholder="Press shortcut"
                className="w-44 font-mono [&_input]:h-[26px] [&_input]:text-xs"
                onBlur={onCancel}
              />
            ) : (
              <button
                type="button"
                onClick={onRecord}
                aria-label={`Edit shortcut for ${action.label}: ${combo ? comboText(combo, isMac()) : "Unassigned"}`}
                className="-me-1.5 inline-flex h-7 cursor-pointer items-center rounded-md border border-transparent px-1.5 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/24 focus-visible:ring-inset"
              >
                {combo ? <KeyCaps combo={combo} /> : <span className="text-muted-foreground text-sm">Unassigned</span>}
              </button>
            )}
          </div>
        }
      >
        {recording?.problem && (
          <p role="alert" className="-mt-1 text-warning-foreground text-xs">
            {recording.problem}
          </p>
        )}
      </Row>
    </div>
  );
}

export function ShortcutsSection({ id }: { id?: string }) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const anyChanged = useAnyChanged();
  // Re-read on every change (useAnyChanged re-renders this section when a binding moves).
  const changed = SHORTCUTS.filter((a) => isChanged(a.id)).length;

  const recordingId = recording?.id ?? null;
  useEffect(() => {
    if (!recordingId) return;
    return recordNextCombo((combo) => {
      if (combo === null || combo === bindingFor(recordingId)) {
        setRecording(null);
        return;
      }
      const problem = setBinding(recordingId, combo);
      setRecording(problem ? { id: recordingId, pressed: combo, problem } : null);
    });
  }, [recordingId]);

  return (
    <Section
      id={id}
      title="Keyboard shortcuts"
      description={`${shortcutsSummary(SHORTCUTS.length, changed)} · saved on this computer`}
      className="gap-[15px]"
      tools={
        anyChanged && (
          <Button variant="ghost-muted" onClick={resetAllBindings}>
            Reset all
          </Button>
        )
      }
    >
      {/* Two cards of three side by side to save height (app actions left, refresh and view right); one column when narrow. */}
      <div className="grid items-start gap-4 md:grid-cols-2">
        {[SHORTCUTS.slice(0, 3), SHORTCUTS.slice(3)].map((column) => (
          <Card key={column[0]?.id} className="divide-y divide-border/50">
            {column.map((a) => (
              <ShortcutRow
                key={a.id}
                action={a}
                recording={recording?.id === a.id ? recording : null}
                onRecord={() => setRecording({ id: a.id, pressed: null, problem: null })}
                onCancel={() => setRecording((r) => (r?.id === a.id ? null : r))}
              />
            ))}
          </Card>
        ))}
      </div>
    </Section>
  );
}
