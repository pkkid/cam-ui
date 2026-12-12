import { useEffect, useRef, useState } from "react";
import { affectedBy, execute, invalidate, mountQuery, useQuery } from "~/app/useCommand";
import type { ConfirmAsk } from "~/components/ui/confirm";
import { trackWrite } from "~/components/ui/status";
import { toast } from "~/components/ui/toast";
import type { ExecuteError, ExecuteResult } from "../../../../../core/errors";
import type { CameraChange, SettingsSnapshot } from "../../../../../core/model";

export type WriteDeps = {
  execute: (id: string, params: Record<string, unknown>) => Promise<ExecuteResult<CameraChange>>;
  confirm: (ask: ConfirmAsk) => Promise<boolean>;
  failed: (failure: string, detail: string) => void;
};

export type WriteRequest = {
  id: string;
  params: Record<string, unknown>;
  ask: Omit<ConfirmAsk, "message">;
  failure: string;
};

/** Only needs_confirm (before dispatch) can lead to another execute. */
export async function runCameraWrite(deps: WriteDeps, req: WriteRequest) {
  let res = await deps.execute(req.id, req.params);
  if (!res.ok && res.error.code === "needs_confirm") {
    if (!await deps.confirm({ ...req.ask, message: res.error.message })) return null;
    res = await deps.execute(req.id, { ...req.params, confirm: true });
  }
  if (!res.ok) deps.failed(req.failure, res.error.message);
  return res;
}

export function appWriteDeps(confirm: WriteDeps["confirm"]): WriteDeps {
  return {
    execute: async (id, params) => {
      const res = await trackWrite(execute<CameraChange>(id, params));
      if (res.ok || id === "camera.spotlight.set") invalidate(affectedBy(id));
      return res;
    },
    confirm,
    failed: (failure, detail) => toast.error(failure, { detail }),
  };
}

type Snapshot = SettingsSnapshot<"alerts" | "detection">;
export type SwitchField = SettingsSnapshot<"alerts">["fields"]["notifications"];
export type Edit = {
  confirmed: boolean;
  draft: boolean;
  error?: ExecuteError;
};

export function resolveEdit(expected: boolean, draft: boolean, result: ExecuteResult<CameraChange>): Edit {
  if (result.ok) return { confirmed: result.result.value === true, draft };
  const setting = result.error.detail?.setting;
  const confirmed = setting && "actual" in setting ? setting.actual : expected;
  return { confirmed, draft, error: result.error };
}

export type CameraSwitch = {
  field?: SwitchField;
  hidden: boolean;
  loading: boolean;
  saving: boolean;
  paused?: boolean;
  edit?: Edit;
  readError?: ExecuteError;
  refresh: () => void;
  change: (request: WriteRequest, draft: boolean) => void;
};

/** Mounted once per field in the keyed camera shell, including during search
 * and detail navigation. The shared query participates in topbar Refresh
 * without holding the page transition (and live video) for first read. */
export function useCameraWrite(
  camera: string, group: Snapshot["group"], enabled: boolean, confirm: WriteDeps["confirm"],
  alarm?: "smokeAlarm" | "coAlarm",
): CameraSwitch {
  const id = "camera.settings.get";
  const { data, error, loading, refetch } = useQuery<Snapshot>(id, { camera, group }, { enabled: false });
  const [edit, setEdit] = useState<Edit>();
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    setEdit(undefined);
    setSaving(false);
    // Notifications owns the single alerts query, including alarm-only profiles.
    if (!alarm) void refetch();
    return () => { generation.current++; running.current = false; };
  }, [enabled, refetch, alarm]);
  useEffect(() => {
    if (enabled && !saving && !alarm) return mountQuery(id, { camera, group });
  }, [camera, group, enabled, saving, alarm]);

  const field = data?.group === "alerts" ? data.fields[alarm ?? "notifications"] : data?.fields.motionDetection;
  const readable = field && "value" in field && !data?.stale && !error;
  const hidden = !!(alarm && data && !field) || error?.code === "not_supported" || !!(field && !("value" in field) && field.availability !== "unavailable");
  // A failed reload (including split motion) cannot erase an unresolved draft.
  useEffect(() => {
    if (!running.current && readable) setEdit(undefined);
  }, [data, readable]);

  const limit = error ?? edit?.error;
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const seconds = limit?.detail?.retryAfterSec;
    if (!seconds) {
      setPaused(false);
      return;
    }
    setPaused(true);
    const timer = setTimeout(() => setPaused(false), seconds * 1000);
    return () => clearTimeout(timer);
  }, [limit]);

  async function change(request: WriteRequest, draft: boolean) {
    if (running.current || loading || !readable || field.availability !== "supported" || edit?.error) return;
    const expected = edit?.confirmed ?? field.value;
    running.current = true;
    const version = generation.current;
    const current = () => version === generation.current;
    const result = await runCameraWrite({
      execute: async (command, params) => {
        if (draft || params.confirm) {
          setSaving(true);
          setEdit({ confirmed: expected, draft });
        }
        return trackWrite(execute<CameraChange>(command, params));
      },
      confirm: async ask => current() && await confirm(ask) && current(),
      failed: (title, detail) => { if (current()) toast.error(title, { detail }); },
    }, { ...request, params: { ...request.params, camera, expected } });
    if (!current()) return;
    running.current = false;
    setSaving(false);
    if (!result) return;
    if (!result.ok && (result.error.code === "not_signed_in" || result.error.code === "not_supported")) {
      setEdit(undefined);
      if (result.error.code === "not_supported") void refetch({ fresh: true });
      return;
    }
    setEdit(resolveEdit(expected, draft, result));
    if (result.ok) {
      // Read the engine's verified configuration back into the query store.
      void refetch();
      invalidate(["camera.list", "camera.get"]);
    }
  }

  return {
    field: readable || field?.availability === "unavailable" ? field : undefined,
    hidden, saving, edit, paused, loading: loading || (!data && !error), readError: error ?? undefined,
    refresh: () => { if (!paused) void refetch({ fresh: true }); }, change,
  };
}
