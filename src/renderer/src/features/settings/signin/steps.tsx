/**
 * The sign-in dialog's step bodies (docs/ux/pages/sign-in.md, mockup
 * 05-sign-in): the account fields, the API key with its developer console
 * link, the six-digit code, and Cameras found. Each is presentational: the
 * dialog (SignInDialog.tsx) owns the state and runs the commands, so these
 * render the same in a test as in the window.
 */
import { ArrowLeft, CircleAlert, ExternalLink, Info, KeyRound, ShieldCheck } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";

import { DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Status } from "~/components/ui/status";
import { cn } from "~/lib/utils";
import { CODE_LENGTH, type FoundCamera, type SetupField, foundStatusText, foundSummary, KEY_CONSOLE_URL, MEMORY_ONLY } from "../logic";
import { SetupForm } from "./SetupForm";

/** Title and lead at the top of every step. */
export function StepHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 pe-8">
      <DialogTitle className="text-base">{title}</DialogTitle>
      {children && <DialogDescription className="text-pretty text-muted-foreground text-xs leading-normal">{children}</DialogDescription>}
    </div>
  );
}

/** "Back" above a step's title. */
export function BackLink({ onBack, disabled = false }: { onBack: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onBack}
      disabled={disabled}
      className="-mb-1 flex cursor-pointer items-center gap-1.5 self-start text-muted-foreground text-xs hover:text-foreground disabled:opacity-64"
    >
      <ArrowLeft className="size-3.5" />
      Back
    </button>
  );
}

/** A problem under the fields, read out when it appears. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-destructive-foreground text-xs">
      <CircleAlert className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** The rate-limit countdown, outside the alert so a screen reader does not read it out every second. */
export function Countdown({ children }: { children: ReactNode }) {
  return (
    <p data-slot="countdown" aria-live="off" className="-mt-2 ps-5 text-muted-foreground text-xs tabular-nums">
      {children}
    </p>
  );
}

