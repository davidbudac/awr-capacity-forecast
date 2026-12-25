import { z } from "zod";
import type { ParamField, TaskKindInfo } from "../../shared/domain.ts";
import { AppError } from "../errors.ts";

type Params = Readonly<Record<string, unknown>>;

export interface ScriptPlan {
  script: string;
  args?: string[];
  defines?: Record<string, string>;
  /** The script spools nothing: what it prints becomes this file. `quiet` keeps it out of the task log. */
  capture?: { name: string; mime: string; quiet?: boolean };
  /** Folder of files a script writes, packed into one download. */
  zip?: string;
}
interface ScriptKind extends TaskKindInfo {
  runs: "script";
  plan(p: Params): ScriptPlan;
}
interface JobKind extends TaskKindInfo {
  runs: "database-job";
  /** PL/SQL statements, run as a one-off DBMS_SCHEDULER job: it survives this server and the network. */
  action(p: Params): string;
  /** Rows that count up while it works. :since is the job's start on the database clock. */
  progress?: { label: string; sql: string };
}
export type TaskKind = ScriptKind | JobKind;

const quote = (v: string) => `'${v.replaceAll("'", "''")}'`;
const numOrNull = (v: unknown) => (v === null || v === undefined ? "NULL" : String(Number(v)));
const text = (v: unknown) => (v === null || v === undefined || v === "" ? "-" : String(v));

const target: ParamField = { name: "target", label: "Database", type: "target", default: null, help: "Empty: every database" };
const container: ParamField = { name: "container", label: "Container", type: "container", default: null, help: "Empty: every container" };
const source: ParamField = {
  name: "source", label: "Read from", type: "choice", default: "SNAPSHOT",
  choices: [{ value: "SNAPSHOT", label: "The last refresh" }, { value: "LIVE", label: "The views, now" }],
  help: "The last refresh takes seconds. The views take minutes on a large fleet.",
};
const reportParams: ParamField[] = [
  target, container, source,
  { name: "topN", label: "Rows per section", type: "number", default: null, min: 1, max: 500, help: "Empty: the suite's default (10)" },
  { name: "anomalyDays", label: "Anomaly days", type: "number", default: null, min: 1, max: 400, help: "Empty: the suite's default (14)" },
  { name: "esm", label: "Model forecasts", type: "choice", default: "AUTO", choices: [{ value: "AUTO", label: "When trained" }, { value: "Y", label: "Always" }, { value: "N", label: "Never" }] },
];
const reportArgs = (p: Params) => [text(p.topN), text(p.anomalyDays), text(p.esm), text(p.target), text(p.container), text(p.source)];

const report = (kind: string, title: string, summary: string, script: string): ScriptKind => ({
  kind, group: "report", title, summary, runs: "script", role: "viewer", needsRepo: false, schedulable: true, params: reportParams,
  plan: (p) => ({ script, args: reportArgs(p) }),
});

const topN: ParamField = { name: "topN", label: "Tablespaces per database", type: "number", default: 20, min: 1, max: 500 };

