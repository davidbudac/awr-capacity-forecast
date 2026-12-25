import oracledb, { type BindParameters } from "oracledb";
import type { JobInfo, JobRun, RepositoryStatus } from "../../shared/domain.ts";
import { AppError } from "../errors.ts";
import type { Row, Session } from "./gateway.ts";

const OWNER = "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')";
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * A refresh holds CAP_FIT_HIST exclusively from before its RUNNING row to its last commit, so a free table means
 * its session is gone: a stopped job, a killed session, a restart. Whoever may not lock the table hears "alive".
 */
async function refreshIsDead(s: Session, runId: unknown): Promise<boolean> {
  try {
    await s.exec("LOCK TABLE cap_fit_hist IN ROW SHARE MODE NOWAIT");
    await s.rollback();
  } catch { return false; }
  return (await s.one("SELECT status FROM capr_runs WHERE run_id = :id", { id: String(runId) }))?.status === "RUNNING";
}

export async function probeStatus(s: Session): Promise<RepositoryStatus> {
  const t0 = performance.now();
  const id = (await s.one(`
    SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS schema_name,
           NVL(SYS_CONTEXT('USERENV', 'CDB_NAME'), SYS_CONTEXT('USERENV', 'DB_NAME')) AS db_name,
           SYS_CONTEXT('USERENV', 'CON_NAME') AS con_name, SYSDATE AS db_now FROM dual`))!;
  const latencyMs = Math.round(performance.now() - t0);
  const objects = await s.query(`
    SELECT object_name, object_type, status FROM all_objects
    WHERE  owner = ${OWNER}
      AND  ((object_name IN ('CAP_CONFIG', 'CAP_CFG', 'CAP_RESULTS', 'CAP_REPO', 'CAP_NIGHTLY', 'CAPR_RUNS', 'CAPR_FIT_S')
             AND object_type IN ('TABLE', 'VIEW', 'PACKAGE', 'PROCEDURE'))
             OR (object_name LIKE 'CAP%' AND status = 'INVALID'))`);
  const has = (name: string) => objects.some((o) => o.object_name === name);
  const installed = has("CAP_CONFIG") && has("CAPR_RUNS") && has("CAP_RESULTS");
  const status: RepositoryStatus = {
    reachable: true, error: null, schema: str(id.schema_name), dbName: str(id.db_name), containerName: str(id.con_name),
    dbVersion: s.raw.oracleServerVersionString, dbNow: str(id.db_now), installed, suiteVersion: null, deployMode: null,
    hasRepo: has("CAP_REPO"), hasJobs: has("CAP_NIGHTLY"), invalidObjects: objects.filter((o) => o.status === "INVALID").length,
    lastRun: null, lastOkRun: null, snapshotRunId: null, latencyMs, watchError: null,
  };
  if (!installed) return status;
  const cfg = await s.one("SELECT cfg_value AS v, cap_results.deploy_mode AS m FROM cap_config WHERE cfg_name = 'suite_version'");
  status.suiteVersion = cfg ? String(cfg.v) : null;
  status.deployMode = (cfg?.m as RepositoryStatus["deployMode"]) ?? "unknown";
  const runs = await s.query("SELECT * FROM (SELECT run_id, status, started_at, ended_at, as_of_day FROM capr_runs ORDER BY run_id DESC) WHERE ROWNUM <= 20");
  const run = (r: Row) => ({ runId: String(r.run_id), status: String(r.status), startedAt: String(r.started_at), endedAt: str(r.ended_at), asOfDay: String(r.as_of_day) });
  if (runs[0]) status.lastRun = run(runs[0].status === "RUNNING" && (await refreshIsDead(s, runs[0].run_id)) ? { ...runs[0], status: "STOPPED" } : runs[0]);
  const ok = runs.find((r) => r.status === "OK");
  if (ok) status.lastOkRun = run(ok);
  if (has("CAPR_FIT_S")) status.snapshotRunId = str((await s.one("SELECT MAX(snap_run_id) AS run_id FROM capr_container_s"))?.run_id);
  return status;
}

export const unreachable = (error: string): RepositoryStatus => ({
  reachable: false, error, schema: null, dbName: null, containerName: null, dbVersion: null, dbNow: null, installed: false, suiteVersion: null,
  deployMode: null, hasRepo: false, hasJobs: false, invalidObjects: 0, lastRun: null, lastOkRun: null, snapshotRunId: null, latencyMs: null, watchError: null,
});

