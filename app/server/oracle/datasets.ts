import type { BindParameters } from "oracledb";
import { AppError } from "../errors.ts";
import type { Row, Session } from "./gateway.ts";

/**
 * Every table the API serves, in one registry. `snapshot` names the views cap_results.refresh keeps as
 * <view>_S: reading those costs milliseconds, evaluating the view costs seconds to minutes.
 * `filters` are the columns a caller may match; nothing else reaches the SQL text.
 */
export interface Dataset {
  view: string;
  snapshot: boolean;
  about: string;
  filters: readonly string[];
  order: string;
  group: "forecast" | "anomaly" | "memory" | "model" | "alert" | "operation" | "setup";
}

const d = (view: string, group: Dataset["group"], about: string, filters: string, order: string, snapshot = true): Dataset => ({
  view, snapshot, about, group, order, filters: filters ? filters.split(" ") : [],
});

export const DATASETS = {
  containers: d("capr_container", "setup", "Databases and containers in the repository", "dbid con_dbid target_name", "target_name, con_dbid"),
  coverage: d("capr_coverage", "forecast", "Fit quality mix and history per database", "dbid", "db_name"),
  fit: d("capr_fit", "forecast", "One row per forecast series: value, limit, slope, days to full, severity", "dbid con_dbid kind series quality sev", "sev_rank NULLS LAST, days_to_full NULLS LAST, kind, series"),
  tablespaces: d("capr_tbspc_days_to_full", "forecast", "Tablespaces with days to full, gates and restart reason", "dbid con_dbid tablespace_name quality", "rank_dtf NULLS LAST, tablespace_name"),
  tablespace_forecast: d("capr_tbspc_forecast", "forecast", "Tablespace projections at 30, 90 and 180 days", "dbid con_dbid tablespace_name", "rank_report NULLS LAST, tablespace_name"),
  tablespace_shared: d("capr_tbspc_shared", "forecast", "Tablespaces simulated against one shared disk", "dbid con_dbid tablespace_name disk_name", "rank_shared NULLS LAST, tablespace_name"),
  disks: d("capr_disk", "forecast", "The shared disk of each database", "dbid disk_name", "sev_rank NULLS LAST, disk_dtf NULLS LAST"),
  families: d("capr_tbspc_family", "forecast", "Tablespace families: one member per period", "dbid con_dbid family_name", "rank_family NULLS LAST, family_name"),
  family_members: d("capr_tbspc_family_members", "forecast", "Members of a tablespace family", "dbid con_dbid family_name", "family_name, member_seq"),
  segments: d("capr_segment_growth", "forecast", "Segments that grow inside a tablespace", "dbid con_dbid tablespace_name", "tablespace_name, rank_in_tbspc"),
  cpu: d("capr_cpu_trend", "forecast", "CPU trends and saturation dates", "dbid con_dbid metric", "db_pdb, metric"),
  series: d("capr_series", "forecast", "Workload series against their limits", "dbid con_dbid series", "rank_series NULLS LAST, series"),
  series_points: d("capr_series_points", "forecast", "Daily history of every series", "dbid con_dbid kind series", "kind, series, ts"),
  forecast_points: d("capr_forecast_points", "forecast", "Forecast line and band per horizon and method", "dbid con_dbid kind series method", "kind, series, method, horizon_days"),
  hourly_points: d("capr_hourly_points", "forecast", "Hourly CPU history with its hour-of-week baseline", "dbid con_dbid series", "series, ts"),
  track: d("capr_fit_track", "forecast", "How past forecasts turned out", "dbid con_dbid kind series reliability", "rank_track NULLS LAST, kind, series", false),
  accuracy: d("capr_forecast_accuracy", "forecast", "Stored forecasts against what happened", "dbid con_dbid kind series", "kind, series, day_then", false),
  digest: d("capr_weekly_digest", "forecast", "What changed since a week ago", "dbid kind", "kind, series", false),
  anomalies: d("capr_anomalies", "anomaly", "Flagged days and hours, with baseline and message", "dbid con_dbid kind series alert_kind baseline_mode alerting", "ts DESC, sev_rank"),
  anomaly_volume: d("capr_anom_volume", "anomaly", "How noisy each series and baseline is", "dbid con_dbid alert_kind series noisy", "flagged_pct DESC NULLS LAST"),
  cpu_shifts: d("capr_cpu_shifts", "anomaly", "CPU level shifts", "dbid con_dbid metric shift_flag", "rank_shift"),
  memory: d("capr_mem_verdict", "memory", "Memory sizing verdicts per instance and area", "dbid instance_number area", "rank_mem, area_rank"),
  memory_evidence: d("capr_mem_evidence", "memory", "The evidence behind each memory verdict", "dbid instance_number area kind", "area_rank, rank_ev"),
  memory_components: d("capr_mem_components", "memory", "SGA components and their resizes", "dbid instance_number", "rank_comp"),
  memory_points: d("capr_mem_comp_points", "memory", "Daily size of each SGA component", "dbid instance_number component", "component, ts"),
  alerts: d("capr_alerts_latest", "alert", "Open alerts as of the last refresh, acknowledged ones hidden", "dbid con_dbid kind severity", "sev_rank, kind, series_key", false),
  alert_states: d("cap_alert_state", "alert", "Every alert the suite remembers, with acknowledgements and resolved ones", "dbid con_dbid kind state state_key", "last_seen DESC, state_key", false),
  alert_events: d("capr_alert_events", "alert", "Alert lifecycle events", "dbid kind event severity state_key", "event_id DESC", false),
  runs: d("capr_runs", "operation", "Refresh runs", "status", "run_id DESC", false),
  targets: d("capr_targets", "operation", "Registered targets with freshness and collect health", "dbid target_name", "target_name", false),
  collect_log: d("cap_collect_log", "operation", "What each collect copied", "dbid target_name status", "log_id DESC", false),
  models: d("cap_ml_model", "model", "Registered OML models", "dbid con_dbid series_kind series_key purpose status", "series_kind, series_key, purpose", false),
  backtest: d("capr_backtest", "model", "Holdout error of the regression and the ESM model", "dbid con_dbid series_kind series_key", "series_kind, series_key"),
  esm_compare: d("capr_esm_compare", "model", "ESM forecast beside the regression", "dbid con_dbid series_kind series_key", "rank_report NULLS LAST, series_kind, series_key"),
  overrides: d("cap_tbspc_override", "setup", "Operator limits, exclusions and thresholds per tablespace", "dbid con_dbid tablespace_name", "tablespace_name, dbid, con_dbid", false),
  family_rules: d("cap_tbspc_family", "setup", "Operator rules for tablespace families", "dbid con_dbid family_name", "family_name NULLS LAST, name_regex", false),
  disk_overrides: d("cap_disk_override", "setup", "Free space the operator gave for a shared disk", "dbid", "dbid, disk_name", false),
  registry: d("cap_target", "setup", "Registered targets and their database links", "target_name", "target_name", false),
  registry_dbids: d("cap_target_dbid", "setup", "DBIDs per target with their high-water mark", "dbid", "target_id, dbid", false),
  config: d("cap_config", "setup", "Configuration knobs", "cfg_name", "cfg_name", false),
  config_check: d("cap_cfg_check", "setup", "Range check of every knob", "status", "knob", false),
} as const satisfies Record<string, Dataset>;

