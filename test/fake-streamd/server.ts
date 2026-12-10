/**
 * A small Node stand-in for `cam-ui-streamd` that speaks the same contract
 * (docs/architecture/stream-server.md) for tests: the ready line, `hello`,
 * `cameras` and `quit` on stdin, the bearer-token HTTP API, exit when stdin
 * closes or the parent pid disappears. Run with node (type stripping):
 *
 *   node test/fake-streamd/server.ts [--mode <mode>] --listen 127.0.0.1:0 --parent-pid <pid>
 *
 * Modes, for tests only: `normal`; `crash` (exits 1 right after hello);
 * `no-ready` (never prints the ready line); `garbage` (prints a bad ready
 * line); `leaky` (writes the token and source URLs to stderr, to prove the
 * engine scrubs them, and puts them in each status lastError); `slow-hello`
 * (applies stdin 300ms late).
 *
 * `POST /cameras/{id}/settings` answers as streamd does: 204 for a setting
 * the camera's source lists (`settings=`), 501 for one it does not, 400 for
 * a bad body; the settings it took are in `seen`.
 *
 * Test-only endpoints, behind the token like the rest: `GET /__fake/seen`
 * (argv, whether any secret reached the environment, what arrived on stdin,
 * every request with whether it carried the token, the settings taken) and
 * `POST /__fake/crash` (exits 1).
 *
 * Imported by tests (not run), it only exports the helpers at the bottom.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import type { Endpoint, StreamdOptions } from "../../src/core/streams/process";

if (import.meta.main) main();

function main(): void {
  type Camera = { id: string; source: string; path: string | null; quality: "hd" | "sd" };

  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode = arg("--mode") ?? "normal";
  const listen = arg("--listen") ?? "127.0.0.1:0";
  const parentPid = Number(arg("--parent-pid") ?? "0");

  let token: string | null = null;
  let cameras: Camera[] = [];
  let quality: Record<string, string> = {};
  const settings: { camera: string; name: string; value: unknown }[] = [];
  const SETTING_VALUES: Record<string, (v: unknown) => boolean> = {
    night_vision: (v) => v === "auto" || v === "on" || v === "off",
    status_light: (v) => typeof v === "boolean",
    flip: (v) => typeof v === "boolean",
    logo: (v) => typeof v === "boolean",
  };
  /** The settings a source lists: one `settings=` key, comma separated. */
  const offered = (source: string): string[] => {
    const q = source.indexOf("?");
    const all = q >= 0 ? new URLSearchParams(source.slice(q + 1)).getAll("settings") : [];
    return all.length === 1 ? (all[0] as string).split(",") : [];
  };
  const requests: { method: string; path: string; authorized: boolean }[] = [];
  const started = new Date().toISOString();

  const log = (event: string, extra: Record<string, unknown> = {}) =>
    process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level: "info", event, ...extra })}\n`);

  // slow-hello applies stdin late, as a busy server might, to prove the engine waits for the token.
  const apply = (fn: () => void) => (mode === "slow-hello" ? setTimeout(fn, 300) : fn());
  createInterface({ input: process.stdin }).on("line", (line) => apply(() => {
    let msg: { type?: string; token?: string; cameras?: Camera[]; seq?: number };
    try {
      msg = JSON.parse(line);
    } catch {
      log("stdin", { code: "bad_message" });
      return;
    }
    if (msg.type === "hello" && typeof msg.token === "string") {
      token = msg.token;
      log("hello");
      if (mode === "leaky") log("hello", { msg: `token is ${token}` });
      if (mode === "crash") setTimeout(() => process.exit(1), 300);
    } else if (msg.type === "cameras" && Array.isArray(msg.cameras)) {
      cameras = msg.cameras;
      log("cameras", { count: cameras.length });
      // As streamd: echo the list's seq once it is in /status, so setCameras resolves on it.
      if (typeof msg.seq === "number") log("applied", { seq: msg.seq });
      if (mode === "leaky") for (const c of cameras) log("cameras", { camera: c.id, msg: `source ${c.source}` });
    } else if (msg.type === "quit") {
      process.exit(0);
    }
  }));
  process.stdin.on("end", () => process.exit(0));

  if (parentPid > 0) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        process.exit(0);
      }
    }, 200).unref();
  }

  const send = (res: ServerResponse, status: number, body?: unknown, type = "application/json") => {
    if (body === undefined) {
      res.writeHead(status).end();
      return;
    }
    res.writeHead(status, { "Content-Type": type }).end(typeof body === "string" ? body : JSON.stringify(body));
  };

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let data = "";
      req.on("data", (c: Buffer) => (data += c.toString()));
      req.on("end", () => resolve(data));
    });

  const secretInEnv = (): boolean => {
    const secrets = [...(token ? [token] : []), ...cameras.map((c) => c.source)];
    return Object.values(process.env).some((v) => v !== undefined && secrets.some((s) => v.includes(s)));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const authorized = token !== null && req.headers.authorization === `Bearer ${token}`;
    requests.push({ method: req.method ?? "", path: url.pathname, authorized });
    if (!authorized) return send(res, 401, { error: { code: "unauthorized", message: "unauthorized" } });

    if (req.method === "GET" && url.pathname === "/__fake/seen") {
      return send(res, 200, { argv, secretInEnv: secretInEnv(), hello: token !== null, cameras: cameras.map((c) => c.id), requests, settings });
    }
    if (req.method === "POST" && url.pathname === "/__fake/crash") {
      send(res, 204);
      setTimeout(() => process.exit(1), 10);
      return;
    }
    if (req.method === "GET" && url.pathname === "/status") {
      return send(res, 200, {
        cameras: cameras.map((c) => {
          const sd = quality[c.id] === "sd";
          return {
            id: c.id,
            state: "live",
            path: c.path,
            route: "lan",
            codec: "h264",
            width: sd ? 640 : 1920,
            height: sd ? 360 : 1080,
            fps: 20,
            kbps: sd ? 300 : 1200,
            viewers: 0,
            since: started,
            lastError: mode === "leaky" ? { code: "connect_failed", message: `could not reach ${c.source}`, at: started } : null,
          };
        }),
      });
    }
    const m = /^\/cameras\/([^/]+)\/([a-z]+)$/.exec(url.pathname);
    if (req.method === "POST" && m) {
      const id = decodeURIComponent(m[1] as string);
      const action = m[2];
      const body = await readBody(req);
      if (!cameras.some((c) => c.id === id)) return send(res, 404, { error: { code: "not_found", message: "unknown camera" } });
      if (action === "webrtc") {
        if (!body.startsWith("v=0")) return send(res, 400, { error: { code: "bad_params", message: "bad offer" } });
        return send(res, 201, `v=0\r\no=fake-streamd 1 1 IN IP4 127.0.0.1\r\ns=${id}\r\n`, "application/sdp");
      }
      if (action === "restart") return send(res, 204);
      if (action === "quality") {
        const q = (JSON.parse(body || "{}") as { quality?: string }).quality;
        if (q !== "hd" && q !== "sd") return send(res, 400, { error: { code: "bad_params", message: "bad quality" } });
        quality = { ...quality, [id]: q };
        return send(res, 204);
      }
      if (action === "ptz") return send(res, 501, { error: { code: "not_supported", message: "not supported" } });
      if (action === "settings") {
        let parsed: { name?: unknown; value?: unknown } = {};
        try {
          parsed = JSON.parse(body) as typeof parsed;
        } catch {}
        const name = typeof parsed.name === "string" ? parsed.name : "";
        const check = SETTING_VALUES[name];
        if (!check || !check(parsed.value) || Object.keys(parsed).length !== 2) return send(res, 400, { error: { code: "bad_request", message: "bad setting" } });
        const source = cameras.find((c) => c.id === id)?.source ?? "";
        if (!offered(source).includes(name)) return send(res, 501, { error: { code: "not_supported", message: "not offered" } });
        settings.push({ camera: id, name, value: parsed.value });
        return send(res, 204);
      }
    }
    send(res, 404, { error: { code: "not_found", message: "not found" } });
  });

  const [host, port] = listen.split(":");
  server.listen(Number(port ?? 0), host ?? "127.0.0.1", () => {
    const address = server.address();
    const bound = typeof address === "object" && address ? address.port : 0;
    if (mode === "no-ready") return;
    if (mode === "garbage") return void process.stdout.write("starting up\n");
    process.stdout.write(`${JSON.stringify({ ready: true, port: bound })}\n`);
  });
}

// ---------------------------------------------------------------------------
// Helpers for tests

export const FAKE_STREAMD = resolve(import.meta.dirname, "server.ts");

/** Options that run this fake under node in the given mode, with a short backoff. */
export const fakeOptions = (mode = "normal", extra: Partial<StreamdOptions> = {}): StreamdOptions => ({
  command: process.execPath,
  args: [FAKE_STREAMD, "--mode", mode],
  backoffMs: () => 20,
  ...extra,
});

/** Invented cameras; the `enr` values say s3cr3t so tests can grep for leaks. */
export const FAKE_CAMERAS = [
  { id: "cam-1", source: "wyze://192.0.2.10?uid=FAKEUID0001&enr=s3cr3t-enr-one&mac=AABBCCDDEE01&model=HL_CAM4", path: "tutk", quality: "hd" as const },
  { id: "cam-2", source: "wyze://192.0.2.11?uid=FAKEUID0002&enr=s3cr3t-enr-two&mac=AABBCCDDEE02&model=WYZE_CAKP2JFUS", path: "tutk", quality: "sd" as const },
];

export type Seen = { argv: string[]; secretInEnv: boolean; hello: boolean; cameras: string[]; requests: { method: string; path: string; authorized: boolean }[]; settings: { camera: string; name: string; value: unknown }[] };

/** What the fake has seen: argv, stdin and every request. */
export async function seen(ep: Endpoint): Promise<Seen> {
  const res = await fetch(`http://127.0.0.1:${ep.port}/__fake/seen`, { headers: { Authorization: `Bearer ${ep.token}` } });
  return (await res.json()) as Seen;
}

/** Makes the fake exit 1. */
export async function crash(ep: Endpoint): Promise<void> {
  await fetch(`http://127.0.0.1:${ep.port}/__fake/crash`, { method: "POST", headers: { Authorization: `Bearer ${ep.token}` } });
}