const KINDS: readonly TaskKind[] = [
  report("report.html", "Interactive report", "Every section with charts, one self-contained HTML file.", "report/report_html.sql"),
  report("report.brief", "Runway briefing", "One page for a meeting: what fills, when, and how much to add.", "report/report_brief.sql"),
  report("report.text", "Text report", "Every section as plain text, for a ticket or a terminal.", "report/report.sql"),
  {
    kind: "report.csv", group: "report", title: "CSV export", summary: "One CSV file per section view, every row, in one zip.",
    runs: "script", role: "viewer", needsRepo: false, schedulable: true, params: [target, container, source],
    plan: (p) => ({ script: "report/report_csv.sql", args: [text(p.target), text(p.container), text(p.source)], zip: "cap_csv" }),
  },
  {
    kind: "drill.tablespace", group: "drill", title: "Tablespace drill-down", summary: "One tablespace's fit, daily values, residuals, flags and growing segments, checkable by hand.",
    runs: "script", role: "viewer", needsRepo: false, schedulable: false,
    params: [{ name: "tablespace", label: "Tablespace", type: "tablespace", default: null, required: true }, container],
    plan: (p) => ({ script: "report/drill_tbspc.sql", args: p.container ? [String(p.tablespace), String(p.container)] : [String(p.tablespace)] }),
  },
  {
    kind: "drill.cpu", group: "drill", title: "CPU drill-down", summary: "One CPU metric's fit, daily values and flagged days and hours.",
    runs: "script", role: "viewer", needsRepo: false, schedulable: false,
    params: [
      { name: "metric", label: "Metric", type: "choice", default: "BUSY_PCT", choices: ["BUSY_PCT", "BUSY_P95", "BUSY_PEAK", "DB_CPU_SEC", "DB_CPU_PCT", "DB_CPU_P95"].map((value) => ({ value, label: value })) },
      container,
    ],
    plan: (p) => ({ script: "report/drill_cpu.sql", args: p.container ? [String(p.metric), String(p.container)] : [String(p.metric)] }),
  },
  {
    kind: "drill.memory", group: "drill", title: "Memory drill-down", summary: "What one instance's six memory verdicts rest on: startups, evidence, advisor curves, resizes.",
    runs: "script", role: "viewer", needsRepo: false, schedulable: false,
    params: [{ ...target, help: "Needed when the repository holds more than one database" }, { name: "instance", label: "Instance", type: "number", default: null, min: 1, max: 128 }],
    plan: (p) => ({ script: "report/drill_mem.sql", args: [text(p.target), text(p.instance)] }),
  },
  {
    kind: "health.doctor", group: "health", title: "Health check", summary: "doctor.sql: privileges, configuration, data readiness, jobs, targets, alert volume.",
    runs: "script", role: "viewer", needsRepo: false, schedulable: true, params: [],
    plan: () => ({ script: "doctor.sql", capture: { name: "doctor.txt", mime: "text/plain" } }),
  },
  {
    kind: "export.elastic", group: "export", title: "Elasticsearch export", summary: "Every fit, forecast, anomaly, alert and verdict as NDJSON, the documents the Kibana boards read.",
    runs: "script", role: "operator", needsRepo: false, schedulable: true,
    params: [{ name: "label", label: "Source label", type: "text", default: "control-center", help: "Keys the documents: keep it the same on every run" }],
    plan: (p) => ({ script: "elk/export_capacity.sql", defines: { cap_source: String(p.label) }, capture: { name: "awrcap.ndjson", mime: "application/x-ndjson", quiet: true } }),
  },
  {
    kind: "op.collect", group: "operation", title: "Collect", summary: "Copy each target's new AWR snapshots into the repository.",
    runs: "database-job", role: "operator", needsRepo: true, schedulable: true, params: [{ ...target, help: "Empty: every enabled target" }],
    action: (p) => (p.target ? `cap_repo.collect(${quote(String(p.target))});` : "cap_repo.collect;"),
    progress: { label: "copies logged", sql: "SELECT COUNT(*) AS n FROM cap_collect_log WHERE logged_at >= :since AND status = 'OK'" },
  },
  {
    kind: "op.refresh", group: "operation", title: "Refresh", summary: "Recompute every forecast, anomaly and alert, and store the run the pages and snapshot reports read.",
    runs: "database-job", role: "operator", needsRepo: false, schedulable: true, params: [],
    action: () => "cap_results.refresh;",
  },
  {
    kind: "op.update", group: "operation", title: "Collect and refresh", summary: "Copy new snapshots, then recompute everything from them.",
    runs: "database-job", role: "operator", needsRepo: true, schedulable: true, params: [],
    action: () => `DECLARE failed VARCHAR2(4000); BEGIN
      BEGIN cap_repo.collect; EXCEPTION WHEN OTHERS THEN failed := SQLERRM; DBMS_OUTPUT.PUT_LINE('collect: ' || failed); END;
      cap_results.refresh;
      IF failed IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20080, 'refreshed, but the collect failed: ' || SUBSTR(failed, 1, 1800)); END IF;
    END;`,
  },
  {
    kind: "op.purge", group: "operation", title: "Purge old history", summary: "Delete copies and refresh runs older than the retention knobs allow.",
    runs: "database-job", role: "admin", needsRepo: true, schedulable: false, params: [],
    action: () => "cap_repo.purge; cap_results.purge;",
  },
  {
    kind: "model.train_all", group: "model", title: "Train all models", summary: "Tablespace and CPU models of every database, with the holdout twins that pick the better one.",
    runs: "database-job", role: "operator", needsRepo: false, schedulable: true,
    params: [topN, { name: "backtest", label: "Train holdout twins", type: "flag", default: true, help: "Scores each model against days it has not seen" }],
    action: (p) => `cap_forecast_ml.train_all(p_top_n => ${numOrNull(p.topN)}, p_backtest => ${p.backtest === false ? "FALSE" : "TRUE"});`,
    progress: { label: "models built", sql: "SELECT COUNT(*) AS n FROM cap_ml_model WHERE trained_at >= :since" },
  },
  {
    kind: "model.train_tablespace", group: "model", title: "Train one tablespace", summary: "One tablespace's model and its holdout twins.",
    runs: "database-job", role: "operator", needsRepo: false, schedulable: false,
    params: [{ name: "tablespace", label: "Tablespace", type: "tablespace", default: null, required: true }, container],
    action: (p) => `cap_forecast_ml.train_tablespace(${quote(String(p.tablespace))}, ${numOrNull(p.container)});`,
    progress: { label: "models built", sql: "SELECT COUNT(*) AS n FROM cap_ml_model WHERE trained_at >= :since" },
  },
  {
    kind: "model.train_cpu", group: "model", title: "Train CPU models", summary: "Host busy and DB CPU models of every container.",
    runs: "database-job", role: "operator", needsRepo: false, schedulable: true, params: [], action: () => "cap_forecast_ml.train_cpu;",
    progress: { label: "models built", sql: "SELECT COUNT(*) AS n FROM cap_ml_model WHERE trained_at >= :since" },
  },
  {
    kind: "model.train_backtest", group: "model", title: "Train holdout twins", summary: "Only the twins that measure forecast error on days held back.",
    runs: "database-job", role: "operator", needsRepo: false, schedulable: true,
    params: [topN, { name: "holdoutDays", label: "Days held back", type: "number", default: null, min: 1, max: 90, help: "Empty: the backtest_holdout_days knob" }],
    action: (p) => `cap_forecast_ml.train_backtest(p_top_n => ${numOrNull(p.topN)}${p.holdoutDays ? `, p_holdout_days => ${numOrNull(p.holdoutDays)}` : ""});`,
    progress: { label: "models built", sql: "SELECT COUNT(*) AS n FROM cap_ml_model WHERE trained_at >= :since" },
  },
  {
    kind: "model.drop_all", group: "model", title: "Drop all models", summary: "Delete every trained model. Forecasts fall back to the regression until the next training.",
    runs: "database-job", role: "admin", needsRepo: false, schedulable: false, params: [], action: () => "cap_forecast_ml.drop_all;",
  },
  {
    kind: "setup.install", group: "setup", title: "Install or upgrade the suite", summary: "install.sql in this schema. Copies, configuration, models and history stay; views and packages are rebuilt.",
    runs: "script", role: "admin", needsRepo: false, schedulable: false, params: [],
    plan: () => ({ script: "install.sql", defines: { deploy_mode: "repository" }, capture: { name: "install.log", mime: "text/plain" } }),
  },
  {
    kind: "setup.jobs", group: "setup", title: "Create the scheduler jobs", summary: "install_jobs.sql: the hourly collect and the nightly purge, retrain and refresh. New jobs start disabled.",
    runs: "script", role: "admin", needsRepo: false, schedulable: false, params: [],
    plan: () => ({ script: "install_jobs.sql", capture: { name: "install_jobs.log", mime: "text/plain" } }),
  },
];

