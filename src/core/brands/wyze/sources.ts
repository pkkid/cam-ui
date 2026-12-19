/**
 * Wyze stream sources: `wyze://` URLs for streamd, built from the stored
 * connection details of supported cameras. The shape is go2rtc v1.10.0's
 * (`internal/wyze` builds the same):
 *
 *   wyze://<ip>?uid=<p2pId>&enr=<enr>&mac=<mac>&model=<model>&dtls=true
 *
 * `&ptz=true` follows for models with the `ptz` capability, and
 * `&settings=<names>` for the controls the property map routes over the
 * camera session (stream-server.md#settings; none until M6.8 maps one).
 * `dtls=true` only when the camera wants DTLS; the LAN worker plays DTLS firmware
 * only, so streamd reports the others as unsupported. Secret: only the
 * stream server client uses these. See docs/architecture/stream-server.md.
 */

import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { DEVICE_INFO_PATH, IOTC_INFO_PATH, isOpaqueId, listCameras, storedConnections, type WyzeConnection } from "./cameras";
import type { WyzeClient } from "./client";
import { fetchKvsSource } from "./kvs";
import { modelCapabilities, modelInfo } from "./models";
import { modelControls } from "./properties";

/** How long details asked per camera are trusted before `sources()` asks again. */
export const IOTC_TTL_MS = 60 * 60 * 1000;

/** The worker's source URL for one camera, or null when a detail is missing. */
export function sourceUrl(c: WyzeConnection): string | null {
  if (!c.ip || !c.p2pId || !c.enr || !c.mac || !c.model) return null;
  const q = new URLSearchParams({ uid: c.p2pId, enr: c.enr, mac: c.mac, model: c.model });
  if (c.dtls) q.set("dtls", "true");
  // The stream server pans only a source that says it can: from the model's capabilities.
  if (modelCapabilities(c.model).capabilities.includes("ptz")) q.set("ptz", "true");
  const settings = sessionSettings(c.model);
  // Commas stay literal: streamd splits the list on them.
  return `wyze://${c.ip}?${q.toString()}${settings.length ? `&settings=${settings.join(",")}` : ""}`;
}

/** The settings streamd takes over the camera session, by name (stream-server.md#settings). */
export const SESSION_SETTINGS: readonly M.Capability[] = ["night_vision", "status_light", "flip", "logo"];

/**
 * The model's controls whose route is the camera session, as the property
 * map (properties.ts) marks them: `via: "session"`, which M6.8 adds where a
 * public source shows the K-command. Empty until then.
 */
