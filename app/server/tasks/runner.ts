import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { isDone, type ChangeTopic, type TaskInfo } from "../../shared/domain.ts";
import { AppError, notFound, oracleMessage } from "../errors.ts";
import type { EventBus } from "../events.ts";
import type { OracleGateway } from "../oracle/gateway.ts";
import { oneOffRun, oneOffRunning, stopJob, submitOneOff } from "../oracle/repository.ts";
import type { RunScriptOptions, RunScriptResult } from "../sqlplus/types.ts";
import type { Store, StoredTask } from "../store/store.ts";
import { findKind, parseParams, taskTitle, type ScriptPlan, type TaskKind } from "./kinds.ts";
import { zip } from "./zip.ts";

export interface SubmitTask {
  connectionId: string;
  kind: string;
  params: unknown;
  trigger: TaskInfo["trigger"];
  scheduleId?: string | null;
  actor: string;
}

const MIME: Record<string, string> = { ".html": "text/html", ".txt": "text/plain", ".csv": "text/csv", ".sql": "text/plain", ".log": "text/plain", ".zip": "application/zip" };
const TOPICS: Partial<Record<TaskKind["group"], ChangeTopic[]>> = {
  operation: ["run", "alerts", "targets"], model: ["models"], setup: ["run", "jobs", "targets", "models", "config", "alerts"],
};
const PARALLEL_SCRIPTS = 2;
const MAX_LOG_LINES = 5000;
const LOST_CONTACT_MS = 15 * 60_000;

interface Live {
  abort: AbortController;
  progress: TaskInfo["progress"];
  done: Promise<void>;
}

/** Waits, or returns early once one of the signals fires. */
function pause(ms: number, ...signals: AbortSignal[]): Promise<void> {
  const open = signals.filter((s) => !s.aborted);
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      for (const s of open) s.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    for (const s of open) s.addEventListener("abort", end);
  });
}

/** Buffers what a script prints into whole lines, and stores and pushes them a few times a second. */
class TaskLog {
  #tail = "";
  #lines: string[] = [];
  #seq = 0;
  #timer: NodeJS.Timeout | null = null;
  readonly #sink: (first: number, lines: string[]) => void;
  constructor(sink: (first: number, lines: string[]) => void) {
    this.#sink = sink;
  }
  write(chunk: string) {
    const parts = (this.#tail + chunk).split("\n");
    this.#tail = parts.pop()!;
    this.#lines.push(...parts);
    this.#timer ??= setTimeout(() => this.#flush(), 250);
  }
  line(text: string) {
    this.write(`${text}\n`);
  }
  end() {
    if (this.#tail) this.#lines.push(this.#tail);
    this.#tail = "";
    this.#flush();
  }
  #flush() {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const room = MAX_LOG_LINES - this.#seq;
    const batch = this.#lines.splice(0).slice(0, room);
    if (batch.length === 0) return;
    if (batch.length === room) batch[room - 1] = "(the rest of the output is in the file)";
    this.#sink(this.#seq, batch);
    this.#seq += batch.length;
  }
}

/**
 * Runs everything the app starts, one history for all of it. Scripts run here on a session of their own; database work
 * runs as a one-off scheduler job in the repository, so it outlives this process and is picked up again after a restart.
 */
export class TaskRunner {
  readonly #store: Store;
  readonly #db: OracleGateway;
  readonly #bus: EventBus;
  readonly #dir: string;
  readonly #suiteRoot: string;
  readonly #runScript: (o: RunScriptOptions) => Promise<RunScriptResult>;
  readonly #pollMs: number;
  readonly #live = new Map<string, Live>();
  readonly #queue: string[] = [];
  /** Fires when the process stops: scripts end with it, database jobs are left to run. */
  readonly #shutdown = new AbortController();

