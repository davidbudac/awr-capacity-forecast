import type { ConnectionInfo, ServerEvent, TaskInfo } from "../shared/domain.ts";
import { isDone } from "../shared/domain.ts";

export interface FleetLine {
  connection: ConnectionInfo;
  crit: number;
  warn: number;
}
type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

/** Splits a server-sent event stream into its messages. */
export async function* serverEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerEvent> {
  const text = new TextDecoder();
  let rest = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    const blocks = (rest + text.decode(chunk, { stream: true })).split("\n\n");
    rest = blocks.pop() ?? "";
    for (const b of blocks) {
      const data = b.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) yield JSON.parse(data) as ServerEvent;
    }
  }
}

/**
 * What the tray and the notifications know. The page follows events only while it is visible,
 * so the shell keeps a stream of its own for as long as the app runs.
 */
export class Watch {
  readonly running = new Map<string, TaskInfo>();
  fleet: FleetLine[] = [];
  readonly #fetch: Fetch;
  readonly #signIn: () => Promise<void>;
  readonly #changed: () => void;
  readonly #event: (e: ServerEvent) => void;
  readonly #stop = new AbortController();
  #counting: NodeJS.Timeout | null = null;

  constructor(d: { fetch: Fetch; signIn: () => Promise<void>; changed: () => void; event: (e: ServerEvent) => void }) {
    this.#fetch = d.fetch;
    this.#signIn = d.signIn;
    this.#changed = d.changed;
    this.#event = d.event;
  }

  async run(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      try {
        const r = await this.#fetch("/api/v1/events", { signal: this.#stop.signal });
        if (r.status === 401) await this.#signIn();
        else if (r.body) for await (const e of serverEvents(r.body)) await this.#take(e);
      } catch {
        // The server went away or the computer slept: try again below.
      }
      await new Promise((go) => setTimeout(go, 2000));
    }
  }
  stop() {
    this.#stop.abort();
    if (this.#counting) clearTimeout(this.#counting);
  }

  async #take(e: ServerEvent) {
    if (e.type === "hello") {
      this.running.clear();
      const tasks = await this.#json<TaskInfo[]>("/api/v1/tasks?state=queued,running&limit=50");
      for (const t of tasks ?? []) this.running.set(t.id, t);
      this.#count();
      return this.#changed();
    }
    if (e.type === "task") {
      if (isDone(e.task.state)) this.running.delete(e.task.id);
      else this.running.set(e.task.id, e.task);
      this.#changed();
    }
    if (e.type === "changed" && e.topics.some((t) => t === "alerts" || t === "run")) this.#count();
    this.#event(e);
  }

  /** Counts open alerts per repository, once for a burst of changes. */
  #count() {
    if (this.#counting) clearTimeout(this.#counting);
    this.#counting = setTimeout(async () => {
      const connections = (await this.#json<ConnectionInfo[]>("/api/v1/connections")) ?? [];
      const lines = await Promise.all(connections.map(async (connection) => {
        const rows = await this.#json<{ severity: string }[]>(`/api/v1/connections/${connection.id}/data/alerts?columns=severity`);
        return rows && { connection, crit: rows.filter((r) => r.severity === "CRIT").length, warn: rows.filter((r) => r.severity === "WARN").length };
      }));
      this.fleet = lines.filter((l) => l !== null);
      this.#changed();
    }, 800);
  }
  async #json<T>(path: string): Promise<T | null> {
    const r = await this.#fetch(path).catch(() => null);
    return r?.ok ? ((await r.json()) as T) : null;
  }
}