export type DatasetName = keyof typeof DATASETS;
export const isDataset = (name: string): name is DatasetName => Object.hasOwn(DATASETS, name);

const NUMERIC = /^(dbid|con_dbid|instance_number)$/;

export interface DatasetQuery {
  filters: Readonly<Record<string, string>>;
  source: "snapshot" | "live";
  limit: number;
  /** Only these columns; empty means all. */
  columns?: readonly string[];
}

export async function readDataset(s: Session, name: DatasetName, q: DatasetQuery): Promise<Row[]> {
  const ds: Dataset = DATASETS[name];
  const binds: Record<string, string | number> = { lim: q.limit };
  const where: string[] = [];
  for (const [col, value] of Object.entries(q.filters)) {
    if (!ds.filters.includes(col)) throw new AppError(400, "bad_filter", `${name} cannot be filtered by ${col} (possible: ${ds.filters.join(", ") || "none"})`);
    if (NUMERIC.test(col) && !/^\d+$/.test(value)) throw new AppError(400, "bad_filter", `${col} must be a number`);
    where.push(`${col} = :${col}`);
    binds[col] = NUMERIC.test(col) ? Number(value) : value;
  }
  const fromSnapshot = ds.snapshot && q.source === "snapshot";
  const cols = q.columns?.length ? q.columns.join(", ") : "*";
  if (cols !== "*" && !q.columns!.every((c) => /^[a-z][a-z0-9_]*$/.test(c))) throw new AppError(400, "bad_columns", "columns is a comma-separated list of column names");
  const sql = `SELECT ${cols} FROM (SELECT * FROM ${ds.view}${fromSnapshot ? "_s" : ""}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${ds.order}) WHERE ROWNUM <= :lim`;
  const scoped = ds.snapshot && !fromSnapshot && binds.dbid !== undefined;
  // The seam reads only this database's copies while the session carries the scope (CAP_SCOPE, M24.11).
  if (scoped) await s.exec("BEGIN DBMS_APPLICATION_INFO.SET_CLIENT_INFO('AWRCAP dbid=' || :dbid); END;", { dbid: binds.dbid! });
  try {
    const rows = await s.query(sql, binds as BindParameters);
    if (fromSnapshot) for (const r of rows) delete r.snap_run_id;
    return rows;
  } catch (e) {
    const column = q.columns?.length ? /ORA-00904: (?:"[^"]*"\.)*"?([^":]+)"?:/.exec(String(e))?.[1] : undefined;
    throw column ? new AppError(400, "bad_columns", `${name} has no column ${column.toLowerCase()}`) : e;
  } finally {
    if (scoped) await s.exec("BEGIN DBMS_APPLICATION_INFO.SET_CLIENT_INFO(NULL); END;");
  }
}