  constructor(d: { store: Store; db: OracleGateway; bus: EventBus; dataDir: string; suiteRoot: string; runScript: (o: RunScriptOptions) => Promise<RunScriptResult>; pollMs?: number }) {
    this.#store = d.store;
    this.#db = d.db;
    this.#bus = d.bus;
    this.#dir = join(d.dataDir, "tasks");
    this.#suiteRoot = d.suiteRoot;
    this.#runScript = d.runScript;
    this.#pollMs = d.pollMs ?? 2000;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  submit(t: SubmitTask): TaskInfo {
    const kind = findKind(t.kind);
    const params = parseParams(kind, t.params);
    const connection = this.#store.connection(t.connectionId);
    if (!connection) throw notFound("this connection");
    if (connection.readOnly && (kind.runs === "database-job" || kind.group === "setup")) throw new AppError(403, "read_only", `connection ${connection.name} is read-only`);
    if (kind.runs === "database-job") {
      const same = this.#store.tasks({ connectionId: t.connectionId, kind: t.kind, states: ["queued", "running"], limit: 1 })[0];
      if (same) throw new AppError(409, "already_running", `${kind.title} is already ${same.state} (started by ${same.actor})`);
    }
    const task = this.#store.createTask({
      connectionId: t.connectionId, kind: t.kind, title: taskTitle(kind, params), params, trigger: t.trigger, scheduleId: t.scheduleId ?? null, actor: t.actor,
    });
    this.#queue.push(task.id);
    this.#announce(task.id);
    this.#pump();
    return this.info(task.id);
  }

  info(id: string): TaskInfo {
    const t = this.#store.task(id);
    if (!t) throw notFound("this task");
    return this.toInfo(t);
  }

  toInfo(t: StoredTask): TaskInfo {
    const { dbJob: _, ...rest } = t;
    return {
      ...rest,
      progress: this.#live.get(t.id)?.progress ?? null,
      expectedSec: isDone(t.state) ? null : this.#store.usualSeconds(t.connectionId, t.kind),
      artifacts: this.#store.artifacts(t.id).map(({ path: _p, ...a }) => a),
    };
  }

  async cancel(id: string): Promise<TaskInfo> {
    const t = this.#store.task(id);
    if (!t) throw notFound("this task");
    if (isDone(t.state)) throw new AppError(409, "finished", `${t.title} has already finished`);
    const waiting = this.#queue.indexOf(id);
    if (waiting >= 0) {
      this.#queue.splice(waiting, 1);
      this.#finish(id, "cancelled", null);
      return this.info(id);
    }
    const live = this.#live.get(id);
    live?.abort.abort();
    await Promise.race([live?.done, pause(10_000)]);
    return this.info(id);
  }

  /** Tasks that would notice a change of the connection under them. */
  active(connectionId: string): boolean {
    return this.#store.tasks({ connectionId, states: ["queued", "running"], limit: 1 }).length > 0;
  }

  /** After a start: scripts died with the last process, database jobs went on without it. */
  resume() {
    for (const t of this.#store.tasks({ states: ["queued", "running"], limit: 1000 })) {
      if (t.dbJob && t.connectionId) this.#start(t.id);
      else this.#finish(t.id, "failed", "The app stopped before this finished. Run it again.");
    }
  }

  async remove(id: string): Promise<void> {
    const t = this.#store.task(id);
    if (!t) throw notFound("this task");
    if (!isDone(t.state)) throw new AppError(409, "running", `${t.title} is still ${t.state}: cancel it first`);
    this.#store.deleteTask(id);
    await rm(join(this.#dir, id), { recursive: true, force: true });
  }

  async prune(retentionDays: number): Promise<number> {
    const before = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    const old = this.#store.tasks({ states: ["ok", "failed", "cancelled"], before, limit: 500 });
    for (const t of old) await this.remove(t.id);
    return old.length;
  }

  async close(): Promise<void> {
    this.#shutdown.abort();
    const live = [...this.#live.values()];
    await Promise.race([Promise.all(live.map((l) => l.done)), pause(5000)]);
  }

  // ---- lifecycle ----------------------------------------------------------

  #announce(id: string) {
    this.#bus.emit({ type: "task", task: this.info(id) });
  }

  #finish(id: string, state: "ok" | "failed" | "cancelled", error: string | null) {
    this.#store.endTask(id, state, error);
    this.#live.delete(id);
    const t = this.#store.task(id)!;
    this.#announce(id);
    const topics = TOPICS[findKind(t.kind).group];
    if (topics && t.connectionId) this.#bus.emit({ type: "changed", connectionId: t.connectionId, topics });
  }

  /** Setup runs alone on its connection; database jobs one at a time, scripts two at a time. */
  #mayStart(t: StoredTask): boolean {
    const kind = findKind(t.kind);
    const running = [...this.#live.keys()].map((id) => this.#store.task(id)!).filter((r) => r.connectionId === t.connectionId).map((r) => findKind(r.kind));
    if (running.some((r) => r.group === "setup")) return false;
    if (kind.group === "setup") return running.length === 0;
    return running.filter((r) => r.runs === kind.runs).length < (kind.runs === "script" ? PARALLEL_SCRIPTS : 1);
  }

  #pump() {
    if (this.#shutdown.signal.aborted) return;
    const blocked = new Set<string | null>();
    for (const id of [...this.#queue]) {
      const t = this.#store.task(id);
      if (!t) this.#queue.splice(this.#queue.indexOf(id), 1);
      else if (!blocked.has(t.connectionId) && this.#mayStart(t)) {
        this.#queue.splice(this.#queue.indexOf(id), 1);
        this.#start(id);
      } else if (findKind(t.kind).group === "setup") blocked.add(t.connectionId);
    }
  }

  #start(id: string) {
    const abort = new AbortController();
    const live: Live = { abort, progress: null, done: Promise.resolve() };
    this.#live.set(id, live);
    live.done = this.#run(id, live).finally(() => this.#pump());
  }

  async #run(id: string, live: Live): Promise<void> {
    const task = this.#store.task(id)!;
    const kind = findKind(task.kind);
    if (task.state === "queued") {
      this.#store.startTask(id);
      this.#announce(id);
    }
    const log = new TaskLog((first, lines) => {
      const stored = this.#store.appendLog(id, first + this.#logBase(id, first), lines);
      this.#bus.emit({ type: "task-log", taskId: id, lines: stored });
    });
    let outcome: ["ok" | "failed" | "cancelled", string | null];
    try {
      if (kind.runs === "script") await this.#script(task, kind.plan(task.params), live, log);
      else await this.#job(task, kind, live, log);
      outcome = ["ok", null];
    } catch (e) {
      if (this.#shutdown.signal.aborted) outcome = ["cancelled", "The app was stopped"];
      // Asking a database job to stop does not end it: only its own run record says that it was stopped.
      else if (e instanceof JobStopped || (kind.runs === "script" && live.abort.signal.aborted)) outcome = ["cancelled", null];
      else outcome = ["failed", oracleMessage(this.#db.explain(e))];
    }
    log.end();
    if (kind.runs === "database-job" && this.#shutdown.signal.aborted) return;
    this.#finish(id, ...outcome);
  }

  /** A re-attached job continues the log an earlier process wrote. */
  readonly #bases = new Map<string, number>();
  #logBase(id: string, first: number): number {
    if (first === 0) this.#bases.set(id, this.#store.taskLog(id).length);
    return this.#bases.get(id) ?? 0;
  }

  async #script(task: StoredTask, plan: ScriptPlan, live: Live, log: TaskLog): Promise<void> {
    const signal = AbortSignal.any([live.abort.signal, this.#shutdown.signal]);
    const outDir = join(this.#dir, task.id);
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const connection = await this.#db.dedicated(task.connectionId!, task.kind);
    let result: RunScriptResult;
    let captured: number | null = null;
    try {
      if (plan.capture) captured = openSync(join(outDir, plan.capture.name), "w", 0o600);
      result = await this.#runScript({
        connection, root: this.#suiteRoot, script: plan.script, args: plan.args ?? [], defines: plan.defines ?? {}, outDir, signal,
        onOutput: (chunk) => {
          if (captured !== null) writeFileSync(captured, chunk);
          if (!plan.capture?.quiet) log.write(chunk);
        },
      });
    } finally {
      if (captured !== null) closeSync(captured);
      await connection.close().catch(() => {});
    }
    signal.throwIfAborted();
    const files = [...new Set(result.spooled), ...(plan.capture ? [plan.capture.name] : [])];
    if (plan.zip && files.length) {
      const name = `${basename(dirname(files[0]!))}.zip`;
      const data = zip(await Promise.all(files.map(async (f) => ({ name: basename(f), data: await readFile(join(outDir, f)) }))));
      await writeFile(join(outDir, name), data, { mode: 0o600 });
      await this.#addFile(task.id, outDir, name);
    } else for (const f of files) await this.#addFile(task.id, outDir, f, plan.capture?.name === f ? plan.capture.mime : undefined);
    if (result.errors.length) throw new Error(result.errors.slice(0, 5).join("\n"));
    if (result.exitCode !== 0) throw new Error(`${plan.script} ended with exit code ${result.exitCode}`);
  }

  async #addFile(taskId: string, outDir: string, file: string, mime?: string) {
    const path = join(outDir, file);
    const { size } = await stat(path);
    this.#store.addArtifact({ taskId, name: basename(file), mime: mime ?? MIME[extname(file)] ?? "application/octet-stream", path, bytes: size });
  }

  async #job(task: StoredTask, kind: TaskKind & { runs: "database-job" }, live: Live, log: TaskLog): Promise<void> {
    const conn = task.connectionId!;
    const attached = task.dbJob !== null;
    const job = task.dbJob ?? `CAP_CC_${randomBytes(6).toString("hex").toUpperCase()}`;
    if (!attached) {
      // Recorded before it is created: a crash in between leaves a name that a restart finds neither running nor logged.
      this.#store.setTaskJob(task.id, job);
      await this.#db.use(conn, task.kind, (s) => submitOneOff(s, job, kind.action(task.params), `${task.title}, started by ${task.actor}`));
    }
    log.line(attached ? `Following scheduler job ${job} again` : `Started scheduler job ${job}`);

    let since: Date | null = null;
    let lostAt: number | null = null;
    let goneAt: number | null = null;
    let stopped = false;
    let askedAt = 0;
    for (;;) {
      await pause(this.#pollMs, live.abort.signal, this.#shutdown.signal);
      if (this.#shutdown.signal.aborted) return;
      try {
        const run = await this.#db.use(conn, "follow job", async (s) => {
          since ??= new Date(`${(await s.one("SELECT SYSDATE - 1/1440 AS t FROM dual"))!.t}Z`);
          if (!(await oneOffRunning(s, job))) return oneOffRun(s, job);
          if (live.abort.signal.aborted && !stopped && Date.now() - askedAt > this.#pollMs * 10) {
            if (askedAt === 0) log.line("Stopping the job");
            askedAt = Date.now();
            // ORA-27366 and ORA-27475: it ended while we asked. Anything else: it still runs, so it is followed on and asked again.
            stopped = await stopJob(s, job).then(() => true, (e: unknown) => {
              if (/ORA-27366|ORA-27475/.test(String(e))) return true;
              log.line(`It did not stop: ${oracleMessage(e)}`);
              return false;
            });
          }
          if (kind.progress) {
            const done = Number((await s.one(kind.progress.sql, { since }))?.n ?? 0);
            if (live.progress?.done !== done) {
              live.progress = { done, total: null, label: kind.progress.label };
              this.#announce(task.id);
            }
          }
          return "running" as const;
        });
        if (lostAt !== null) log.line("The repository answers again");
        lostAt = null;
        if (run === "running") goneAt = null;
        else if (run === null) {
          // Dropped, and its row in the run log follows within seconds.
          goneAt ??= Date.now();
          if (Date.now() - goneAt > 60_000) throw new JobFailed(`scheduler job ${job} is gone and left no run record`);
        } else {
          for (const l of run.fullOutput.split("\n")) if (l.trim()) log.line(l.trimEnd());
          if (run.status === "SUCCEEDED") return;
          if (run.status === "STOPPED") throw new JobStopped();
          throw new JobFailed(oracleMessage(run.error ?? `the job ended ${run.status}`));
        }
      } catch (e) {
        if (e instanceof JobFailed || e instanceof JobStopped || !(e instanceof AppError && e.status === 503)) throw e;
        if (lostAt === null) log.line("No answer from the repository, trying again");
        lostAt ??= Date.now();
        if (Date.now() - lostAt > LOST_CONTACT_MS) throw new JobFailed(`lost contact with the repository; scheduler job ${job} may still run: ${e.message}`);
        await pause(5000, this.#shutdown.signal);
      }
    }
  }
}

class JobFailed extends Error {}
class JobStopped extends Error {}
