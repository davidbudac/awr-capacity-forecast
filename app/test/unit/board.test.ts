import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelInfo, JobInfo, JobRun, RepositoryStatus, ScheduleInfo, TaskInfo } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { collects, jobInk, nightSteps, runInk, settled, taskInk } from "../../web/board/ink.ts";
import { boardOf, COLLECT, NIGHTLY, shortAge, type BoardInput } from "../../web/board/model.ts";
import { inWindow, windowOf, windowState, type State } from "../../web/board/windows.ts";
import { along, flagLevels, type Flag } from "../../web/charts/lines.ts";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
/** The database's clock runs with this computer's in these tests. */
const db = (ms: number) => new Date(ms).toISOString().slice(0, 19);
const iso = (ms: number) => new Date(ms).toISOString();

const target = (name: string, over: Partial<Rows["targets"]> = {}) => ({ target_name: name, dbid: name.length, db_name: name, host_name: "h", enabled: "Y", newest_snap: db(NOW - 30 * MIN), is_stale: "N", last_ok_at: db(NOW - 25 * MIN), last_error: null, last_error_at: null, n_gaps: 0, collect_state: "OK", ...over }) as Rows["targets"];
const job = (jobName: string, over: Partial<JobInfo> = {}): JobInfo => ({ jobName, enabled: true, state: "SCHEDULED", repeatInterval: jobName === COLLECT ? "FREQ=HOURLY;BYMINUTE=5;BYSECOND=0" : "FREQ=DAILY;BYHOUR=1;BYMINUTE=0;BYSECOND=0", nextRunAt: db(NOW + (jobName === COLLECT ? 5 : 780) * MIN), lastStartAt: null, lastDurationSec: null, maxRunSec: null, runCount: 0, failureCount: 0, comments: null, running: null, ...over });
const task = (kind: string, over: Partial<TaskInfo> = {}): TaskInfo => ({ id: kind, connectionId: "c", kind, title: kind, params: {}, state: "running", trigger: "manual", scheduleId: null, actor: "a", createdAt: iso(NOW - 4 * MIN), startedAt: iso(NOW - 4 * MIN), endedAt: null, error: null, progress: null, expectedSec: 480, artifacts: [], ...over });
const run = (status: string, start: number, end: number | null) => ({ runId: "1", status, startedAt: db(start), endedAt: end === null ? null : db(end), asOfDay: "2026-03-09" }) as NonNullable<RepositoryStatus["lastRun"]>;
const refreshed = run("OK", NOW - 11 * HOUR, NOW - 10 * HOUR);
const board = (over: Partial<BoardInput> = {}, status: Partial<RepositoryStatus> = {}) => boardOf({
  now: NOW, at: (s) => Date.parse(`${s}Z`), status: { lastRun: refreshed, lastOkRun: refreshed, ...status } as RepositoryStatus,
  targets: [target("CRM"), target("DWH")], log: [], models: [], alerts: [], runs: [], jobs: [job(COLLECT), job(NIGHTLY)], tasks: [], lastReport: null, schedules: [], channels: [], rules: [], ...over,
});
const logged = (name: string, status: string, ago: number, sec = 10) => ({ log_id: ago, target_name: name, status, logged_at: db(NOW - ago), elapsed_s: sec, n_rows: 5 }) as Rows["collect_log"];

test("a quiet board says so, and what starts next", () => {
  const b = board();
  assert.equal(b.title, "All quiet");
  assert.equal(b.lead, "All 2 databases collect. Next is a collect, in 5 min.");
  assert.equal(b.live, false);
  assert.deepEqual(Object.values(b.stages).map((s) => s.flow), ["idle", "idle", "idle", "idle", "idle"]);
  assert.deepEqual([b.stages.collect.face, b.stages.refresh.face, b.stages.report.face], ["25 m", "10 h", "–"]);
  assert.deepEqual([b.collect?.title, b.collect?.note, b.nightly?.title], ["Hourly at :05", "In 5 min", "Nightly at 01:00"]);
});

test("a collect lights the databases it has not finished", () => {
  const b = board({ tasks: [task("op.collect")], log: [logged("CRM", "OK", 2 * MIN)] });
  assert.deepEqual(b.sources.map((s) => s.flow), ["idle", "live"]);
  assert.equal(b.stages.collect.flow, "live");
  assert.equal(b.stages.collect.note, "1 of 2 done");
  assert.equal(b.stages.collect.task?.kind, "op.collect");
  assert.equal(b.title, "Collecting");
  const one = board({ tasks: [task("op.collect", { params: { target: "DWH" } })] });
  assert.deepEqual([one.sources.map((s) => s.flow), one.stages.collect.note], [["idle", "live"], "Copying DWH"]);
});