// ---- scheduler ------------------------------------------------------------

const SECONDS = (col: string) => `EXTRACT(DAY FROM ${col}) * 86400 + EXTRACT(HOUR FROM ${col}) * 3600 + EXTRACT(MINUTE FROM ${col}) * 60 + ROUND(EXTRACT(SECOND FROM ${col}))`;

/** The jobs install_jobs.sql creates: the only ones the app shows and changes. Its own one-off jobs (CAP_CC_*) show up as tasks. */
export const SUITE_JOBS = ["CAP_NIGHTLY_JOB", "CAP_COLLECT_JOB"] as const;
export const IN_SUITE_JOBS = `IN (${SUITE_JOBS.map((j) => `'${j}'`).join(", ")})`;

export async function listJobs(s: Session): Promise<JobInfo[]> {
  const rows = await s.query(`
    SELECT j.job_name, j.enabled, j.state, j.repeat_interval, j.run_count, j.failure_count, j.comments,
           CAST(j.next_run_date AS DATE) AS next_run, CAST(j.last_start_date AS DATE) AS last_start,
           ${SECONDS("j.last_run_duration")} AS last_sec, ${SECONDS("j.max_run_duration")} AS max_sec,
           r.session_id, ${SECONDS("r.elapsed_time")} AS run_sec
    FROM   all_scheduler_jobs j
    LEFT   JOIN all_scheduler_running_jobs r ON r.owner = j.owner AND r.job_name = j.job_name
    WHERE  j.owner = ${OWNER} AND j.job_name ${IN_SUITE_JOBS}
    ORDER  BY j.job_name`);
  return rows.map((r) => ({
    jobName: String(r.job_name), enabled: r.enabled === "TRUE", state: String(r.state), repeatInterval: str(r.repeat_interval),
    nextRunAt: r.enabled === "TRUE" ? str(r.next_run) : null, lastStartAt: str(r.last_start), lastDurationSec: num(r.last_sec), maxRunSec: num(r.max_sec),
    runCount: Number(r.run_count ?? 0), failureCount: Number(r.failure_count ?? 0), comments: str(r.comments),
    running: r.session_id === null ? null : { startedAt: str(r.last_start), elapsedSec: Number(r.run_sec ?? 0) },
  }));
}

const RUN_COLUMNS = `log_id, job_name, status, CAST(actual_start_date AS DATE) AS started,
           CAST(actual_start_date + run_duration AS DATE) AS ended, ${SECONDS("run_duration")} AS sec, additional_info, output`;

const toJobRun = (r: Row): JobRun => ({
  logId: Number(r.log_id), jobName: String(r.job_name), status: String(r.status), startedAt: str(r.started), endedAt: str(r.ended),
  durationSec: num(r.sec), error: str(r.additional_info), output: str(r.output),
});

export async function jobRuns(s: Session, jobName: string | null, limit: number): Promise<JobRun[]> {
  const rows = await s.query(`
    SELECT * FROM (SELECT ${RUN_COLUMNS} FROM all_scheduler_job_run_details
                   WHERE owner = ${OWNER} AND job_name ${IN_SUITE_JOBS}
                     AND (:job IS NULL OR job_name = :job)
                   ORDER BY log_id DESC) WHERE ROWNUM <= :lim`, { job: jobName, lim: limit });
  return rows.map(toJobRun);
}

/** The run log entry of a one-off job, with its whole DBMS_OUTPUT (OUTPUT keeps the first 2000 characters only). */
export async function oneOffRun(s: Session, jobName: string): Promise<(JobRun & { fullOutput: string }) | null> {
  const r = await s.one(`SELECT * FROM (SELECT ${RUN_COLUMNS} FROM all_scheduler_job_run_details
                         WHERE owner = ${OWNER} AND job_name = :job ORDER BY log_id DESC) WHERE ROWNUM = 1`, { job: jobName });
  if (!r) return null;
  const run = toJobRun(r);
  const raw = await s.raw.execute<[Buffer | null]>("SELECT binary_output FROM all_scheduler_job_run_details WHERE log_id = :id", { id: run.logId },
    { fetchInfo: { BINARY_OUTPUT: { type: oracledb.BUFFER } } });
  return { ...run, fullOutput: raw.rows?.[0]?.[0]?.toString("utf8") ?? run.output ?? "" };
}