export function sessionSettings(model: string): M.Capability[] {
  const controls = modelControls(model);
  return SESSION_SETTINGS.filter((name) => (controls[name] as { via?: string } | undefined)?.via === "session");
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/**
 * One per-camera read that Wyze may refuse: its data, or null when Wyze
 * refused it for this camera (unknown device, bad parameter, or the gateway
 * error `get_iotc_info` answered in the capture). Anything else (no
 * session, rate limit, network) ends the read.
 */
async function ask(client: WyzeClient, path: string, c: WyzeConnection): Promise<Record<string, unknown> | null> {
  try {
    const data = await client.app<Record<string, unknown> | null>({ path, body: { device_mac: c.mac, device_model: c.model }, effect: "query" });
    return data && typeof data === "object" ? data : null;
  } catch (err) {
    if (err instanceof BackendError && err.code === "brand_error") return null;
    throw err;
  }
}

/**
 * Fills the p2p id and `enr` for supported cameras the list left without
 * them (or whose last answer is older than an hour, or that are in
 * `fresh`), and stores them. First `get_iotc_info` (`data.params`, as public
 * clients describe it); when that gives no keys, `get_device_Info`, which
 * the capture (2026-12-05) shows carrying `p2p_id`, `enr`, `ip` and `dtls`
 * while `get_iotc_info` answered a gateway error. In turn, one camera at a time.
 */
async function fillFromIotc(ctx: WyzeContext, connections: Record<M.CameraId, WyzeConnection>, fresh: ReadonlySet<M.CameraId>): Promise<Record<M.CameraId, WyzeConnection>> {
  const now = ctx.clock();
  const stale = Object.entries(connections).filter(([id, c]) => {
    if (modelInfo(c.model).path !== "tutk") return false;
    if (fresh.has(id)) return true;
    if (c.iotcAt !== undefined) return now - c.iotcAt >= IOTC_TTL_MS;
    return !c.p2pId || !c.enr || !c.ip;
  });
  if (stale.length === 0) return connections;
  const client = await ctx.client();
  const filled: Record<M.CameraId, WyzeConnection> = {};
  for (const [id, c] of stale) {
    const iotc = await ask(client, IOTC_INFO_PATH, c);
    let p: Record<string, unknown> = iotc?.params && typeof iotc.params === "object" ? (iotc.params as Record<string, unknown>) : {};
    if (!str(p.p2p_id) || !str(p.enr)) {
      const d = (await ask(client, DEVICE_INFO_PATH, c)) ?? {};
      p = { p2p_id: str(d.p2p_id) ?? p.p2p_id, enr: str(d.enr) ?? p.enr, ip: str(d.ip) ?? p.ip, dtls: d.dtls ?? p.dtls };
    }
    // Refused both ways: the camera keeps its old details until the next hour.
    filled[id] = {
      ...c,
      p2pId: str(p.p2p_id) ?? c.p2pId,
      enr: str(p.enr) ?? c.enr,
      ip: c.ip ?? str(p.ip),
      dtls: p.dtls === undefined ? c.dtls : p.dtls === 1 || p.dtls === "1",
      iotcAt: now,
    };
  }
  // Merge into what is stored now: a camera list read meanwhile wins for every camera but these.
  const latest = await storedConnections(ctx);
  const next = { ...latest };
  for (const [id, c] of Object.entries(filled)) if (latest[id]?.mac === c.mac) next[id] = { ...latest[id], ...c, ip: latest[id]?.ip ?? c.ip };
  await ctx.save({ cameras: next });
  return next;
}

/**
 * Sources for every supported camera with complete details. Reads the
 * camera list first when nothing is stored yet or the stored ids are M3's. `fresh`: cameras whose keys
 * the stream server just refused (`auth`); their details are asked again
 * whatever their age.
 */
export async function listSources(ctx: WyzeContext, fresh: readonly M.CameraId[] = []): Promise<M.StreamSource[]> {
  // Nothing stored yet, or details stored by M3 under "wyze:<MAC>" ids: read the list (which also moves their settings).
  const stored = (await ctx.load()).cameras;
  if (stored === undefined || Object.keys(stored).some((id) => !isOpaqueId(id))) await listCameras(ctx);
  const connections = await fillFromIotc(ctx, await storedConnections(ctx), new Set(fresh));
  const out: M.StreamSource[] = [];
  for (const [camera, c] of Object.entries(connections)) {
    const path = modelInfo(c.model).path;
    if (!path) continue;
    const url = sourceUrl(c);
    if (url) out.push({ camera, url, path });
  }
  return out;
}

/** True when the client is pointed at a loopback fake (dev and tests): only then may a signaling URL be loopback. */
function fakeSignaling(ctx: WyzeContext): boolean {
  const origin = ctx.deps.hosts?.appCore ?? ctx.deps.fakeOrigin ?? null;
  if (!origin) return false;
  const host = new URL(origin).hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

/**
 * `Backend.streamSource`: one fresh source for one camera on one path.
 * `webrtc`: `get-streams` (kvs.ts), for models that offer it; calls for the
 * same camera while one is in flight share it, and nothing is kept after it
 * answers, so a source is never handed out past its expiry. `tutk`: the
 * camera's `wyze://` source from the stored details. Null for any other
 * path, a camera that does not offer it, or one not in the account.
 */
export function createWyzeStreamSource(ctx: WyzeContext): (camera: M.CameraId, path: M.StreamPath, options?: { ifSpare: boolean }) => Promise<M.StreamSource | null> {
  const inFlight = new Map<M.CameraId, Promise<M.StreamSource | null>>();
  const webrtc = (camera: M.CameraId): Promise<M.StreamSource | null> => {
    const running = inFlight.get(camera);
    if (running) return running;
    const p = (async () => {
      let c = (await storedConnections(ctx))[camera];
      if (!c) {
        await listCameras(ctx);
        c = (await storedConnections(ctx))[camera];
      }
      if (!c || !modelInfo(c.model).webrtc) return null;
      return fetchKvsSource(await ctx.client(), camera, c, ctx.clock, fakeSignaling(ctx));
    })().finally(() => inFlight.delete(camera));
    inFlight.set(camera, p);
    return p;
  };
  return async (camera, path, options) => {
    if (options?.ifSpare && !(await ctx.client()).limiter.hasSpareBudget()) return null;
    if (path === "webrtc") return webrtc(camera);
    if (path !== "tutk") return null;
    return (await listSources(ctx)).find((s) => s.camera === camera && s.path === "tutk") ?? null;
  };
}
