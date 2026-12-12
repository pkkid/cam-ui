import type { ChildProcess } from "node:child_process";

/** One private channel per child. A replacement starts with no pending calls. */
export type WorkerCall = { method: "GET" | "POST"; path: string; body?: string; contentType?: string };
export type Endpoint = { token: string; request: (call: WorkerCall, timeoutMs?: number) => Promise<Response> };

type Pending = { finish: (res?: Response) => void };
const unavailable = () => new Error("The stream worker did not answer.");

export class ControlPipe implements Endpoint {
  private readonly child: ChildProcess;
  readonly token: string;
  private seq = 0;
  private closed = false;
  private readonly pending = new Map<number, Pending>();

  constructor(child: ChildProcess, token: string) {
    this.child = child;
    this.token = token;
    child.once("exit", () => this.close());
    child.stdin?.once("error", () => this.close());
    child.stdout?.once("end", () => this.close());
  }

  request(call: WorkerCall, timeoutMs = 15_000): Promise<Response> {
    const input = this.child.stdin;
    if (this.closed || !input?.writable || this.pending.size >= 64) return Promise.reject(unavailable());
    const id = ++this.seq;
    const line = JSON.stringify({ ...call, type: "request", id, token: this.token }) + "\n";
    if (Buffer.byteLength(line) >= 4 * 1024 * 1024) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const finish = (res?: Response) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        if (res) resolve(res);
        else reject(unavailable());
      };
      const timer = setTimeout(() => {
        finish();
        if (input.writable) input.write(JSON.stringify({ type: "cancel", id }) + "\n");
      }, timeoutMs);
      this.pending.set(id, { finish });
      input.write(line, err => { if (err) finish(); });
    });
  }

  receive(line: string): void {
    let reply: { id?: unknown; status?: unknown; body?: unknown };
    try {
      reply = JSON.parse(line);
    } catch {
      return; // An invalid reply must never become a diagnostic containing camera data.
    }
    if (!reply || typeof reply.id !== "number") return;
    const pending = this.pending.get(reply.id);
    if (!pending) return; // late reply to an expired call
    const { status, body } = reply;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599 ||
        (body !== undefined && typeof body !== "string")) return pending.finish();
    pending.finish(new Response(body && status !== 204 && status !== 205 && status !== 304 ? body : null, { status }));
  }

  close(): void {
    this.closed = true;
    for (const pending of this.pending.values()) pending.finish();
  }
}
