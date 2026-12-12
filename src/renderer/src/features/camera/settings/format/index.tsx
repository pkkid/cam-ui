import { useLayoutEffect, useRef, useState } from "react";
import { bridge, execute, type QuerySnapshot } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import type { CameraView } from "../../../../../../core/model";
import type { Storage } from "../../../../../../core/settings-groups/camera-storage";
import { useConfirm } from "../../ControlsSection";
import { SettingRow } from "../Rows";

export function formatRevision(camera: CameraView, card?: Storage) {
  if (!camera.online || !camera.on || !camera.displayName.trim() ||
      !camera.capabilities.includes("sd_format") || !camera.capabilities.includes("sd_card") ||
      !card || card.stale || card.camera !== camera.id) return null;
  const { status, cardRevision, freeMb, totalMb } = card.fields;
  return "value" in status && status.value === "ready" && "value" in freeMb && "value" in totalMb &&
    "value" in cardRevision ? cardRevision.value : null;
}

type Props = {
  camera: CameraView;
  card?: Storage;
  disabled: boolean;
  refresh: () => Promise<QuerySnapshot<Storage>>;
  setBusy: (value: boolean) => void;
};

/** Keep the typed dialog bound to the exact target that opened it. */
function FormatButton({ name, revision, disabled, start, report }: {
  name: string; revision: number; disabled: boolean;
  start: () => void; report: (message: string) => void;
}) {
  const { confirm, dialog } = useConfirm();
  const active = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function request() {
    if (active.current || disabled) return;
    active.current = true;
    try {
      const result = await execute("camera.sd.format", { camera: name, cardRevision: revision });
      if (!mounted.current || result.ok) return;
      if (result.error.code !== "needs_confirm") return report(result.error.message);
      const ok = await confirm({
        title: `Format the card in ${name}?`, effect: "destructive", message: result.error.message,
        confirmLabel: "Format card", typeToConfirm: name,
      });
      if (ok && mounted.current) start();
    } finally {
      active.current = false;
    }
  }
  return <>
    <Button variant="outline" tone="danger" size="tool" disabled={disabled} onClick={request}>Format…</Button>
    {dialog}
  </>;
}

export function FormatCard({ camera, card, disabled, refresh, setBusy }: Props) {
  const revision = formatRevision(camera, card);
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState("");
  const [completed, setCompleted] = useState<number>();
  const [session, setSession] = useState(0);
  const generation = useRef(0);
  useLayoutEffect(() => {
    const stop = bridge().on?.(event => {
      if (event.type !== "session.changed" && event.type !== "demo.changed") return;
      setSession(++generation.current);
      setProgress("");
      setFailure("");
      setCompleted(undefined);
      setBusy(false);
    });
    return () => { generation.current++; stop?.(); };
  }, [camera.id, setBusy]);

  async function start() {
    if (revision === null || progress || disabled) return;
    const current = generation.current;
    setBusy(true);
    setProgress("Formatting card…");
    setCompleted(undefined);
    setFailure("");
    const result = await execute<Storage>("camera.sd.format", { camera: camera.displayName, cardRevision: revision, confirm: true });
    if (current !== generation.current) return;
    setProgress("Checking card status…");
    const latest = await refresh();
    if (current !== generation.current) return;
    setBusy(false);
    setProgress("");
    if (!result.ok) return setFailure(result.error.message);
    const verified = formatRevision(camera, result.result);
    if (latest.error || verified === null || formatRevision(camera, latest.data) !== verified) {
      setFailure("Could not verify formatting. Refresh card status.");
    } else setCompleted(verified);
  }

  if (revision === null && !progress && !failure) return null;
  return <Section title="Maintenance" data-format="" className="mt-3">
    {revision !== null && <Card>
      <SettingRow title="Format card" description="Erases all recordings on the card.">
        <FormatButton key={JSON.stringify([session, camera.id, camera.displayName, revision])}
          name={camera.displayName} revision={revision} disabled={disabled || !!progress} start={start} report={setFailure} />
      </SettingRow>
    </Card>}
    {(progress || completed === revision) && <p role="status" className="text-xs text-muted-foreground">{progress || "Card formatted."}</p>}
    {failure && <p role="alert" className="text-xs">{failure}</p>}
  </Section>;
}