export async function oneOffRunning(s: Session, jobName: string): Promise<boolean> {
  return (await s.one(`SELECT job_name FROM all_scheduler_jobs WHERE owner = ${OWNER} AND job_name = :job`, { job: jobName })) !== null;
}

export async function submitOneOff(s: Session, jobName: string, action: string, comment: string): Promise<void> {
  await s.exec(
    `BEGIN
       DBMS_SCHEDULER.CREATE_JOB(job_name => ${OWNER} || '.' || :name, job_type => 'PLSQL_BLOCK', job_action => :action,
                                 enabled => FALSE, auto_drop => TRUE, comments => :note);
       DBMS_SCHEDULER.ENABLE(${OWNER} || '.' || :name);
     END;`,
    { name: jobName, action: `BEGIN DBMS_SESSION.SET_IDENTIFIER('${jobName}'); ${action} END;`, note: comment.slice(0, 240) });
}

const JOB_NAME = /^CAP[A-Z0-9_]{0,120}$/;
const qualified = (name: string) => {
  if (!JOB_NAME.test(name)) throw new AppError(400, "bad_job", `${name} is not a job of the suite`);
  return `${OWNER} || '.${name}'`;
};

export const stopJob = (s: Session, name: string) => s.exec(`BEGIN DBMS_SCHEDULER.STOP_JOB(${qualified(name)}, force => FALSE); END;`);
export const runJobNow = (s: Session, name: string) => s.exec(`BEGIN DBMS_SCHEDULER.RUN_JOB(${qualified(name)}, use_current_session => FALSE); END;`);
export const setJobEnabled = (s: Session, name: string, on: boolean) =>
  s.exec(`BEGIN DBMS_SCHEDULER.${on ? "ENABLE" : "DISABLE"}(${qualified(name)}); END;`);

/** The next dates a calendar expression gives, or the database's reason why it is not one. */
export async function previewInterval(s: Session, interval: string, n: number): Promise<string[]> {
  const out: string[] = [];
  let after: string | null = null;
  for (let i = 0; i < n; i++) {
    const { out: o } = await s.exec(
      `DECLARE d TIMESTAMP WITH TIME ZONE; a TIMESTAMP WITH TIME ZONE := NVL(TO_TIMESTAMP_TZ(:after, 'YYYY-MM-DD"T"HH24:MI:SS TZR'), SYSTIMESTAMP);
       BEGIN DBMS_SCHEDULER.EVALUATE_CALENDAR_STRING(:expr, a, a, d); :next := TO_CHAR(d, 'YYYY-MM-DD"T"HH24:MI:SS TZR'); END;`,
      { after, expr: interval, next: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 80 } } as BindParameters);
    after = str(o.next);
    if (!after) break;
    out.push(after.slice(0, 19));
  }
  return out;
}

export async function setJobInterval(s: Session, name: string, interval: string) {
  await previewInterval(s, interval, 1);
  await s.exec(`BEGIN DBMS_SCHEDULER.SET_ATTRIBUTE(${qualified(name)}, 'repeat_interval', :v); END;`, { v: interval });
}

// ---- configuration --------------------------------------------------------

/** Set (or, with null, reset) knobs in one transaction. A value the suite's own range check calls BAD is rolled back. */
export async function setKnobs(s: Session, values: Readonly<Record<string, number | null>>): Promise<void> {
  const before = new Set((await s.query("SELECT knob FROM cap_cfg_check WHERE status <> 'OK'")).map((r) => r.knob));
  for (const [name, value] of Object.entries(values)) {
    if (name === "suite_version") throw new AppError(422, "read_only_knob", "suite_version is set by the installer");
    const r = await s.exec("UPDATE cap_config SET cfg_value = NVL(:v, cfg_default) WHERE cfg_name = :n", { v: { val: value, type: oracledb.NUMBER }, n: name } as BindParameters);
    if (r.rowsAffected === 0) throw new AppError(404, "not_found", `there is no knob named ${name}`);
  }
  const bad = (await s.query("SELECT knob, value, reason FROM cap_cfg_check WHERE status <> 'OK'")).filter((r) => !before.has(r.knob ?? "") || Object.hasOwn(values, String(r.knob).toLowerCase()));
  if (bad.length) {
    await s.rollback();
    throw new AppError(422, "bad_value", bad.map((b) => `${b.knob} = ${b.value}: ${b.reason}`).join("\n"));
  }
  await s.commit();
}
