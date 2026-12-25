import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { TaskInfo } from "../../shared/domain.ts";
import { isDone } from "../../shared/domain.ts";
import { EventBus } from "../../server/events.ts";
import { Dispatcher } from "../../server/notify/dispatcher.ts";
import type { OracleGateway, Session } from "../../server/oracle/gateway.ts";
import { Scheduler } from "../../server/scheduler.ts";
import { SecretBox } from "../../server/secrets.ts";
import type { RunScriptOptions, RunScriptResult } from "../../server/sqlplus/types.ts";
import { Database } from "../../server/store/db.ts";
import { Store } from "../../server/store/store.ts";
import { TaskRunner } from "../../server/tasks/runner.ts";
import { SUITE, tempDir } from "../support/server.ts";

/** A repository with one scheduler: a one-off job runs until the test ends it. */
class FakeScheduler {
  running = new Set<string>();
  ended = new Map<string, { status: string; error: string | null }>();
  stops = 0;
  /** What STOP_JOB answers: null stops the job. */
  stopError: string | null = null;
  end(status: string, error: string | null = null) {
    for (const job of this.running) this.ended.set(job, { status, error });
    this.running.clear();
  }
  readonly session = {
    raw: { execute: async () => ({ rows: [] }) },
    one: async (sql: string, binds: Record<string, string> = {}) => {
      if (/SYSDATE/.test(sql)) return { t: "2026-12-24T20:00:00" };
      if (/all_scheduler_jobs/.test(sql)) return this.running.has(binds.job!) ? { job_name: binds.job! } : null;
      const run = this.ended.get(binds.job!);
      return run ? { log_id: 1, job_name: binds.job!, status: run.status, additional_info: run.error, output: null, full_output: "" } : null;
    },
    query: async (sql: string, binds: Record<string, string> = {}) => [await this.session.one(sql, binds)].filter((r) => r !== null),
    exec: async (sql: string, binds: Record<string, string> = {}) => {
      if (/CREATE_JOB/.test(sql)) this.running.add(binds.name!);
      if (/STOP_JOB/.test(sql)) {
        this.stops++;
        if (this.stopError) throw new Error(this.stopError);
        this.end("STOPPED");
      }
      return { rowsAffected: 0, out: {} };
    },
  };
}

function setUp(t: TestContext, runScript: (o: RunScriptOptions) => Promise<RunScriptResult> = async () => ({ exitCode: 0, spooled: [], errors: [] }) as unknown as RunScriptResult) {
  const dataDir = tempDir(t);
  const store = new Store(new Database(dataDir), SecretBox.open(dataDir, null));
  t.after(() => store.db.close());
  const connectionId = store.saveConnection(null, { name: "Production", connectString: "db", username: "u", password: "p", schema: null, readOnly: false });
  const repository = new FakeScheduler();
  const session = { closed: 0, close: async () => { session.closed++; } };
  const db = {
    use: (_id: string, _action: string, fn: (s: Session) => Promise<unknown>) => fn(repository.session as unknown as Session),
    dedicated: async () => session, explain: (e: unknown) => e as Error,
  } as unknown as OracleGateway;
  /** The parts of one process. A second call is the same server after a restart. */
  const boot = () => {
    const bus = new EventBus();
    const runner = new TaskRunner({ store, db, bus, dataDir, suiteRoot: SUITE, runScript, pollMs: 2 });
    const dispatcher = new Dispatcher(store, null);
    const scheduler = new Scheduler(store, runner, dispatcher, bus);
    const ended = (id: string) => new Promise<TaskInfo>((resolve) => {
      const look = () => { const now = runner.info(id); if (isDone(now.state)) resolve(now); else setTimeout(look, 2); };
      look();
    });
    return { runner, dispatcher, scheduler, ended };
  };
  return { store, connectionId, repository, session, boot };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 2));
  assert.ok(ok());
};

