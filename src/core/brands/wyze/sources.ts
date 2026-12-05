/**
 * Wyze stream sources: `wyze://` URLs for streamd, built from the stored
 * connection details of supported cameras. The shape is go2rtc v1.10.0's
 * (`internal/wyze` builds the same):
 *
 *   wyze://<ip>?uid=<p2pId>&enr=<enr>&mac=<mac>&model=<model>&dtls=true
 *
 * `dtls=true` only when the camera wants DTLS; go2rtc plays DTLS firmware
 * only, so streamd reports the others as unsupported. Secret: only the
 * stream server client uses these. See docs/architecture/stream-server.md.
 */

import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { IOTC_INFO_PATH, listCameras, storedConnections, type WyzeConnection } from "./cameras";
import { modelInfo } from "./models";

/** How long details from `get_iotc_info` are trusted before `sources()` asks again. */
export const IOTC_TTL_MS = 60 * 60 * 1000;

/** The go2rtc source URL for one camera, or null when a detail is missing. */
export function sourceUrl(c: WyzeConnection): string | null {
  if (!c.ip || !c.p2pId || !c.enr || !c.mac || !c.model) return null;
  const q = new URLSearchParams({ uid: c.p2pId, enr: c.enr, mac: c.mac, model: c.model });
  if (c.dtls) q.set("dtls", "true");
  return `wyze://${c.ip}?${q.toString()}`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/**
 * Fills the p2p id and `enr` from `get_iotc_info` for supported cameras the
 * list left without them (or whose last answer is older than an hour, or
 * that are in `fresh`), and stores them. One request per such camera, in turn.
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
    let p: Record<string, unknown> = {};
    try {
      const data = await client.app<{ params?: Record<string, unknown> }>({
        path: IOTC_INFO_PATH,
        body: { device_mac: c.mac, device_model: c.model },
        effect: "query",
      });
      p = data?.params ?? {};
    } catch (err) {
      // Wyze refusing one camera (unknown device, bad parameter) leaves that camera with its old details until the next hour.
      // Anything else (no session, rate limit, network) ends the read.
      if (!(err instanceof BackendError && err.code === "brand_error")) throw err;
    }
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
 * camera list first when nothing is stored yet. `fresh`: cameras whose keys
 * the stream server just refused (`auth`); their details come from
 * `get_iotc_info` again whatever their age.
 */
export async function listSources(ctx: WyzeContext, fresh: readonly M.CameraId[] = []): Promise<M.StreamSource[]> {
  if ((await ctx.load()).cameras === undefined) await listCameras(ctx);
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