/** A dim line with an icon at the foot of a step. */
export function FootNote({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <p className="flex items-center gap-1.5 text-muted-foreground/70 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0">{icon}{children}</p>;
}

type FormStepProps = {
  label: string;
  fields: ReadonlyArray<SetupField>;
  values: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
  busy: boolean;
  error: string | null;
  /** While a rate limit lasts: "Try again in 4:59." */
  waiting: string | null;
  onBack?: () => void;
};

/** Step 1 (or a brand's only form step): the account fields. */
export function AccountStep({ label, keyed, ...form }: FormStepProps & { keyed: boolean }) {
  return (
    <>
      {form.onBack && <BackLink onBack={form.onBack} disabled={form.busy} />}
      <StepHeading title={`Sign in to ${label}`}>
        {keyed
          ? `See every camera on your ${label} account on one screen. Use the email and password you use in the ${label} app.`
          : `Enter what ${label} needs to list your cameras.`}
      </StepHeading>
      <FormBody {...form} />
      {keyed && (
        <FootNote icon={<ShieldCheck />}>Next, your {label} API key. Nothing is sent until then.</FootNote>
      )}
    </>
  );
}

/** Step 2: the API key, with why it is needed and where to get one. */
export function KeyStep({ label, ...form }: FormStepProps) {
  return (
    <>
      {form.onBack && <BackLink onBack={form.onBack} disabled={form.busy} />}
      <StepHeading title={`Add your ${label} API key`}>
        {label} requires a personal API key for apps other than its own. It takes a minute and is free.
      </StepHeading>
      <a
        href={KEY_CONSOLE_URL}
        target="_blank"
        rel="noreferrer"
        className="-mt-1 inline-flex items-center gap-1.5 self-start text-primary text-xs underline-offset-4 hover:underline [&_svg]:size-3.5"
      >
        <KeyRound />
        Get a key from {label}
        <ExternalLink />
      </a>
      <FormBody {...form} />
      <FootNote icon={<ShieldCheck />}>Your password is used once to sign in and never stored.</FootNote>
    </>
  );
}

function FormBody({ fields, values, onChange, busy, error, waiting }: Omit<FormStepProps, "label" | "onBack">) {
  return (
    <>
      <SetupForm fields={fields} values={values} onChange={onChange} disabled={busy} invalid={!!error && !waiting} />
      {error && <ErrorLine>{error}</ErrorLine>}
      {waiting && <Countdown>{waiting}</Countdown>}
    </>
  );
}

/** Step 3, only when the brand asks: six boxes that advance as you type, step back on Backspace and fill from a paste (as Mesh UI). */
export function CodeStep({
  lead,
  digits,
  onDigits,
  onSubmit,
  onBack,
  busy,
  error,
  wrong,
  waiting,
  sandboxHint,
}: {
  lead: string;
  digits: ReadonlyArray<string>;
  onDigits: (digits: string[]) => void;
  /** The sixth digit submits. */
  onSubmit: (code: string) => void;
  onBack: () => void;
  busy: boolean;
  error: string | null;
  wrong: boolean;
  waiting: string | null;
  /** Demo: which code to type. */
  sandboxHint: string | null;
}) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => boxes.current[0]?.focus(), []);
  // After a wrong code the boxes come back enabled; put the caret on the last one.
  useEffect(() => {
    if (!busy && wrong) boxes.current[CODE_LENGTH - 1]?.focus();
  }, [busy, wrong]);

  const fill = (from: number, chars: string) => {
    const next = [...digits];
    let at = from;
    for (const ch of chars.replace(/\D/g, "")) {
      if (at >= CODE_LENGTH) break;
      next[at++] = ch;
    }
    onDigits(next);
    boxes.current[Math.min(at, CODE_LENGTH - 1)]?.focus();
    const joined = next.join("");
    if (joined.length === CODE_LENGTH && at === CODE_LENGTH) onSubmit(joined);
  };
  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      e.preventDefault();
      const next = [...digits];
      const at = next[i] ? i : Math.max(0, i - 1);
      next[at] = "";
      onDigits(next);
      boxes.current[at]?.focus();
    } else if (e.key === "ArrowLeft") boxes.current[Math.max(0, i - 1)]?.focus();
    else if (e.key === "ArrowRight") boxes.current[Math.min(CODE_LENGTH - 1, i + 1)]?.focus();
  };
  const onPaste = (i: number, e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text").replace(/\D/g, "");
    fill(text.length >= CODE_LENGTH ? 0 : i, text);
  };

  return (
    <>
      <BackLink onBack={onBack} disabled={busy} />
      <StepHeading title="Enter your code">{lead}</StepHeading>
      <div className="flex flex-col gap-1.5">
        <div id="signin-code-label" className="text-muted-foreground text-xs">
          Code
        </div>
        <div role="group" aria-labelledby="signin-code-label" className="grid grid-cols-6 gap-2">
          {digits.map((d, i) => (
            <input
              // Fixed length, so the index is the identity.
              key={i}
              ref={(el) => {
                boxes.current[i] = el;
              }}
              aria-label={`Digit ${i + 1}`}
              inputMode="numeric"
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={1}
              value={d}
              disabled={busy}
              aria-invalid={wrong || undefined}
              onChange={(e) => fill(i, e.target.value.slice(-1))}
              onKeyDown={(e) => onKeyDown(i, e)}
              onPaste={(e) => onPaste(i, e)}
              onFocus={(e) => e.target.select()}
              className={cn(
                // The app's input look (components/ui/input.tsx), taller so a digit is easy to read.
                "h-11 w-full min-w-0 rounded-lg border border-input bg-background text-center font-mono font-semibold text-foreground text-xl shadow-xs/5 outline-none ring-ring/24 transition-shadow focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-inset disabled:opacity-64 dark:bg-input/32",
                wrong && "border-destructive/36 text-destructive-foreground",
              )}
            />
          ))}
        </div>
        {sandboxHint && <p className="text-muted-foreground text-xs">{sandboxHint}</p>}
      </div>
      {error && <ErrorLine>{error}</ErrorLine>}
      {waiting && <Countdown>{waiting}</Countdown>}
      <FootNote icon={<Info />}>Only asked when your account uses two-step verification.</FootNote>
    </>
  );
}

/** Step 4: every camera found, with how it will stream; unsupported ones are listed so nothing silently disappears. */
export function CamerasStep({
  label,
  cameras,
  loading,
  error,
  memoryOnly,
}: {
  label: string;
  cameras: ReadonlyArray<FoundCamera> | null;
  loading: boolean;
  error: string | null;
  memoryOnly: boolean;
}) {
  const summary = cameras ? foundSummary(cameras) : null;
  return (
    <>
      <StepHeading title={summary?.title ?? (loading ? "Finding your cameras…" : "Signed in")}>
        {summary?.lead ?? (loading ? `Reading the camera list from ${label}.` : null)}
      </StepHeading>
      {cameras && cameras.length > 0 && (
        <ul data-slot="found-cameras" className="flex max-h-72 flex-col divide-y divide-border/50 overflow-y-auto rounded-xl border">
          {cameras.map((c) => (
            <li key={c.id || c.name} className="flex items-center gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{c.name}</span>
                {c.model && <span className="truncate text-muted-foreground text-xs">{c.model}</span>}
              </div>
              <Status tone={c.status === "not_supported" ? "muted" : "success"} className="shrink-0 text-xs">
                {foundStatusText(c.status, label, c.text)}
              </Status>
            </li>
          ))}
        </ul>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
      {memoryOnly && <FootNote icon={<Info />}>{MEMORY_ONLY}</FootNote>}
    </>
  );
}