export const taskKinds: ReadonlyMap<string, TaskKind> = new Map(KINDS.map((k) => [k.kind, k]));

export function kindInfo(k: TaskKind): TaskKindInfo {
  const { kind, group, title, summary, runs, role, needsRepo, schedulable, params } = k;
  return { kind, group, title, summary, runs, role, needsRepo, schedulable, params };
}

const TARGET_NAME = /^(\d+|[A-Za-z][A-Za-z0-9_]*)$/;
// SQL*Plus reads a double quote and an ampersand in an argument as syntax.
const ARGUMENT = /^[^"&\n\r]{1,128}$/;

function fieldSchema(f: ParamField): z.ZodType {
  switch (f.type) {
    case "number": {
      let n = z.int();
      if (f.min !== undefined) n = n.min(f.min);
      if (f.max !== undefined) n = n.max(f.max);
      return n.nullable().default(f.default);
    }
    case "choice":
      return z.enum(f.choices.map((c) => c.value) as [string, ...string[]]).default(f.default);
    case "flag":
      return z.boolean().default(f.default);
    case "container":
      return z.union([z.string().regex(/^\d+$/), z.int().nonnegative()]).transform(String).nullable().default(null);
    case "target":
      return z.string().regex(TARGET_NAME, "must be a target name or a dbid").nullable().default(null);
    case "tablespace":
      return z.string().regex(ARGUMENT, "is not a tablespace name");
    case "text":
      return f.required ? z.string().regex(ARGUMENT, "has characters SQL*Plus would read as syntax") : z.string().regex(ARGUMENT, "has characters SQL*Plus would read as syntax").nullable().default(f.default);
  }
}

/** Parse what a caller sent into the full parameter set of a kind, defaults filled in. */
export function parseParams(kind: TaskKind, raw: unknown): Record<string, unknown> {
  const schema = z.strictObject(Object.fromEntries(kind.params.map((f) => [f.name, fieldSchema(f)])));
  const r = schema.safeParse(raw ?? {});
  if (r.success) return r.data;
  throw new AppError(422, "bad_params", r.error.issues.map((i) => {
    const field = kind.params.find((f) => f.name === i.path[0]);
    return `${field?.label ?? (i.path.join(".") || kind.title)}: ${i.message}`;
  }).join("\n"));
}

export function findKind(kind: string): TaskKind {
  const k = taskKinds.get(kind);
  if (!k) throw new AppError(404, "not_found", `there is no task kind ${kind}`);
  return k;
}

/** "Interactive report, ECOMPRD" */
export function taskTitle(kind: TaskKind, p: Params): string {
  const subject = p.tablespace ?? p.metric ?? p.target;
  return subject ? `${kind.title}, ${String(subject)}` : kind.title;
}
