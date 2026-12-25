export type KnobForm = { type: "number"; unit?: string } | { type: "flag" } | { type: "choice"; options: readonly (readonly [number, string])[] } | { type: "modes"; hours: boolean };
export interface Knob { name: string; form: KnobForm }

const n = (name: string, unit?: string): Knob => ({ name, form: unit ? { type: "number", unit } : { type: "number" } });
const flag = (name: string): Knob => ({ name, form: { type: "flag" } });
const pick = (name: string, ...options: (readonly [number, string])[]): Knob => ({ name, form: { type: "choice", options } });
const modes = (name: string, hours = true): Knob => ({ name, form: { type: "modes", hours } });

/** The suite's knobs, by the question each one answers. One the suite adds later shows up under Other by its own name. */
export const KNOB_GROUPS: readonly { id: string; title: string; about: string; knobs: Record<string, Knob> }[] = [
  { id: "limits", title: "When to warn", about: "How close a limit may come before an alert is raised", knobs: {
    dtf_warn: n("Warn this long before full", "days"), dtf_crit: n("Critical this long before full", "days"), nearfull_warn_pct: n("Warn at this fill level", "% used"), nearfull_crit_pct: n("Critical at this fill level", "% used"),
    cpu_sat_pct: n("CPU counts as saturated at", "% busy"), series_sat_pct: n("Other limits count as reached at", "% of limit"), cpu_sat_on_p95: pick("Judge CPU saturation on", [1, "Daily 95th percentile"], [0, "Daily average"]),
    stale_hours: n("No new AWR data after", "hours"), data_stale_max_days: n("Retire a silent database after", "days"), refresh_stale_hours: n("Refresh is overdue after", "hours"), reader_expiry_warn_days: n("Warn before a reader's password expires", "days"), resolve_grace_runs: n("Resolve an alert after it is gone for", "refreshes"),
  } },
  { id: "forecast", title: "Forecasts", about: "What the trend lines are fitted to, and when they are trusted", knobs: {
    train_days: n("Fit window", "days"), min_train_days: n("Shortest history to forecast from", "days"), recent_days: n("Recent window for acceleration", "days"), slope_method: pick("Trend estimator", [0, "Least squares"], [1, "Theil-Sen median slope"], [2, "Median daily rate"]), worst_case_model: pick("Worst case", [0, "Regression band"], [1, "Wider of both error models"]),
    r2_gate: n("Trust a fit from R² of"), cpu_quality_gate: pick("Trust a CPU fit when", [1, "Its slope is significant"], [0, "R² passes the gate"]), cpu_deseason: flag("Take weekdays and weekends out of CPU"), series_deseason: flag("Take weekdays and weekends out of the R² of other series"),
    accel_ratio_min: n("Accelerating from a recent to full slope ratio of", "times"), accel_slope_floor_bpd: n("Ignore acceleration below", "bytes a day"), stale_days: n("Drop a series without values for", "days"), complete_day_pct: n("A day counts with this much of it covered", "%"), cpu_gap_hours: n("A gap is an interval longer than", "hours"), peak_hour_from: n("Peak hours start after", "o'clock"), peak_hour_to: n("Peak hours end at", "o'clock"),
  } },
  { id: "shape", title: "Purges, pauses and families", about: "How a tablespace's window restarts when its behaviour changes", knobs: {
    reset_on_shrink: flag("Start over after a purge"), shrink_mad_k: n("A purge is a drop beyond", "MADs"), cliff_merge_days: n("Drops this close are one purge", "days"), cyclic_min_cliffs: n("Fills and is purged: from this many purges", "purges"),
    quiet_days: n("Growth stopped or began: a pause of", "days"), quiet_ratio: n("The pause against the longest other one", "times"), quiet_chance: n("Chance of such a pause below"), growth_floor: n("A growth day adds more than this share of the rise"),
    family_auto: flag("Find families by period names"), family_min_members: n("Smallest family", "members"), family_recent_members: n("Size the next member on the newest", "members"),
  } },
  { id: "anomalies", title: "Anomalies", about: "How far from its usual a value must be, and which comparisons raise alerts", knobs: {
    mad_k: n("Unusual beyond", "MADs"), anomaly_report_days: n("Alert on the last", "days"), alert_modes_tbspc: modes("Tablespace growth alerts compare with"), alert_modes_cpu: modes("CPU alerts compare with"), alert_modes_series: modes("Workload alerts compare with", false),
    abs_floor_bytes: n("Ignore growth changes below", "bytes a day"), cpu_min_mad_pct: n("Smallest CPU spread by day", "%"), cpu_min_mad_pct_hour: n("Smallest CPU spread by hour", "%"), series_floor_count: n("Ignore session changes below", "sessions"), series_floor_gib: n("Ignore volume changes below", "GiB"), series_floor_iops: n("Ignore I/O changes below", "requests/s"), series_floor_mbps: n("Ignore throughput changes below", "MB/s"),
    anom_warn_min_days: n("A high level is a warning after", "days"), anom_warn_z_factor: n("or at once from this many times the limit", "times"), mad_window_days: n("Compare with the last", "days"), dow_weeks: n("Compare with the same weekday of the last", "weeks"), trailing_min_hist: n("Days needed to compare", "days"), weekly_min_hist: n("Weeks needed to compare", "weeks"), anomaly_hour_grain: flag("Judge CPU by the hour too"), hour_gap_ratio: n("An hourly gap is longer than", "times the usual interval"),
    shift_days: n("CPU level shift: recent window", "days"), shift_baseline_days: n("CPU level shift: compared with", "days before"), shift_min_pct: n("CPU level shift of at least", "points"), noise_episodes: n("Noisy from this many episodes", "episodes"), noise_flag_pct: n("Noisy from this share of days", "%"), noise_min_days: n("Judge noise from", "days"),
  } },
  { id: "models", title: "Models and track record", about: "Exponential smoothing in Oracle Machine Learning, and how past forecasts are graded", knobs: {
    esm_tbspc_model: pick("Tablespace model", [2, "Pick by backtest"], [0, "Holt trend"], [1, "Holt-Winters, weekly"]), esm_select_by_backtest: flag("Backtest the candidates"), esm_auto_tie_pct: n("Call it a tie within", "points"), esm_prediction_step: n("Forecast ahead", "days"), esm_max_age_days: n("A model is stale after", "days"), backtest_holdout_days: n("Backtest on the last", "days"),
    accuracy_horizon_days: n("Check a forecast after", "days"), accuracy_window_days: n("Track record looks back", "days"), calib_min_forecasts: n("Forecasts needed for a grade", "forecasts"), calib_quantile_pct: n("The band should hold", "% of outcomes"), calib_wide_factor: n("Band too narrow above a factor of", "times"), calib_bias_pct: n("Biased beyond", "% off"),
  } },
  { id: "memory", title: "Memory verdicts", about: "What counts as pressure or slack in the SGA and PGA", knobs: {
    mem_window_days: n("Evidence window", "days"), mem_min_days: n("Days needed for a verdict", "days"), mem_shrink_min_days: n("Days needed to suggest shrinking", "days"), mem_min_uptime_hours: n("Skip startups shorter than", "hours"), mem_max_step: n("Largest step at once", "times"), mem_host_ram_pct: n("Share of host memory not to pass", "%"),
    mem_gain_dbtime_pct: n("Grow when it saves", "% of DB time"), mem_shrink_dbtime_pct: n("Shrink when it costs at most", "% of DB time"), mem_knee_pct: n("Take this much of the best gain", "%"), mem_ref_tolerance_pct: n("Compare with an advised size within", "%"), mem_symptom_dbtime_pct: n("Waits count from", "% of DB time"),
    mem_pga_limit_pct: n("PGA limit is tight from", "% used"), mem_pga_gain_pts: n("Grow the PGA target when it gains", "points"), mem_pga_shrink_pts: n("Shrink the PGA target when it loses at most", "points"), mem_onepass_pct: n("One-pass work areas from", "%"), mem_multipass_pct: n("Multi-pass work areas from", "%"), mem_temp_io_dbtime_pct: n("Temp I/O from", "% of DB time"),
    mem_reload_pct: n("Library cache reloads from", "% of pins"), mem_rowcache_miss_pct: n("Dictionary cache misses from", "%"), mem_shpool_free_pct: n("Shared pool slack from", "% free"), mem_resize_ops_day: n("Thrashing from", "resizes a day"), mem_resize_reversals: n("Thrashing from", "reversals"), mem_shift_pct: n("Drifting from", "% of SGA target"),
  } },
  { id: "keep", title: "Retention and reports", about: "How long things are kept, and what the reports list", knobs: {
    repo_retention_days: n("Keep copied AWR data", "days"), results_retention_days: n("Keep refresh runs and alerts", "days"), report_min_gb: n("Reports list tablespaces from", "GiB"), seg_window_days: n("Rank segments by growth over", "days"), digest_days: n("Digest compares with", "days earlier"),
  } },
];
export const MODES = [[1, "Recent days"], [2, "Same weekday"], [4, "Same hour of the week"]] as const;

/** The suite's descriptions cite its milestones; a reader here has no use for them. */
export const knobText = (desc: string) => desc.replace(/^M\d+(\.\d+)?\b:?\s*/, "").replace(/\bthe M\d+(\.\d+)? /g, "the ").replace(/\s*\(M\d+(\.\d+)?[^)]*\)/g, "").replace(/^[a-z][a-z0-9]*(?![a-z0-9_])/, (w) => w[0]!.toUpperCase() + w.slice(1));
