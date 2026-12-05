/**
 * Sign in… (Settings, Camera accounts): one brand's sign-in in a dialog
 * (docs/ux/pages/sign-in.md; mockup 05-sign-in is this dialog's content).
 *
 * The steps come from the brand's `SetupSpec` (`account.get` carries it):
 * a setup with a key id and API key gets Wyze's two form steps (account,
 * then API key with the developer console link); any other brand gets one
 * form with all its fields. `auth.login.start` runs on the last form step;
 * a `needs_verification` answer shows the six-digit code step
 * (`auth.login.verify`). Signed in, Cameras found lists what `camera.import`
 * read (models from `camera.list`), then **Open the wall**.
 *
 * Errors show where sign-in.md says: a wrong password under the account
 * fields, a rejected key on the key step, a wrong code under the boxes, and a
 * rate limit as a countdown with the button disabled until it ends. Values
 * live in this component's state only and are cleared when it closes.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { navigate } from "~/app/router";
import { execute, invalidate } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import type { AuthStatus, CameraView, LoginOutcome, VerificationMethod } from "../../../../../core/model";
import {
  type AccountRow,
  CODE_LENGTH,
  codeLead,
  countdownText,
  type FoundCamera,
  formSteps,
  foundCameras,
  loginProblem,
  type SignInProblem,
  type SignInStep,
  secondsLeft,
  verifyProblem,
} from "../logic";
import { AccountStep, CamerasStep, CodeStep, KeyStep } from "./steps";

const emptyDigits = () => Array<string>(CODE_LENGTH).fill("");

type CodeState = { hint: string | null; offered: VerificationMethod[] };
type CodeProblem = { message: string; retryAt: number | null; wrong: boolean };
type Found = { cameras: FoundCamera[] | null; loading: boolean; error: string | null; memoryOnly: boolean };

const NO_FOUND: Found = { cameras: null, loading: false, error: null, memoryOnly: false };

export function SignInDialog({ account, onClose, demo }: { account: AccountRow | null; onClose: () => void; demo: boolean }) {
  // Keep the last account while the dialog animates out.
  const [shown, setShown] = useState(account);
  if (account && account !== shown) setShown(account);
  const row = account ?? shown;
  const label = row?.label ?? "";
  const steps = useMemo(() => (row ? formSteps(row.setup) : []), [row?.setup]);
  const keyed = steps.length > 1;

  const [step, setStep] = useState<SignInStep>({ kind: "form", index: 0 });
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SignInProblem | null>(null);
  const [code, setCode] = useState<CodeState>({ hint: null, offered: [] });
  const [digits, setDigits] = useState<string[]>(emptyDigits);
  const [codeProblem, setCodeProblem] = useState<CodeProblem | null>(null);
  const [found, setFound] = useState<Found>(NO_FOUND);
  const [now, setNow] = useState(() => Date.now());
  // When a rate limit ends (epoch ms). Kept apart from the error lines so Back cannot lift it.
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  // Bumped on each opening and closing: a reply that arrives after it changed belongs to an old dialog and is dropped.
  const generation = useRef(0);

  // Each opening starts empty, and a closed dialog forgets what was typed (reset at the next opening, so the
  // closing animation keeps its step).
  useEffect(() => {
    generation.current++;
    if (account === null) return;
    setLockUntil(null);
    setStep({ kind: "form", index: 0 });
    setValues({});
    setBusy(false);
    setProblem(null);
    setCode({ hint: null, offered: [] });
    setDigits(emptyDigits());
    setCodeProblem(null);
    setFound(NO_FOUND);
  }, [account?.brand, account === null]);

  // A rate limit counts down once a second until it ends, on every step; then the lock lifts.
  useEffect(() => {
    if (lockUntil === null) return;
    setNow(Date.now());
    const t = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= lockUntil) setLockUntil(null);
    }, 1000);
    return () => clearInterval(t);
  }, [lockUntil]);
  const left = secondsLeft(lockUntil, now);
  const waiting = lockUntil !== null && left > 0 ? countdownText(left) : null;

  if (!row) return null;
  const brand = row.brand;

  const fields = step.kind === "form" ? (steps[step.index] ?? []) : [];
  const stepFilled = fields.every((f) => (values[f.name] ?? "").trim() !== "");
  const formProblem = step.kind === "form" && problem?.step === step.index ? problem : null;

  const loadCameras = async () => {
    const gen = generation.current;
    setFound({ ...NO_FOUND, loading: true });
    const status = await execute<AuthStatus>("auth.status");
    const memoryOnly = status.ok && new Map(status.result.brands.map((s) => [s.brand, s.storage])).get(brand) === "memory";
    // camera.import re-reads the brand's cameras and keys; until a brand has it, the list it already read.
    let res = await execute<unknown>("camera.import", { brand });
    if (!res.ok && res.error.code === "unknown_command") res = await execute<unknown>("camera.list");
    invalidate();
    // camera.import names each camera; its model comes from the camera list.
    const list = await execute<CameraView[]>("camera.list");
    const models = new Map(list.ok ? list.result.map((c) => [c.id, c.modelName]) : []);
    if (gen !== generation.current) return;
    setFound(
      res.ok
        ? { cameras: foundCameras(res.result, models), loading: false, error: null, memoryOnly }
        : { cameras: null, loading: false, error: `Signed in, but the camera list did not load: ${res.error.message}`, memoryOnly },
    );
  };

  const signedIn = () => {
    setStep({ kind: "cameras" });
    void loadCameras();
  };

  const submitForm = async () => {
    if (step.kind !== "form" || busy || !stepFilled || left > 0) return;
    if (step.index < steps.length - 1) {
      setProblem(null);
      setStep({ kind: "form", index: step.index + 1 });
      return;
    }
    const gen = generation.current;
    setBusy(true);
    const res = await execute<LoginOutcome>("auth.login.start", { brand, fields: values });
    if (gen !== generation.current) return;
    setBusy(false);
    if (!res.ok) {
      const p = loginProblem(res.error, label, steps.length, Date.now());
      setProblem(p);
      if (p.retryAt !== null) setLockUntil(p.retryAt);
      setStep({ kind: "form", index: p.step });
      return;
    }
    setProblem(null);
    if (res.result.state === "needs_verification") {
      setCode({ hint: res.result.hint, offered: res.result.offered });
      setDigits(emptyDigits());
      setCodeProblem(null);
      setStep({ kind: "code" });
      return;
    }
    signedIn();
  };

  const submitCode = async (value = digits.join("")) => {
    if (value.length !== CODE_LENGTH || busy || left > 0) return;
    const gen = generation.current;
    setBusy(true);
    const res = await execute<LoginOutcome>("auth.login.verify", { brand, code: value });
    if (gen !== generation.current) return;
    setBusy(false);
    if (!res.ok) {
      const p = verifyProblem(res.error, label, Date.now());
      setCodeProblem(p);
      if (p.retryAt !== null) setLockUntil(p.retryAt);
      return;
    }
    signedIn();
  };

  const back = () => {
    setProblem(null);
    setCodeProblem(null);
    setStep(step.kind === "code" ? { kind: "form", index: steps.length - 1 } : { kind: "form", index: Math.max(0, step.kind === "form" ? step.index - 1 : 0) });
  };

  const openWall = () => {
    onClose();
    navigate("/");
  };

  const primary =
    step.kind === "cameras"
      ? { label: "Open the wall", disabled: found.loading, run: openWall }
      : step.kind === "code"
        ? { label: "Verify", disabled: busy || left > 0 || digits.join("").length !== CODE_LENGTH, run: () => void submitCode() }
        : { label: step.index < steps.length - 1 ? "Continue" : "Sign in", disabled: busy || left > 0 || !stepFilled, run: () => void submitForm() };

  const formProps = {
    label,
    fields,
    values,
    onChange: (name: string, value: string) => {
      setValues((v) => ({ ...v, [name]: value }));
      if (formProblem && formProblem.retryAt === null) setProblem(null);
    },
    busy,
    error: formProblem ? formProblem.message : null,
    waiting,
  };

  return (
    <Dialog open={account !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md bg-background" data-slot="signin-dialog" data-step={step.kind === "form" ? `form-${step.index}` : step.kind}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!primary.disabled) primary.run();
          }}
          className="flex min-h-0 flex-col"
        >
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-5 pb-6">
            {step.kind === "form" && step.index === 0 && <AccountStep {...formProps} keyed={keyed} />}
            {step.kind === "form" && step.index > 0 && <KeyStep {...formProps} onBack={back} />}
            {step.kind === "code" && (
              <CodeStep
                lead={codeLead(label, code.offered, code.hint)}
                digits={digits}
                onDigits={(d) => {
                  setDigits(d);
                  if (codeProblem?.retryAt === null) setCodeProblem(null);
                }}
                onSubmit={(v) => void submitCode(v)}
                onBack={back}
                busy={busy}
                error={codeProblem?.message ?? null}
                wrong={codeProblem?.wrong ?? false}
                waiting={waiting}
                sandboxHint={demo ? "Demo mode: no code is sent. Enter 123456." : null}
              />
            )}
            {step.kind === "cameras" && <CamerasStep label={label} {...found} />}
          </div>
          <div className="flex items-center justify-end gap-2 rounded-b-[17px] border-t bg-muted/72 px-5 py-4">
            {busy && <Spinner className="me-auto" />}
            <Button size="sm" variant="outline" onClick={onClose}>
              {step.kind === "cameras" ? "Close" : "Cancel"}
            </Button>
            <Button size="sm" type="submit" disabled={primary.disabled}>
              {primary.label}
            </Button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