test("a database job is cancelled only when the repository says it stopped", async (t) => {
  const { connectionId, repository, boot, store } = setUp(t);
  const { runner, ended } = boot();
  t.after(() => runner.close());
  const task = runner.submit({ connectionId, kind: "op.refresh", params: {}, trigger: "manual", actor: "admin" });
  await until(() => repository.running.size === 1);
  repository.stopError = "ORA-27365: job has been notified to stop, but failed to do so immediately";
  void runner.cancel(task.id);
  await until(() => repository.stops >= 2);
  assert.equal(runner.info(task.id).state, "running");
  repository.stopError = null;
  assert.equal((await ended(task.id)).state, "cancelled");
  assert.match(store.taskLog(task.id).map((l) => l.text).join("\n"), /Stopping the job\nIt did not stop: ORA-27365/);
});
test("a job that ends well while it is asked to stop has ended well", async (t) => {
  const { connectionId, repository, boot } = setUp(t);
  const { runner, ended } = boot();
  t.after(() => runner.close());
  const task = runner.submit({ connectionId, kind: "op.refresh", params: {}, trigger: "manual", actor: "admin" });
  await until(() => repository.running.size === 1);
  repository.stopError = "ORA-27366: job is not running";
  void runner.cancel(task.id);
  await until(() => repository.stops === 1);
  repository.end("SUCCEEDED");
  assert.equal((await ended(task.id)).state, "ok");
});
test("a scheduled job that outlives a restart is still delivered, and its history still trimmed", async (t) => {
  const { store, connectionId, repository, boot } = setUp(t);
  const channel = store.saveChannel(null, { name: "Ops", type: "slack", enabled: true, config: { url: "http://127.0.0.1:1/" } });
  const schedule = store.saveSchedule(null, { name: "Nightly refresh", enabled: true, cron: "0 1 * * *", timezone: "UTC", connectionId, kind: "op.refresh", params: {}, channelIds: [channel], keep: 1, createdBy: "admin" });
  const old = store.createTask({ connectionId, kind: "op.refresh", title: "Refresh", params: {}, trigger: "schedule", scheduleId: schedule, actor: "s" });
  store.endTask(old.id, "ok", null);
  const before = boot();
  const task = before.scheduler.fire(schedule)!;
  await until(() => repository.running.size === 1);
  await before.runner.close();
  assert.equal(store.task(task.id)!.state, "running");

  const after = boot();
  t.after(() => after.runner.close());
  after.runner.resume();
  repository.end("SUCCEEDED");
  assert.equal((await after.ended(task.id)).state, "ok");
  await until(() => store.task(old.id) === null);
  assert.equal(store.waiting(channel), 1);
  assert.equal(store.heads()[0]!.message.title, "Nightly refresh");
});

test("tasks created in the same millisecond are listed newest first", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 25) });
  const { store, connectionId } = setUp(t);
  const ids = [1, 2, 3].map(() => store.createTask({ connectionId, kind: "op.refresh", title: "Refresh", params: {}, trigger: "schedule", scheduleId: "s", actor: "s" }).id);
  assert.deepEqual(store.tasks({ scheduleId: "s", limit: 10 }).map((x) => x.id), ids.toReversed());
  assert.deepEqual(store.tasks({ limit: 2 }).map((x) => x.id), ids.toReversed().slice(0, 2));
});

test("a script whose output cannot be written fails its task and gives its session back", async (t) => {
  const { connectionId, session, boot, store } = setUp(t, async (o) => {
    o.onOutput!("first line\n");
    throw new Error("ENOSPC: no space left on device, write");
  });
  const { runner, ended } = boot();
  t.after(() => runner.close());
  const task = await ended(runner.submit({ connectionId, kind: "report.text", params: {}, trigger: "manual", actor: "admin" }).id);
  assert.deepEqual([task.state, session.closed], ["failed", 1]);
  assert.match(store.task(task.id)!.error!, /no space left/);
});
test("what a script prints is kept whole", async (t) => {
  const text = "x".repeat(200_000) + "\n";
  const { connectionId, boot, store } = setUp(t, async (o) => {
    for (let i = 0; i < 5; i++) o.onOutput!(text);
    return { exitCode: 0, spooled: [], errors: [] } as unknown as RunScriptResult;
  });
  const { runner, ended } = boot();
  t.after(() => runner.close());
  const task = await ended(runner.submit({ connectionId, kind: "health.doctor", params: {}, trigger: "manual", actor: "admin" }).id);
  assert.equal(task.state, "ok", task.error ?? "");
  const file = store.artifacts(task.id)[0]!;
  assert.ok(existsSync(file.path));
  assert.equal(readFileSync(file.path, "utf8").length, 5 * text.length);
});