test("collect and refresh is one task on two stages, one after the other", () => {
  const first = board({ tasks: [task("op.update")] });
  assert.deepEqual([first.stages.collect.flow, first.stages.refresh.flow], ["live", "idle"]);
  const then = board({ tasks: [task("op.update")], runs: [{ status: "OK", duration_sec: 600 } as Rows["runs"]] }, { lastRun: run("RUNNING", NOW - 3 * MIN, null) });
  assert.deepEqual([then.stages.collect.flow, then.stages.refresh.flow], ["idle", "live"]);
  assert.deepEqual([then.stages.refresh.face, then.stages.refresh.note], ["30%", "3 of about 10 min"]);
  assert.equal(then.stages.refresh.task?.kind, "op.update", "the stop button stops the task that runs it");
});

test("the nightly job trains first, then refreshes, and is what a stop would end", () => {
  const nightly = job(NIGHTLY, { running: { startedAt: db(NOW - 6 * MIN), elapsedSec: 360 } });
  const training = board({ jobs: [job(COLLECT), nightly] });
  assert.deepEqual([training.stages.train.flow, training.stages.train.job, training.stages.refresh.flow], ["live", NIGHTLY, "idle"]);
  const refreshing = board({ jobs: [job(COLLECT), nightly] }, { lastRun: run("RUNNING", NOW - 2 * MIN, null) });
  assert.deepEqual([refreshing.stages.train.flow, refreshing.stages.refresh.flow, refreshing.stages.refresh.job], ["idle", "live", NIGHTLY]);
});

test("trouble is named, and a paused database is not trouble", () => {
  const dead = target("HR", { newest_snap: db(NOW - 96 * HOUR), last_ok_at: db(NOW - 96 * HOUR), last_error: "ORA-12541", collect_state: "FAILING" });
  const b = board({ targets: [target("CRM"), dead] });
  assert.equal(b.title, "HR has sent nothing for 4 days");
  assert.deepEqual(b.sources.map((s) => [s.flow, s.error]), [["idle", null], ["fault", "ORA-12541"]]);
  const paused = board({ targets: [target("CRM"), { ...dead, enabled: "N", collect_state: "DISABLED" }] });
  assert.equal(paused.title, "All quiet");
  assert.deepEqual(paused.sources.map((s) => [s.flow, s.note]), [["idle", "Data from 30 min ago"], ["off", "Paused"]]);
  assert.equal(board({}, { lastRun: run("FAILED", NOW - HOUR, NOW - HOUR) }).title, "The last refresh failed");
  assert.equal(board({ jobs: [job(COLLECT, { enabled: false }), job(NIGHTLY, { enabled: false })] }).title, "Nothing runs by itself");
});

test("a channel shows shut, refusing, sending or at rest", () => {
  const c = (over: Partial<ChannelInfo>): ChannelInfo => ({ id: "1", name: "Mail", type: "email", enabled: true, config: {}, secretsSet: [], createdAt: "", lastOkAt: null, lastError: null, waiting: 0, ...over }) as ChannelInfo;
  const b = board({ channels: [c({ enabled: false }), c({ lastError: "550", waiting: 2 }), c({ waiting: 3 }), c({ lastOkAt: iso(NOW - 2 * HOUR) }), c({})] });
  assert.deepEqual(b.outlets.map((o) => [o.flow, o.note]), [["off", "Shut"], ["fault", "2 waiting, not accepted"], ["live", "Sending 3"], ["idle", "Last 2 h ago"], ["idle", "Nothing sends here"]]);
});

test("the next schedule is the one of the schedules that are on", () => {
  const s = (name: string, min: number, enabled = true) => ({ id: name, name, enabled, nextRunAt: iso(NOW + min * MIN), channelIds: [] }) as unknown as ScheduleInfo;
  const b = board({ schedules: [s("Late", 90), s("Off", 1, false), s("Soon", 3)] });
  assert.deepEqual([b.schedules.next?.name, b.schedules.note, b.schedules.on], ["Soon", "Next in 3 min", 2]);
  assert.match(b.lead, /Next is Soon, in 3 min\.$/);
});

