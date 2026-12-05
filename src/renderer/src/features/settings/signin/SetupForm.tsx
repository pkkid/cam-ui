/**
 * The fields of one sign-in step, built from the brand's `SetupSpec`
 * (docs/architecture/backends.md): a label over each input, a field's `hint`
 * under it, and masked fields (the spec's `secret`) with a show toggle. Every brand's
 * sign-in uses it; Wyze's two steps are two calls with different fields.
 * Values live in the dialog's state only, never in storage.
 */
import { Eye, EyeOff } from "lucide-react";
import { useId, useState } from "react";

import { Input } from "~/components/ui/input";
import type { SetupField } from "../logic";

/** What the browser may autofill for a field, by its name. Secrets other than the password never autofill. */
function autoComplete(f: SetupField): string {
  if (f.name === "email") return "username";
  if (f.name === "password") return "current-password";
  return "off";
}

export function SetupForm({
  fields,
  values,
  onChange,
  disabled = false,
  invalid = false,
  autoFocus = true,
}: {
  fields: ReadonlyArray<SetupField>;
  values: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
  disabled?: boolean;
  /** Marks every field invalid (the step's error is about them). */
  invalid?: boolean;
  autoFocus?: boolean;
}) {
  const base = useId();
  return (
    <div className="flex flex-col gap-3">
      {fields.map((f, i) => (
        <Field
          key={f.name}
          id={`${base}-${f.name}`}
          field={f}
          value={values[f.name] ?? ""}
          onChange={(v) => onChange(f.name, v)}
          disabled={disabled}
          invalid={invalid}
          autoFocus={autoFocus && i === 0}
        />
      ))}
    </div>
  );
}

function Field({
  id,
  field,
  value,
  onChange,
  disabled,
  invalid,
  autoFocus,
}: {
  id: string;
  field: SetupField;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  invalid: boolean;
  autoFocus: boolean;
}) {
  const [shown, setShown] = useState(false);
  const mono = !field.masked && field.name !== "email" && /id$/i.test(field.name);
  return (
    <div className="flex flex-col gap-1.5" data-field={field.name}>
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {field.label}
      </label>
      <div className="relative">
        <Input
          id={id}
          name={field.name}
          type={field.masked && !shown ? "password" : field.name === "email" ? "email" : "text"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          autoComplete={autoComplete(field)}
          spellCheck={false}
          autoFocus={autoFocus}
          className={field.masked || mono ? "font-mono" : undefined}
        />
        {field.masked && (
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-label={shown ? `Hide ${field.label}` : `Show ${field.label}`}
            aria-pressed={shown}
            disabled={disabled}
            className="absolute inset-y-0 end-0 flex w-8 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-64 [&_svg]:size-4"
          >
            {shown ? <EyeOff /> : <Eye />}
          </button>
        )}
      </div>
      {field.hint && <p className="text-muted-foreground text-xs">{field.hint}</p>}
    </div>
  );
}