test("a refresh ended from outside is neither running nor a failure", () => {
  const row = (run_id: string, status: string) => ({ run_id, status, started_at: db(NOW - HOUR), ended_at: null, n_fit: status === "OK" ? 36 : null }) as Rows["runs"];
  const runs = [row("3", "RUNNING"), row("2", "RUNNING"), row("1", "OK")];
  const last = { ...run("RUNNING", NOW - HOUR, null), runId: "3" };
  assert.deepEqual(settled(runs, last).map((r) => r.status), ["RUNNING", "STOPPED", "OK"]);
  const stopped = settled(runs, { ...last, status: "STOPPED" });
  assert.deepEqual(stopped.map((r) => r.status), ["STOPPED", "STOPPED", "OK"]);
  const b = board({ runs: stopped }, { lastRun: { ...last, status: "STOPPED" } });
  assert.deepEqual([b.stages.refresh.flow, b.stages.refresh.tone, b.stages.refresh.note, b.title], ["idle", "", "The last run was stopped", "All quiet"]);
  assert.deepEqual([runInk(runs[0]!, 0)!.end, runInk(stopped[0]!, 0)!.end], [null, NOW - HOUR]);
});

test("ages that fit in a circle", () => assert.deepEqual([null, 10_000, 12 * MIN, 47 * HOUR, 49 * HOUR].map(shortAge), ["–", "now", "12 m", "47 h", "2 d"]));

test("collect log rows become the collects they came from", () => {
  const marks = collects([logged("CRM", "OK", 60 * MIN), logged("HR", "ERROR", 59 * MIN, 55), logged("CRM", "NOTHING", 1 * MIN), logged("HR", "SKIPPED", 1 * MIN)], 0);
  assert.deepEqual(marks.map((m) => [m.tone, m.text]), [["part", "Copied CRM, no answer from HR"], ["", "Copied CRM"]]);
  assert.deepEqual([marks[0]!.start, marks[0]!.end], [NOW - 60 * MIN - 10_000, NOW - 59 * MIN]);
});

test("a nightly run's output gives its steps, one after the other", () => {
  const r: JobRun = { logId: 1, jobName: NIGHTLY, status: "FAILED", startedAt: db(NOW), endedAt: db(NOW + 100_000), durationSec: 100, error: null, output: "PURGE   OK in 0 s\nnoise\nRETRAIN FAILED after 40 s: ORA-1\nREFRESH OK in 60 s\n" };
  assert.deepEqual(nightSteps(r, 0), [
    { step: "PURGE", ok: true, start: NOW, end: NOW }, { step: "RETRAIN", ok: false, start: NOW, end: NOW + 40_000 }, { step: "REFRESH", ok: true, start: NOW + 40_000, end: NOW + 100_000 },
  ]);
  assert.deepEqual([jobInk(r, "Nightly run", 5000)?.start, jobInk(r, "Nightly run", 0)?.text], [NOW + 5000, "Nightly run, failed"]);
  assert.equal(taskInk(task("op.refresh")).end, null);
});

test("an alert window is lit by the worst open alert, outlined when all are acknowledged", () => {
  const a = (kind: string, cur_severity: string, acked = false, dbid = 1) => ({ kind, cur_severity, dbid, state: "OPEN", acked_at: acked ? "2026-03-01T00:00:00" : null }) as State;
  assert.deepEqual(windowState([]), { tone: "off", count: 0, acked: false });
  assert.deepEqual(windowState([a("CPU_SAT", "WARN"), a("CPU_HOT", "CRIT"), a("CPU_SAT", "CRIT", true)]), { tone: "crit", count: 2, acked: false });
  assert.deepEqual(windowState([a("CPU_SAT", "CRIT", true)]), { tone: "crit", count: 1, acked: true });
  assert.equal(windowOf("TBSPC_FULL"), "fills");
  assert.deepEqual([inWindow(a("CPU_SAT", "WARN"), { dbid: 1, window: "cpu" }), inWindow(a("CPU_SAT", "WARN"), { dbid: 2, window: null }), inWindow(a("CPU_SAT", "WARN"), null)], [true, false, true]);
});

test("no flag of a runway line covers another or a mast it does not stand on", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const flags: Flag[] = Array.from({ length: 1 + Math.floor(random() * 12) }, (_, i) => ({ key: String(i), x: Math.round(random() * 900), width: 80 + Math.round(random() * 120) }));
    const level = flagLevels(flags);
    for (const f of flags) for (const o of flags) {
      if (f === o || o.x > f.x || (o.x === f.x && o.key > f.key)) continue;
      if (o.x > f.x - f.width) assert.ok(level.get(f.key)! > level.get(o.key)!, `${JSON.stringify(f)} flies above the mast of ${JSON.stringify(o)}`);
    }
  }
  assert.deepEqual([along(0), along(365), along(9999), along(-3)], [0, 1, 1, 0]);
});
