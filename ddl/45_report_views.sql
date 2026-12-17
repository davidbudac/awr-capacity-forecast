--
-- ddl/45_report_views.sql -- CAPR_* integration/report layer (M7.2 + M8.1).
-- =====================================================================
-- Read-only views sitting on top of the CAPF_/CAPA_ analytics, meant for
-- consumers OUTSIDE the bundled reports as much as inside them:
--
--   CAPR_CONTAINER -- (dbid, con_dbid) -> human label. Wraps the CAPV_CONTAINER
--                     seam view and computes db_pdb, the single display string
--                     every report section prints instead of a raw con_dbid:
--                       * root / non-CDB row  -> just the target name
--                       * PDB row             -> TARGET/PDBNAME
--                       * name unknown        -> the raw con_dbid as text
--                     The target name is CAPV_TARGET's (the name a repository
--                     registered), else the AWR db_name; in local and
--                     fixture mode the two are the same. Defining the label
--                     ONCE here keeps text and HTML reports from drifting.
--   CAPR_ANOMALIES -- every flagged anomaly event (one row per observation
--                     and baseline mode, plus CPU level shifts) with its
--                     severity, message and alert eligibility. Also a point
--                     feed for external dashboards.
--   CAPR_ANOM_VOLUME -- per series and baseline mode that alerts: scored
--                     and flagged days, episodes, the governing floor knob
--                     and the floor that would quiet it, the noisy flag.
--   CAPR_FRESHNESS -- one row per dbid: the age of its newest AWR snapshot
--                     against SYSDATE (the DATA_STALE dead-man check).
--   CAPR_TARGETS   -- one row per target and dbid: how it is fed, its
--                     freshness and, in repository mode, its collect state.
--   CAPR_SEVERITY  -- the single home of the forecast-type severities
--                     (TBSPC_FULL / TBSPC_NEARFULL / CPU_SAT / DBCPU_SAT /
--                     CPU_HOT / DBCPU_HOT / SERIES_LIMIT / SERIES_NEARLIMIT),
--                     one row per kind and series, with the gate that holds
--                     a would-be alert back. The section views and CAPR_FIT
--                     read their severity from it.
--   CAPR_SEGMENT_GROWTH -- per tablespace, the segments that grew most over
--                     the last seg_window_days (report/drill_tbspc.sql).
--   CAPR_SERIES_POINTS / CAPR_HOURLY_POINTS / CAPR_FIT -- point feeds for
--                     external dashboards (grafana/API.md, elk/), at the
--                     bottom of this file.
--   CAPR_MEM_AREA / CAPR_MEM_VERDICT / CAPR_MEM_EVIDENCE /
--   CAPR_MEM_COMPONENTS / CAPR_MEM_COMP_POINTS -- the memory sizing verdicts
--                     of ddl/42 for the reports (M26.4), at the end of this
--                     file.
--   CAPR_TBSPC_FAMILY / CAPR_TBSPC_FAMILY_MEMBERS -- the tablespace families
--                     of ddl/32 for the reports, at the end of this file.
-- CAPR_ALERTS (the pollable alert surface) and CAPR_FORECAST_POINTS live in
-- ddl/55_report_views_ml.sql: CAPR_ALERTS' MODEL_HEALTH kind reads the
-- Tier 2 health views ddl/50 creates after this file.
--
-- Thresholds all come from CAP_CONFIG (dtf_warn/dtf_crit, nearfull_*_pct,
-- cpu_sat_pct, stale_hours) or, per tablespace, from CAP_TBSPC_OVERRIDE.
-- Read-only like everything else in the suite.
--
SET DEFINE OFF

-- --------------------------------------------------------------------
-- CAPR_CONTAINER -- db_name is the AWR name, target_name the CAPV_TARGET
-- name of the dbid (one target per dbid), NULL when the dbid has none.
-- target_name is the last column: consumers select by name, and the APEX
-- contract only ever adds columns.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_container AS
SELECT c.dbid,
       c.con_dbid,
       c.db_name,
       c.con_name,
       CASE
           WHEN NVL(t.target_name, c.db_name) IS NULL THEN TO_CHAR(c.con_dbid)
           -- root (con_dbid = dbid, e.g. CDB$ROOT) and non-CDB: name only
           WHEN c.con_dbid = c.dbid OR c.con_name IS NULL THEN NVL(t.target_name, c.db_name)
           ELSE NVL(t.target_name, c.db_name) || '/' || c.con_name
       END AS db_pdb,
       t.target_name
FROM   capv_container c
LEFT   JOIN capv_target t
  ON   t.dbid = c.dbid;

-- --------------------------------------------------------------------
-- CAPR_ANOMALIES -- one row per flagged event over the whole history (no
-- window): every flagged CAPA_ANOM row (one per observation AND baseline
-- mode) plus the current CPU_SHIFT of each series. The single home of an
-- anomaly's severity, message and alert eligibility; CAPR_ALERTS (ddl/55)
-- reads its anomaly rows FROM here.
--   anomaly_kind  TBSPC_GROWTH | CPU_BUSY (host BUSY_PCT) | DBCPU_BUSY
--                 (container DB_CPU_PCT) | SERIES_LEVEL | SERIES_GROWTH |
--                 CPU_SHIFT
--   value         the SCORED value (TBSPC: the growth rate in bytes/day;
--                 raw_value is the day's raw delta); expected = the baseline
--                 median; threshold = the allowed DEVIATION (mad_k *
--                 eff_sigma), so the crossed bound is expected +/- threshold.
--   alerting      'Y' when the family's alert_modes bitmask enables this
--                 baseline mode AND the day is inside anomaly_report_days of
--                 the kind's last collected day (CPU_SHIFT: always 'Y').
--   sev           WARN for an alerting HIGH / UP, else INFO. Two HIGH
--                 cases stay INFO: a growth kind (TBSPC_GROWTH,
--                 SERIES_GROWTH) whose value is 0 or below (it shrank, only
--                 less than usual), and a SERIES_LEVEL day whose |robust z|
--                 is under anom_warn_z_factor x mad_k (CAPR_ALERTS raises
--                 its episode to WARN when it lasts anom_warn_min_days).
--   obs_day       TRUNC(ts) (hour rows too); CPU_SHIFT: the last day of its
--                 recent window, while ts is the window's first day.
--   pct_vs_expected / pct_vs_avg  the move as a % of the baseline median /
--                 of the long-run train_days mean; NULL when that baseline is
--                 not positive.
--   doc_key       the stable id input for exporters (unique).
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_anomalies AS
WITH pt AS (
        SELECT a.*,
               CASE WHEN a.alerting_mode = 'Y'
                     AND TRUNC(a.ts) > a.kind_last_day - cfg.anomaly_report_days
                    THEN 'Y' ELSE 'N' END                                     AS alerting,
               DECODE(a.dow, 0, 'Mon', 1, 'Tue', 2, 'Wed', 3, 'Thu',
                             4, 'Fri', 5, 'Sat', 'Sun')                        AS dy,
               cfg.mad_window_days, cfg.train_days, cfg.mad_k, cfg.anom_warn_z_factor
        FROM   capa_anom a
        CROSS  JOIN cap_cfg cfg
        WHERE  a.anomaly_flag IS NOT NULL
          AND  a.kind_last_day IS NOT NULL
     ),
     -- How a scored value reads, by its unit: value / div in format fmt,
     -- then sfx. One row per CAPA_OBS unit. A unit without a row prints
     -- the plain number and the unit's own name, so a new series needs a
     -- row here only for a nicer label.
     ut AS (
        SELECT 'BYTES_PER_DAY' AS unit, 1048576 AS div, 'FM999999990.0' AS fmt, ' MiB/day' AS sfx FROM dual
        UNION ALL SELECT 'PCT',         1, 'FM9999990.0',   '%'        FROM dual
        UNION ALL SELECT 'COUNT',       1, 'FM99999999990', NULL       FROM dual
        UNION ALL SELECT 'GIB',         1, 'FM9999990.00',  ' GiB'     FROM dual
        UNION ALL SELECT 'GIB_PER_DAY', 1, 'FM9999990.00',  ' GiB/day' FROM dual
        UNION ALL SELECT 'IO_PER_SEC',  1, 'FM99999999990', ' IO/s'    FROM dual
        UNION ALL SELECT 'MB_PER_SEC',  1, 'FM9999990.0',   ' MB/s'    FROM dual
     ),
     fmt AS (
        SELECT p.*,
               TO_CHAR(p.expected / NVL(u.div, 1), NVL(u.fmt, 'FM9999990.00'))
                 || CASE WHEN u.unit IS NULL THEN ' ' || LOWER(p.unit) ELSE u.sfx END AS expected_txt,
               CASE p.anomaly_kind
                   WHEN 'TBSPC_GROWTH' THEN
                       'Tablespace ' || p.series
                       || CASE WHEN p.anomaly_flag = 'HIGH' AND p.raw_value > 0 THEN ' grew '
                               WHEN p.anomaly_flag = 'HIGH' THEN ' shrank only '
                               WHEN p.raw_value < 0         THEN ' shrank '
                               ELSE ' grew less than usual: ' END
                       || TO_CHAR(ABS(p.raw_value) / 1073741824, 'FM99999990.00') || ' GiB'
                   WHEN 'SERIES_GROWTH' THEN
                       p.series
                       || CASE WHEN p.anomaly_flag = 'HIGH' AND p.raw_value > 0 THEN ' grew '
                               WHEN p.anomaly_flag = 'HIGH' THEN ' shrank only '
                               WHEN p.raw_value < 0         THEN ' shrank '
                               ELSE ' grew less than usual: ' END
                       || TO_CHAR(ABS(p.raw_value), 'FM99999990.00') || ' GiB'
                   WHEN 'CPU_BUSY'   THEN 'Host CPU ' || TO_CHAR(p.value, 'FM990.0') || '% busy'
                   WHEN 'DBCPU_BUSY' THEN 'DB CPU ' || TO_CHAR(p.value, 'FM990.0') || '% of logical CPUs'
                   ELSE p.series || ' at '
                        || TO_CHAR(p.value / NVL(u.div, 1), NVL(u.fmt, 'FM9999990.00'))
                        || CASE WHEN u.unit IS NULL THEN ' ' || LOWER(p.unit) ELSE u.sfx END
               END                                                            AS subject,
               CASE p.baseline_mode
                   WHEN 'TRAILING' THEN 'over the last ' || TO_CHAR(p.mad_window_days, 'FM9990') || ' days'
                   WHEN 'SAME_DOW' THEN 'for that weekday'
                   ELSE 'for ' || p.dy || ' ' || TO_CHAR(p.ts, 'HH24') || ':00'
               END                                                            AS phrase
        FROM   pt p
        LEFT   JOIN ut u ON u.unit = p.unit
     ),
     ev AS (
        SELECT f.dbid, f.con_dbid, f.ts, f.kind, f.series, f.anomaly_kind, f.anomaly_flag,
               f.value, f.expected, f.threshold, f.robust_z AS z,
               CAST(NULL AS NUMBER) AS shift_pct, LOWER(f.unit) AS unit,
               CASE WHEN f.alerting = 'Y' AND f.anomaly_flag = 'HIGH'
                     AND NOT (f.anomaly_kind IN ('TBSPC_GROWTH', 'SERIES_GROWTH') AND f.value <= 0)
                     AND (f.anomaly_kind <> 'SERIES_LEVEL' OR f.robust_z IS NULL
                          OR ABS(f.robust_z) >= f.anom_warn_z_factor * f.mad_k)
                    THEN 'WARN' ELSE 'INFO' END                               AS sev,
               f.subject || ' on '
                 || TO_CHAR(f.ts, CASE f.grain WHEN 'HOUR' THEN 'YYYY-MM-DD HH24:MI' ELSE 'YYYY-MM-DD' END)
                 || ' vs usual ' || f.expected_txt || ' ' || f.phrase
                 || ', robust z ' || NVL(TO_CHAR(f.robust_z, 'FMS999999990.0'), 'off-scale')
                 || CASE WHEN f.pct_vs_expected IS NOT NULL
                         THEN ' (' || TO_CHAR(f.pct_vs_expected, 'FMS999999999990') || '% vs median)' END
                 || CASE WHEN f.kind = 'TBSPC' AND f.pct_vs_avg IS NOT NULL
                         THEN ', ' || TO_CHAR(f.pct_vs_avg, 'FMS999999999990') || '% vs '
                              || TO_CHAR(f.train_days, 'FM9990') || '-day avg rate' END   AS message,
               TRUNC(f.ts) AS obs_day,
               CASE WHEN f.kind = 'TBSPC' THEN f.value END AS rate_bpd,
               f.pct_vs_expected, f.pct_vs_avg,
               f.baseline_mode, f.grain, f.n_hist, f.alerting, f.alert_kind, f.raw_value
        FROM   fmt f
        UNION ALL
        SELECT s.dbid, s.con_dbid, s.last_day - s.recent_days + 1, 'CPU', s.metric,
               'CPU_SHIFT', s.shift_flag,
               s.recent_med, s.base_med, s.threshold_pct, NULL,
               s.shift_pct, LOWER(TRIM(s.unit)),
               CASE s.shift_flag WHEN 'UP' THEN 'WARN' ELSE 'INFO' END,
               s.metric || ' shifted ' || s.shift_flag || ' '
                 || TO_CHAR(s.shift_pct, 'FMS9999990.0') || ' pts: last '
                 || TO_CHAR(s.recent_days, 'FM9999990') || ' days median '
                 || TO_CHAR(s.recent_med, 'FM99999990.0') || '% vs prior '
                 || TO_CHAR(s.base_days, 'FM9999990') || ' days '
                 || TO_CHAR(s.base_med, 'FM99999990.0') || '%',
               s.last_day, NULL,
               CASE WHEN s.base_med > 0 THEN 100 * s.shift_pct / s.base_med END, NULL,
               NULL, 'DAY', s.n_base, 'Y', 'CPU_SHIFT', s.recent_med
        FROM   capa_cpu_shift s
        WHERE  s.shift_flag IN ('UP', 'DOWN')
     )
SELECT e.dbid,
       e.con_dbid,
       NVL(c.db_pdb, TO_CHAR(e.con_dbid))  AS db,
       c.db_name,
       c.con_name,
       e.ts,
       e.kind,
       e.series,
       e.anomaly_kind,
       e.anomaly_flag,
       e.value,
       e.expected,
       e.threshold,
       e.z,
       e.shift_pct,
       e.unit,
       e.sev,
       CASE e.sev WHEN 'CRIT' THEN 1 WHEN 'WARN' THEN 2 ELSE 3 END AS sev_rank,
       e.message,
       e.obs_day,
       e.rate_bpd,
       e.pct_vs_expected,
       e.pct_vs_avg,
       e.baseline_mode,
       e.grain,
       e.n_hist,
       e.alerting,
       e.alert_kind,
       e.raw_value,
       'anom|' || e.dbid || '|' || e.con_dbid || '|' || e.anomaly_kind || '|' || e.series
         || '|' || NVL(e.baseline_mode, '-') || '|'
         || TO_CHAR(CASE WHEN e.anomaly_kind = 'CPU_SHIFT' THEN e.obs_day ELSE e.ts END,
                    'YYYY-MM-DD"T"HH24')                                       AS doc_key
FROM   ev e
LEFT   JOIN capr_container c
  ON   c.dbid = e.dbid AND c.con_dbid = e.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_ANOM_VOLUME -- how much each series alerts under each baseline mode,
-- and the floor that would quiet it. One row per (dbid, con_dbid,
-- alert_kind, series, baseline_mode) with at least one flagged observation
-- that alerts: the mode's bit is set in the family's alert_modes knob and
-- the day lies inside anomaly_report_days of the kind's last day, the test
-- CAPR_ANOMALIES.alerting applies. CAPR_ALERT_VOLUME (ddl/55) adds the
-- alert rows and the other alert kinds; the text report's closing line
-- reads this view, which costs one pass of the anomaly engine and none of
-- the forecast views.
--   scored_days   days of the window with a score: not a gap, a complete
--                 day, n_hist >= min_hist (HOUR_OF_WEEK: at least one such
--                 hour)
--   flagged_days  the scored days that flagged, HIGH or LOW
--   flagged_pct   100 x flagged_days / scored_days
--   episodes      runs of consecutive flagged days of one direction (a
--                 day is HIGH when any of its observations is): the rows
--                 CAPR_ALERTS lists for the series and mode
--   floor_knob    the CAP_CONFIG knob behind CAPA_OBS.thr_floor for the
--                 series' unit and grain (fk below mirrors CAPA_OBS.ufloor),
--                 floor_value its value now. thr_floor = floor_value, times
--                 mad_k for the two cpu_min_mad_pct knobs.
--   max_dev       the largest |value - expected| among the flagged
--                 observations, in floor_knob units (CPU: divided by mad_k)
--   suggested_floor  the smallest multiple of the knob's step
--                 (fk.floor_step) that leaves none of those observations
--                 above its threshold. A flag needs |dev| > mad_k x
--                 GREATEST(mad_sigma, thr_floor / mad_k), and a floor does
--                 not move a baseline, so a threshold floor at or above
--                 every |dev| ends them. CAPA_ANOM's threshold floor is
--                 mad_k x (thr_floor / mad_k), which NUMBER division can
--                 leave a last digit below thr_floor (3 x (100 / 3) reads
--                 99.99...): the first multiple at or above max_dev is
--                 tested with that same arithmetic and the next one taken
--                 when it falls short. The knob is shared by every series
--                 of the unit.
--   mode_knob / mode_bit  the alert_modes knob of the family and the bit of
--                 this mode: clearing it stops the mode alerting for the
--                 whole family.
--   noisy         'Y' when episodes >= noise_episodes, or flagged_pct >=
--                 noise_flag_pct on at least noise_min_days scored days (one
--                 flagged day of one scored is 100%, and says nothing).
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_anom_volume AS
WITH fk AS (
        SELECT 'BYTES_PER_DAY' AS unit, 'DAY' AS grain, 'abs_floor_bytes' AS floor_knob,
               cfg.abs_floor_bytes AS floor_value, 1 AS floor_factor, 1048576 AS floor_step FROM cap_cfg cfg
        UNION ALL SELECT 'PCT',         'DAY',  'cpu_min_mad_pct',      cfg.cpu_min_mad_pct,      cfg.mad_k, 0.1  FROM cap_cfg cfg
        UNION ALL SELECT 'PCT',         'HOUR', 'cpu_min_mad_pct_hour', cfg.cpu_min_mad_pct_hour, cfg.mad_k, 0.1  FROM cap_cfg cfg
        UNION ALL SELECT 'COUNT',       'DAY',  'series_floor_count',   cfg.series_floor_count,   1,         1    FROM cap_cfg cfg
        UNION ALL SELECT 'GIB_PER_DAY', 'DAY',  'series_floor_gib',     cfg.series_floor_gib,     1,         0.01 FROM cap_cfg cfg
        UNION ALL SELECT 'GIB',         'DAY',  'series_floor_gib',     cfg.series_floor_gib,     1,         0.01 FROM cap_cfg cfg
        UNION ALL SELECT 'IO_PER_SEC',  'DAY',  'series_floor_iops',    cfg.series_floor_iops,    1,         1    FROM cap_cfg cfg
        UNION ALL SELECT 'MB_PER_SEC',  'DAY',  'series_floor_mbps',    cfg.series_floor_mbps,    1,         0.1  FROM cap_cfg cfg
     ),
     mk AS (
        SELECT 'TBSPC' AS kind, 'alert_modes_tbspc' AS mode_knob FROM dual
        UNION ALL SELECT 'CPU',    'alert_modes_cpu'    FROM dual
        UNION ALL SELECT 'SERIES', 'alert_modes_series' FROM dual
     ),
     dy AS (
        SELECT a.dbid, a.con_dbid, a.kind, a.alert_kind, a.series, a.baseline_mode, a.mode_bit,
               a.unit, a.grain, TRUNC(a.ts) AS obs_day,
               MAX(CASE WHEN a.anomaly_flag IS NOT NULL THEN 1 ELSE 0 END) AS flagged,
               MIN(a.anomaly_flag)                                         AS dir,
               MAX(CASE WHEN a.anomaly_flag IS NOT NULL THEN ABS(a.dev) END) AS abs_dev
        FROM   capa_anom a
        CROSS  JOIN cap_cfg cfg
        WHERE  a.alerting_mode = 'Y'
          AND  TRUNC(a.ts) > a.kind_last_day - cfg.anomaly_report_days
          AND  a.gap_flag = 'N' AND a.is_complete = 'Y'
          AND  a.n_hist >= a.min_hist
        GROUP  BY a.dbid, a.con_dbid, a.kind, a.alert_kind, a.series, a.baseline_mode, a.mode_bit,
                  a.unit, a.grain, TRUNC(a.ts)
     ),
     -- obs_day minus the running count of flagged days of its direction is
     -- constant along a run of consecutive flagged days of one direction:
     -- with the direction it names the episode.
     ep AS (
        SELECT d.*,
               CASE WHEN d.flagged = 1
                    THEN d.dir || TO_CHAR(d.obs_day - SUM(d.flagged) OVER (PARTITION BY d.dbid, d.con_dbid, d.alert_kind,
                                                                                    d.series, d.baseline_mode, d.dir
                                                                       ORDER BY d.obs_day), 'YYYYMMDD') END AS grp
        FROM   dy d
     ),
     g AS (
        SELECT e.dbid, e.con_dbid, e.kind, e.alert_kind, e.series, e.baseline_mode, e.mode_bit,
               e.unit, e.grain,
               COUNT(*)              AS scored_days,
               SUM(e.flagged)        AS flagged_days,
               COUNT(DISTINCT e.grp) AS episodes,
               MAX(e.abs_dev)        AS abs_dev
        FROM   ep e
        GROUP  BY e.dbid, e.con_dbid, e.kind, e.alert_kind, e.series, e.baseline_mode, e.mode_bit,
                  e.unit, e.grain
        HAVING SUM(e.flagged) > 0
     ),
     s AS (
        SELECT g.*, k.floor_knob, k.floor_value, k.floor_factor, k.floor_step,
               CEIL(g.abs_dev / NULLIF(k.floor_factor, 0) / k.floor_step) * k.floor_step AS s0
        FROM   g
        LEFT   JOIN fk k ON k.unit = g.unit AND k.grain = g.grain
     )
SELECT s.dbid,
       s.con_dbid,
       s.alert_kind,
       s.series,
       s.baseline_mode,
       cfg.anomaly_report_days                                        AS window_days,
       s.scored_days,
       s.flagged_days,
       100 * s.flagged_days / s.scored_days                           AS flagged_pct,
       s.episodes,
       s.abs_dev / NULLIF(s.floor_factor, 0)                          AS max_dev,
       s.floor_knob,
       s.floor_value,
       CASE WHEN s.abs_dev > cfg.mad_k * (s.floor_factor * s.s0 / NULLIF(cfg.mad_k, 0))
            THEN s.s0 + s.floor_step ELSE s.s0 END                    AS suggested_floor,
       m.mode_knob,
       s.mode_bit,
       CASE WHEN s.episodes >= cfg.noise_episodes
              OR (s.scored_days >= cfg.noise_min_days
                  AND 100 * s.flagged_days / s.scored_days >= cfg.noise_flag_pct)
            THEN 'Y' ELSE 'N' END                                     AS noisy
FROM   s
CROSS  JOIN cap_cfg cfg
JOIN   mk m ON m.kind = s.kind;

-- --------------------------------------------------------------------
-- CAPR_FRESHNESS -- one row per dbid: how old its newest AWR snapshot is.
--   newest_snap  MAX(end_interval_time) over CAPV_SNAPSHOT, as a DATE
--   newest_day   TRUNC(newest_snap)
--   age_hours    (SYSDATE - newest_snap) * 24
--   is_stale     'Y' when age_hours >= stale_hours: CAPR_ALERTS raises
--                DATA_STALE for the dbid
-- This is the ONE deliberate SYSDATE in the analytics. Every other
-- staleness test (is_current, stale_days) compares the data with itself, so
-- when AWR stops arriving every series stays "current" and every forecast
-- freezes without a word. Only the clock can see that. The fixtures are
-- anchored to TRUNC(SYSDATE) (their newest snapshot is today 18:00), so they
-- never trip the default. db_name is the root container's name, or the dbid
-- as text.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_freshness AS
SELECT s.dbid,
       NVL(c.db_name, TO_CHAR(s.dbid))                                    AS db_name,
       s.newest_snap,
       TRUNC(s.newest_snap)                                               AS newest_day,
       (SYSDATE - s.newest_snap) * 24                                     AS age_hours,
       cfg.stale_hours,
       CASE WHEN (SYSDATE - s.newest_snap) * 24 >= cfg.stale_hours
            THEN 'Y' ELSE 'N' END                                         AS is_stale
FROM  (SELECT dbid, CAST(MAX(end_interval_time) AS DATE) AS newest_snap
       FROM   capv_snapshot
       GROUP  BY dbid) s
CROSS  JOIN cap_cfg cfg
LEFT   JOIN capr_container c
  ON   c.dbid = s.dbid AND c.con_dbid = s.dbid;

-- --------------------------------------------------------------------
-- CAPR_TARGETS (M24.6) -- one row per CAPV_TARGET row: what is measured,
-- how it is fed, and whether the feed still works.
--   target_name, dbid  the target and one of its DBIDs (repository: dbid
--                  NULL for a registered target no DBID was found for yet)
--   db_name        the AWR database name of the dbid (its root container)
--   feed           LOCAL | LINK (repository) | FIXTURE
--   host_name      AWR host of the dbid's newest instance startup
--   address, db_link, enabled  repository: CAP_TARGET's connect string,
--                  link and switch (set_enabled); elsewhere NULL, NULL, 'Y'
--   n_containers   CAPV_CONTAINER rows of the dbid
--   newest_snap, age_hours, is_stale  CAPR_FRESHNESS of the dbid
--   collected_snap_id  repository: the high-water mark (last snap_id copied)
--   last_ok_at     repository: newest OK / NOTHING collect of the dbid
--   last_error_at, last_error  repository: newest ERROR of the dbid or of
--                  the whole target (a link that failed before any DBID)
--   n_gaps         repository: GAP rows, snapshots purged before copied
--   collect_state  NULL unless feed = 'LINK', as nothing is collected there.
--                  Else DISABLED (enabled = 'N'), FAILING (an error newer than
--                  the last good collect), NEVER (no good collect yet), OK.
--   added_at       repository: when add_target registered the target (last
--                  column); NULL elsewhere
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_targets AS
SELECT t.target_name,
       t.dbid,
       c.db_name,
       t.feed,
       t.host_name,
       t.address,
       t.db_link,
       t.enabled,
       NVL(c.n_containers, 0)                                             AS n_containers,
       f.newest_snap,
       f.age_hours,
       f.is_stale,
       t.collected_snap_id,
       t.last_ok_at,
       t.last_error_at,
       t.last_error,
       t.n_gaps,
       CASE
           WHEN t.feed <> 'LINK'                                       THEN NULL
           WHEN t.enabled = 'N'                                        THEN 'DISABLED'
           WHEN t.last_error_at > NVL(t.last_ok_at, DATE '1900-01-01') THEN 'FAILING'
           WHEN t.last_ok_at IS NULL                                   THEN 'NEVER'
           ELSE 'OK'
       END                                                                AS collect_state,
       t.added_at
FROM   capv_target t
LEFT   JOIN (SELECT dbid,
                    COUNT(*)                                          AS n_containers,
                    MAX(CASE WHEN con_dbid = dbid THEN db_name END)   AS db_name
             FROM   capv_container
             GROUP  BY dbid) c
  ON   c.dbid = t.dbid
LEFT   JOIN capr_freshness f
  ON   f.dbid = t.dbid;

-- --------------------------------------------------------------------
-- CAPR_SEVERITY -- the single home of the forecast-type severities. One row
-- per (kind, dbid, con_dbid, series_key), whether it alerts or not:
--   TBSPC_FULL, TBSPC_NEARFULL     every CAPF_TBSPC_FORECAST row
--   CPU_SAT     the host BUSY_P95 row (BUSY_PCT when cpu_sat_on_p95 = 0)
--   DBCPU_SAT   every DB_CPU_PCT row (per container)
--   CPU_HOT     every host BUSY_P95 row
--   DBCPU_HOT   every DB_CPU_P95 row (per container)
--   SERIES_LIMIT, SERIES_NEARLIMIT every CAPF_SERIES_FORECAST row
-- CAPR_ALERTS raises the rows whose sev is not OK. CAPR_TBSPC_DAYS_TO_FULL,
-- CAPR_CPU_TREND, CAPR_SERIES and CAPR_FIT take their severity from here, so
-- the alerts, the report sections and the point feeds cannot disagree.
-- Anomaly kinds keep the sev CAPR_ANOMALIES computes.
--   fit_kind       TBSPC / CPU / SERIES = CAPR_FIT.kind, so consumers join
--                  on (fit_kind, dbid, con_dbid, series_key)
--   value, unit    the number judged: days_to_full, pct_used, days_to_sat,
--                  recent_p95_med, days_to_limit or pct_of_limit (for
--                  SERIES_NEARLIMIT the larger of the fleet pct_of_limit and
--                  the worst RAC instance's worst_inst_pct, and the message
--                  names the instance when it is the one over the line)
--   direction      LE (a countdown: alert when value <= threshold) or GE (a
--                  level: alert when value >= threshold)
--   warn_threshold, crit_threshold  the effective thresholds. A tablespace
--                  uses its CAP_TBSPC_OVERRIDE columns where set (thr_source
--                  OVERRIDE), else the knobs (CONFIG). The HOT kinds have no
--                  CRIT level.
--   threshold      crit_threshold on a CRIT row, else warn_threshold (the
--                  CAPR_ALERTS.threshold contract); alarm_threshold is always
--                  warn_threshold
--   raw_sev        CRIT / WARN / OK from the thresholds alone
--   gated_by       why the row raises nothing although it might; first match:
--                    NOT CURRENT       is_current = 'N' (dropped tablespace,
--                                      retired container), on every row
--                    QUALITY CYCLIC    a CYCLIC tablespace whose peak line
--                                      stays outside the warn window
--                    LIMIT BELOW USED  a would-be TBSPC_FULL whose ceiling is
--                                      already under the usage
--                                      (TBSPC_NEARFULL pages it instead)
--                    QUALITY <grade>   a would-be TBSPC_FULL, CPU_SAT,
--                                      DBCPU_SAT or SERIES_LIMIT on a fit
--                                      that is not OK
--                  The level kinds (NEARFULL, NEARLIMIT, HOT) gate on
--                  currency only: full now is full at any fit quality (M7.1).
--   gate           gated_by in the short form the reports print: stale,
--                  cyclic, lim<used, low-q, short
--   sev, sev_rank  raw_sev and its rank, or OK / 3 when gated_by is set
--   sev_reason     the comparison behind raw_sev, e.g.
--                  'days_to_full 17 <= dtf_crit 30'
--   message        the CAPR_ALERTS message, NULL when sev = OK
-- A CYCLIC tablespace is judged on its peak line: TBSPC_FULL fires when the
-- peak line reaches the limit inside the warn window, and its message names
-- the cycle. Each CAPF_ view is read once: a small kind list is joined to
-- its rows instead of one UNION branch per kind.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_severity AS
WITH src AS (
        -- ---- tablespaces: TBSPC_FULL + TBSPC_NEARFULL ----
        SELECT g.kind, 'TBSPC' AS fit_kind,
               f.dbid, f.con_dbid, f.tablespace_name AS series_key, f.last_day AS day_dt,
               f.quality, f.is_current, f.limit_below_used,
               CASE g.kind WHEN 'TBSPC_FULL' THEN f.days_to_full ELSE f.pct_used END   AS value,
               CASE g.kind WHEN 'TBSPC_FULL' THEN 'DAYS' ELSE 'PCT' END               AS unit,
               CASE g.kind WHEN 'TBSPC_FULL' THEN 'days_to_full' ELSE 'pct_used' END  AS value_name,
               CASE g.kind WHEN 'TBSPC_FULL' THEN NVL(f.ovr_dtf_warn, cfg.dtf_warn)
                           ELSE NVL(f.ovr_nearfull_warn_pct, cfg.nearfull_warn_pct) END AS warn_threshold,
               CASE g.kind WHEN 'TBSPC_FULL' THEN NVL(f.ovr_dtf_crit, cfg.dtf_crit)
                           ELSE NVL(f.ovr_nearfull_crit_pct, cfg.nearfull_crit_pct) END AS crit_threshold,
               CASE g.kind WHEN 'TBSPC_FULL' THEN 'dtf_warn' ELSE 'nearfull_warn_pct' END AS warn_name,
               CASE g.kind WHEN 'TBSPC_FULL' THEN 'dtf_crit' ELSE 'nearfull_crit_pct' END AS crit_name,
               CASE WHEN g.kind = 'TBSPC_FULL'
                     AND COALESCE(f.ovr_dtf_warn, f.ovr_dtf_crit) IS NOT NULL               THEN 'OVERRIDE'
                    WHEN g.kind = 'TBSPC_NEARFULL'
                     AND COALESCE(f.ovr_nearfull_warn_pct, f.ovr_nearfull_crit_pct) IS NOT NULL THEN 'OVERRIDE'
                    ELSE 'CONFIG' END                                                 AS thr_source,
               CASE g.kind WHEN 'TBSPC_FULL' THEN 'Y' ELSE 'N' END                    AS quality_gated,
               CASE WHEN g.kind = 'TBSPC_NEARFULL' THEN
                        'Tablespace ' || f.tablespace_name || ' is '
                        || TO_CHAR(f.pct_used, 'FM990.0') || '% full now ('
                        || TO_CHAR(f.cur_used / 1073741824, 'FM99999990.00') || ' of '
                        || TO_CHAR(f.limit_bytes / 1073741824, 'FM99999990.00')
                        || ' GiB; forecast quality ' || f.quality || ')'
                    WHEN f.quality = 'CYCLIC' THEN
                        'Tablespace ' || f.tablespace_name || ' fills and purges every '
                        || TO_CHAR(f.cycle_days, 'FM9990') || ' days; its peaks grow '
                        || TO_CHAR(f.peak_slope_bpd * f.cycle_days / 1073741824, 'FM99999990.00')
                        || ' GiB per cycle and the peak reaches the limit in '
                        || TO_CHAR(f.days_to_full, 'FM9999990') || ' days (last peak '
                        || TO_CHAR(ROUND(100 * f.last_peak_bytes / NULLIF(f.limit_bytes, 0), 1), 'FM990.0')
                        || '% of the limit)'
                    ELSE
                        'Tablespace ' || f.tablespace_name || ' forecast full in '
                        || TO_CHAR(f.days_to_full, 'FM9999990') || ' days ('
                        || TO_CHAR(f.pct_used, 'FM990.0') || '% used, '
                        || TO_CHAR(f.slope_bpd / 1048576, 'FM99999990.0') || ' MiB/day)'
               END                                                                    AS message
        FROM   capf_tbspc_forecast f
        CROSS  JOIN cap_cfg cfg
        CROSS  JOIN (SELECT 'TBSPC_FULL' AS kind FROM dual
                     UNION ALL SELECT 'TBSPC_NEARFULL' FROM dual) g
        UNION ALL
        -- ---- CPU: each metric joined to the kinds it drives ----
        SELECT g.kind, 'CPU',
               t.dbid, t.con_dbid, t.metric, t.last_day,
               t.quality, t.is_current, 'N',
               CASE g.sat WHEN 1 THEN t.days_to_sat ELSE t.recent_p95_med END,
               CASE g.sat WHEN 1 THEN 'DAYS' ELSE 'PCT' END,
               CASE g.sat WHEN 1 THEN 'days_to_sat' ELSE 'recent_p95_med' END,
               CASE g.sat WHEN 1 THEN cfg.dtf_warn ELSE cfg.cpu_sat_pct END,
               CASE g.sat WHEN 1 THEN cfg.dtf_crit END,
               CASE g.sat WHEN 1 THEN 'dtf_warn' ELSE 'cpu_sat_pct' END,
               CASE g.sat WHEN 1 THEN 'dtf_crit' END,
               'CONFIG',
               CASE g.sat WHEN 1 THEN 'Y' ELSE 'N' END,
               CASE g.kind
                   WHEN 'CPU_SAT' THEN
                       'Host CPU ' || CASE t.metric WHEN 'BUSY_P95' THEN '(busy-hour p95) ' ELSE '(daily avg) ' END
                       || 'forecast to reach ' || TO_CHAR(cfg.cpu_sat_pct, 'FM990')
                       || '% busy in ' || TO_CHAR(t.days_to_sat, 'FM9999990')
                       || ' days (now ' || TO_CHAR(t.cur_val, 'FM990.0') || '% busy)'
                   WHEN 'DBCPU_SAT' THEN
                       'DB CPU forecast to reach ' || TO_CHAR(cfg.cpu_sat_pct, 'FM990')
                       || '% of logical CPUs in ' || TO_CHAR(t.days_to_sat, 'FM9999990')
                       || ' days (now ' || TO_CHAR(t.cur_val, 'FM990.0') || '%)'
                   WHEN 'CPU_HOT' THEN
                       'Host CPU busy-hour p95 has been at ' || TO_CHAR(t.recent_p95_med, 'FM990.0')
                       || '% (median of the last ' || TO_CHAR(cfg.shift_days, 'FM9990')
                       || ' complete days) vs the saturation line ' || TO_CHAR(cfg.cpu_sat_pct, 'FM990') || '%'
                   ELSE
                       'DB CPU busy-hour p95 has been at ' || TO_CHAR(t.recent_p95_med, 'FM990.0')
                       || '% of logical CPUs (median of the last ' || TO_CHAR(cfg.shift_days, 'FM9990')
                       || ' complete days) vs the saturation line ' || TO_CHAR(cfg.cpu_sat_pct, 'FM990') || '%'
               END
        FROM   capf_cpu_trend t
        CROSS  JOIN cap_cfg cfg
        -- which host-busy trend drives CPU_SAT (M10.1): the p95 of the day's
        -- snapshot intervals (default) or the daily average
        JOIN  (SELECT 'CPU_SAT' AS kind,
                      CASE WHEN c.cpu_sat_on_p95 = 0 THEN 'BUSY_PCT' ELSE 'BUSY_P95' END AS metric,
                      1 AS sat
               FROM   cap_cfg c
               UNION ALL SELECT 'DBCPU_SAT', 'DB_CPU_PCT', 1 FROM dual
               UNION ALL SELECT 'CPU_HOT',   'BUSY_P95',   0 FROM dual
               UNION ALL SELECT 'DBCPU_HOT', 'DB_CPU_P95', 0 FROM dual) g
          ON   g.metric = t.metric
        UNION ALL
        -- ---- M11 series: SERIES_LIMIT + SERIES_NEARLIMIT. REDO_GB_DAY has
        -- no ceiling, so both values are NULL and it never alerts. ----
        SELECT g.kind, 'SERIES',
               s.dbid, s.con_dbid, s.series, s.last_day,
               s.quality, s.is_current, 'N',
               -- SERIES_NEARLIMIT judges the worse of the fleet percent and the
               -- worst instance's percent of its own limit (RAC: PROCESSES /
               -- SESSIONS sum across instances, which hides one full node).
               CASE g.kind WHEN 'SERIES_LIMIT' THEN s.days_to_limit
                           WHEN 'SERIES_NEARLIMIT' THEN
                                CASE WHEN s.worst_inst_pct IS NULL THEN s.pct_of_limit
                                     ELSE GREATEST(NVL(s.pct_of_limit, 0), s.worst_inst_pct) END
               END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN 'DAYS' ELSE 'PCT' END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN 'days_to_limit'
                           WHEN 'SERIES_NEARLIMIT' THEN
                                CASE WHEN s.worst_inst_pct > NVL(s.pct_of_limit, -1)
                                     THEN 'worst_inst_pct' ELSE 'pct_of_limit' END
               END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN cfg.dtf_warn ELSE cfg.nearfull_warn_pct END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN cfg.dtf_crit ELSE cfg.nearfull_crit_pct END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN 'dtf_warn' ELSE 'nearfull_warn_pct' END,
               CASE g.kind WHEN 'SERIES_LIMIT' THEN 'dtf_crit' ELSE 'nearfull_crit_pct' END,
               'CONFIG',
               CASE g.kind WHEN 'SERIES_LIMIT' THEN 'Y' ELSE 'N' END,
               CASE g.kind
                   WHEN 'SERIES_LIMIT' THEN
                       s.series || ' forecast to reach ' || TO_CHAR(cfg.series_sat_pct, 'FM990')
                       || '% of its limit (' || RTRIM(TO_CHAR(s.cur_limit, 'FM99999999990.99'), '.')
                       || ' ' || s.unit || ') in ' || TO_CHAR(s.days_to_limit, 'FM9999990')
                       || ' days (now ' || RTRIM(TO_CHAR(s.cur_val, 'FM99999999990.99'), '.')
                       || ', ' || TO_CHAR(s.pct_of_limit, 'FM990.0') || '% of limit)'
                   WHEN 'SERIES_NEARLIMIT' THEN
                       CASE WHEN s.worst_inst_pct > NVL(s.pct_of_limit, -1) THEN
                           s.series || ' peaked at ' || TO_CHAR(s.worst_inst_pct, 'FM990.0')
                           || '% of its limit on instance ' || TO_CHAR(s.worst_inst, 'FM9990')
                           || ' (database now '
                           || NVL(TO_CHAR(s.pct_of_limit, 'FM990.0'), 'n/a')
                           || '%, ' || RTRIM(TO_CHAR(s.cur_val, 'FM99999999990.99'), '.')
                           || ' of ' || NVL(RTRIM(TO_CHAR(s.cur_limit, 'FM99999999990.99'), '.'), 'n/a')
                           || ' ' || s.unit || '; forecast quality ' || s.quality || ')'
                       ELSE
                       s.series || ' is at ' || TO_CHAR(s.pct_of_limit, 'FM990.0')
                       || '% of its limit now (' || RTRIM(TO_CHAR(s.cur_val, 'FM99999999990.99'), '.')
                       || ' of ' || RTRIM(TO_CHAR(s.cur_limit, 'FM99999999990.99'), '.') || ' ' || s.unit
                       || '; forecast quality ' || s.quality || ')'
                       END
               END
        FROM   capf_series_forecast s
        CROSS  JOIN cap_cfg cfg
        CROSS  JOIN (SELECT 'SERIES_LIMIT' AS kind FROM dual
                     UNION ALL SELECT 'SERIES_NEARLIMIT' FROM dual) g
     ),
     judged AS (
        SELECT s.*,
               CASE s.unit WHEN 'DAYS' THEN 'LE' ELSE 'GE' END AS direction,
               CASE WHEN s.value IS NULL                                         THEN 'OK'
                    WHEN s.unit = 'DAYS' AND s.value <= s.crit_threshold         THEN 'CRIT'
                    WHEN s.unit = 'DAYS' AND s.value <= s.warn_threshold         THEN 'WARN'
                    WHEN s.unit = 'PCT'  AND s.value >= s.crit_threshold         THEN 'CRIT'
                    WHEN s.unit = 'PCT'  AND s.value >= s.warn_threshold         THEN 'WARN'
                    ELSE 'OK'
               END AS raw_sev
        FROM   src s
     ),
     gated AS (
        SELECT j.*,
               CASE WHEN j.is_current = 'N' THEN 'NOT CURRENT'
                    WHEN j.kind = 'TBSPC_FULL' AND j.quality = 'CYCLIC' AND j.raw_sev = 'OK'
                         THEN 'QUALITY CYCLIC'
                    WHEN j.raw_sev <> 'OK' AND j.kind = 'TBSPC_FULL' AND j.limit_below_used = 'Y'
                         THEN 'LIMIT BELOW USED'
                    WHEN j.raw_sev <> 'OK' AND j.quality_gated = 'Y' AND j.quality NOT IN ('OK', 'CYCLIC')
                         THEN 'QUALITY ' || j.quality
               END AS gated_by
        FROM   judged j
     )
SELECT g.kind,
       g.fit_kind,
       g.dbid,
       g.con_dbid,
       g.series_key,
       g.day_dt,
       g.value,
       g.unit,
       g.direction,
       g.warn_threshold,
       g.crit_threshold,
       g.thr_source,
       CASE WHEN g.raw_sev = 'CRIT' THEN g.crit_threshold ELSE g.warn_threshold END AS threshold,
       g.warn_threshold                                                         AS alarm_threshold,
       g.raw_sev,
       CASE WHEN g.gated_by IS NULL THEN g.raw_sev ELSE 'OK' END                AS sev,
       CASE WHEN g.gated_by IS NULL THEN DECODE(g.raw_sev, 'CRIT', 1, 'WARN', 2, 3)
            ELSE 3 END                                                          AS sev_rank,
       g.gated_by,
       CASE g.gated_by
           WHEN 'NOT CURRENT'                  THEN 'stale'
           WHEN 'QUALITY CYCLIC'               THEN 'cyclic'
           WHEN 'LIMIT BELOW USED'             THEN 'lim<used'
           WHEN 'QUALITY LOW_CONFIDENCE'       THEN 'low-q'
           WHEN 'QUALITY INSUFFICIENT_HISTORY' THEN 'short'
           ELSE LOWER(REPLACE(g.gated_by, 'QUALITY '))
       END                                                                      AS gate,
       CASE WHEN g.value IS NULL THEN g.value_name || ' n/a'
            ELSE g.value_name || ' '
                 || RTRIM(TO_CHAR(ROUND(g.value, 1), 'FM99999999990.9'), '.') || ' '
                 || CASE g.raw_sev
                        WHEN 'CRIT' THEN CASE g.unit WHEN 'DAYS' THEN '<= ' ELSE '>= ' END
                                         || g.crit_name || ' '
                                         || RTRIM(TO_CHAR(g.crit_threshold, 'FM99999999990.99'), '.')
                        WHEN 'WARN' THEN CASE g.unit WHEN 'DAYS' THEN '<= ' ELSE '>= ' END
                                         || g.warn_name || ' '
                                         || RTRIM(TO_CHAR(g.warn_threshold, 'FM99999999990.99'), '.')
                        ELSE CASE g.unit WHEN 'DAYS' THEN '> ' ELSE '< ' END
                             || g.warn_name || ' '
                             || RTRIM(TO_CHAR(g.warn_threshold, 'FM99999999990.99'), '.')
                    END
       END
       || CASE WHEN g.thr_source = 'OVERRIDE' THEN ' (override)' END            AS sev_reason,
       g.quality,
       g.is_current,
       CASE WHEN g.gated_by IS NULL AND g.raw_sev <> 'OK' THEN g.message END    AS message
FROM   gated g;

-- ====================================================================
-- M8.2 -- one CAPR_ view per report section, so report/report.sql (via
-- report/sections/*.sql) and report/report_html.sql only FORMAT: every
-- derived number, display label, severity marker and unit conversion is
-- computed HERE, once, and both drivers read the same rows. That removes
-- the duplicated-SQL drift risk between the text and HTML reports.
--
-- Conventions shared by all of them:
--   * db_pdb is already resolved through CAPR_CONTAINER (raw con_dbid as
--     the fallback), so no driver ever repeats that LEFT JOIN.
--   * Severity markers come from CAPR_SEVERITY, the rows CAPR_ALERTS raises,
--     upper case (CRIT / WARN / OK).
--   * Ranking views expose rank_* (ROW_NUMBER) so a driver applies its
--     top_n with a plain WHERE instead of its own ORDER BY + FETCH FIRST.
--   * Anomaly views expose days_ago (max collected day minus the row's
--     day), so the reports' anomaly_days window is a plain WHERE too.
--   * Sections whose numbers need Tier 2 (CAPF_COMPARE / CAPF_BACKTEST,
--     created in ddl/50_ml.sql AFTER this file) live in
--     ddl/55_report_views_ml.sql instead.
-- ====================================================================

-- --------------------------------------------------------------------
-- CAPR_TBSPC_DAYS_TO_FULL -- report section 1 (both halves).
--   1a "by days-to-full"  : WHERE (days_to_full IS NOT NULL OR quality = 'CYCLIC')
--                             AND rank_dtf <= top_n  ORDER BY rank_dtf
--   1b "near-full now"    : WHERE pct_used IS NOT NULL
--                             AND rank_nearfull <= top_n  ORDER BY rank_nearfull
-- sev_dtf / sev_nearfull are CAPR_SEVERITY's TBSPC_FULL / TBSPC_NEARFULL
-- sev, i.e. exactly what CAPR_ALERTS raises: sev_dtf is OK on a fit that is
-- not OK, on a stale row and on a CYCLIC row whose peak line stays outside
-- the window, and gated_by / gate say which (gate is CAPR_SEVERITY's short
-- form, the one section 1a prints). sev_nearfull is
-- independent of fit quality (M7.1). eff_* are the thresholds applied (the
-- CAP_TBSPC_OVERRIDE columns where set, else the knobs).
-- Both ranks count per database (PARTITION BY dbid), never across targets.
-- rank_dtf: rows with a days_to_full first (soonest first), then the CYCLIC
-- rows without one, then the rest, so a CYCLIC row still obeys top_n.
-- GiB / MiB-per-day conversions are numeric columns (not strings) so a
-- consumer can still compare and threshold them.
-- limit_below_used / is_current pass straight through from
-- CAPF_TBSPC_FORECAST ('Y'/'N'); nothing here filters on them. So do the
-- CYCLIC columns (cycle_n always, the rest only on CYCLIC rows), with the
-- peak in GiB and the peak slope in MiB/day like cur_gb / slope_mb. And the
-- sizing ask: need_gib_30 / _90 / _180 (GiB to add so the worst case stays
-- under the ceiling through +h) and add_by_day (the worst-case fill date).
-- Last: restart_reason / restart_day, as on CAPF_TBSPC_FORECAST.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_tbspc_days_to_full AS
SELECT f.dbid,
       f.con_dbid,
       NVL(c.db_pdb, TO_CHAR(f.con_dbid))  AS db_pdb,
       f.tablespace_name,
       f.pct_used,
       f.cur_used    / 1024 / 1024 / 1024  AS cur_gb,
       f.limit_bytes / 1024 / 1024 / 1024  AS limit_gb,
       f.limit_source,
       f.slope_bpd   / 1024 / 1024         AS slope_mb,
       f.days_to_full,
       f.days_to_full_lo                   AS dtf_worst,
       f.days_to_full_hi                   AS dtf_best,
       NVL(s.sev_dtf, 'OK')                AS sev_dtf,
       NVL(s.sev_nearfull, 'OK')           AS sev_nearfull,
       f.quality,
       f.r2,
       f.accel_ratio                       AS accel,
       ROW_NUMBER() OVER (PARTITION BY f.dbid
                          ORDER BY CASE WHEN f.days_to_full IS NOT NULL THEN 0
                                        WHEN f.quality = 'CYCLIC'      THEN 1
                                        ELSE 2 END,
                                   f.days_to_full,
                                   f.con_dbid, f.tablespace_name)  AS rank_dtf,
       ROW_NUMBER() OVER (PARTITION BY f.dbid
                          ORDER BY f.pct_used DESC NULLS LAST,
                                   f.con_dbid, f.tablespace_name)  AS rank_nearfull,
       f.limit_below_used,
       f.is_current,
       f.cycle_n,
       f.cycle_days,
       f.cycle_peak_bytes / 1024 / 1024 / 1024 AS cycle_peak_gb,
       f.cycle_peak_pct,
       f.peak_slope_bpd   / 1024 / 1024        AS peak_slope_mb,
       f.need_gib_30,
       f.need_gib_90,
       f.need_gib_180,
       f.add_by_day,
       s.gated_by,
       s.gate,
       s.nearfull_gated_by,
       s.eff_dtf_warn,
       s.eff_dtf_crit,
       s.eff_nearfull_warn_pct,
       s.eff_nearfull_crit_pct,
       f.restart_reason,
       f.restart_day
FROM   capf_tbspc_forecast f
LEFT   JOIN (SELECT dbid, con_dbid, series_key,
                    MAX(CASE WHEN kind = 'TBSPC_FULL'     THEN sev            END) AS sev_dtf,
                    MAX(CASE WHEN kind = 'TBSPC_NEARFULL' THEN sev            END) AS sev_nearfull,
                    MAX(CASE WHEN kind = 'TBSPC_FULL'     THEN gated_by       END) AS gated_by,
                    MAX(CASE WHEN kind = 'TBSPC_FULL'     THEN gate           END) AS gate,
                    MAX(CASE WHEN kind = 'TBSPC_NEARFULL' THEN gated_by       END) AS nearfull_gated_by,
                    MAX(CASE WHEN kind = 'TBSPC_FULL'     THEN warn_threshold END) AS eff_dtf_warn,
                    MAX(CASE WHEN kind = 'TBSPC_FULL'     THEN crit_threshold END) AS eff_dtf_crit,
                    MAX(CASE WHEN kind = 'TBSPC_NEARFULL' THEN warn_threshold END) AS eff_nearfull_warn_pct,
                    MAX(CASE WHEN kind = 'TBSPC_NEARFULL' THEN crit_threshold END) AS eff_nearfull_crit_pct
             FROM   capr_severity
             WHERE  fit_kind = 'TBSPC'
             GROUP  BY dbid, con_dbid, series_key) s
  ON   s.dbid = f.dbid AND s.con_dbid = f.con_dbid AND s.series_key = f.tablespace_name
LEFT   JOIN capr_container c
  ON   c.dbid = f.dbid AND c.con_dbid = f.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_TBSPC_ANOMALIES -- report section 3. Every FLAGGED (day, baseline
-- mode) of a tablespace (no window applied here); a driver bounds it with
-- WHERE days_ago < anomaly_days and orders a day's verdicts by mode_rank.
-- days_ago is measured from the database's newest CAPD_TBSPC_DAILY day, so
-- "last N days" means its last N collected days.
-- day_str is the pre-formatted YYYY-MM-DD the reports print; day_dt stays
-- a DATE for consumers that want to compare it. thr_mb is the allowed
-- deviation (mad_k * eff_sigma), z = dev / eff_sigma.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_tbspc_anomalies AS
SELECT a.dbid,
       a.con_dbid,
       NVL(c.db_pdb, TO_CHAR(a.con_dbid))      AS db_pdb,
       a.series                                AS tablespace_name,
       a.ts                                    AS day_dt,
       TO_CHAR(a.ts, 'YYYY-MM-DD')             AS day_str,
       (SELECT MAX(d.day_dt) FROM capd_tbspc_daily d WHERE d.dbid = a.dbid) - a.ts AS days_ago,
       a.day_gap                               AS gap,
       a.raw_value / 1048576                   AS delta_mb,
       a.value     / 1048576                   AS rate_mb,
       a.expected  / 1048576                   AS med_mb,
       a.threshold / 1048576                   AS thr_mb,
       a.robust_z                              AS z,
       a.avg_value / 1048576                   AS avg_mb,
       a.avg_days,
       a.pct_vs_expected                       AS pct_vs_med,
       a.pct_vs_avg,
       a.anomaly_flag,
       a.baseline_mode,
       DECODE(a.baseline_mode, 'TRAILING', 'TRL', 'DOW')  AS mode_short,
       DECODE(a.baseline_mode, 'TRAILING', 1, 2)          AS mode_rank,
       a.n_hist
FROM   capa_anom a
LEFT   JOIN capr_container c
  ON   c.dbid = a.dbid AND c.con_dbid = a.con_dbid
WHERE  a.kind = 'TBSPC'
  AND  a.anomaly_flag IS NOT NULL;

-- --------------------------------------------------------------------
-- CAPR_CPU_TREND -- report section 4. One row per (container, metric):
-- BUSY_PCT / BUSY_P95 / BUSY_PEAK / DB_CPU_SEC / DB_CPU_PCT / DB_CPU_P95.
-- sat_worst / sat_best are the M9.1 days-to-saturation range (lo = worst
-- case / soonest; hi NULL = might never saturate). slope_sig, deseasoned,
-- anchor_value, recent_p95_med and hot_now pass straight through from
-- CAPF_CPU_TREND (recent_p95_med / hot_now on BUSY_P95 and DB_CPU_P95 only).
-- sev is the worst CAPR_SEVERITY sev of the metric (CPU_SAT / DBCPU_SAT /
-- CPU_HOT / DBCPU_HOT), OK on a metric no kind judges; gated_by / gate (the
-- short form) is the gate that held one of its kinds back.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_cpu_trend AS
SELECT t.dbid,
       t.con_dbid,
       NVL(c.db_pdb, TO_CHAR(t.con_dbid))  AS db_pdb,
       t.metric,
       t.last_day,
       t.train_n,
       t.cur_val,
       t.slope_per_day,
       t.r2,
       t.days_to_sat,
       t.days_to_sat_lo                    AS sat_worst,
       t.days_to_sat_hi                    AS sat_best,
       t.quality,
       t.is_current,
       t.slope_sig,
       t.deseasoned,
       t.anchor_value,
       t.recent_p95_med,
       t.hot_now,
       NVL(s.sev, 'OK')                    AS sev,
       s.gated_by,
       s.gate
FROM   capf_cpu_trend t
LEFT   JOIN (SELECT dbid, con_dbid, series_key,
                    DECODE(MIN(sev_rank), 1, 'CRIT', 2, 'WARN', 'OK') AS sev,
                    MAX(gated_by)                                    AS gated_by,
                    MAX(gate)                                        AS gate
             FROM   capr_severity
             WHERE  fit_kind = 'CPU'
             GROUP  BY dbid, con_dbid, series_key) s
  ON   s.dbid = t.dbid AND s.con_dbid = t.con_dbid AND s.series_key = t.metric
LEFT   JOIN capr_container c
  ON   c.dbid = t.dbid AND c.con_dbid = t.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_CPU_ANOMALIES -- report section 5. Every flagged CPU point: host
-- BUSY_PCT and per-container DB_CPU_PCT, at day grain (TRAILING, SAME_DOW)
-- and hour grain (HOUR_OF_WEEK). Key (dbid, con_dbid, metric,
-- baseline_mode, ts). day_dt = TRUNC(ts); ts_str is 'YYYY-MM-DD' for a day
-- row and 'YYYY-MM-DD Dy HH24:MI' (NLS-proof weekday) for an hour row.
-- days_ago is measured from the last collected CPU day. threshold_pct is
-- the allowed deviation in points.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_cpu_anomalies AS
SELECT a.dbid,
       a.con_dbid,
       NVL(c.db_pdb, TO_CHAR(a.con_dbid))    AS db_pdb,
       TRUNC(a.ts)                           AS day_dt,
       TO_CHAR(a.ts, 'YYYY-MM-DD')           AS day_str,
       a.kind_last_day - TRUNC(a.ts)         AS days_ago,
       a.value                               AS value_pct,
       a.expected                            AS median_pct,
       a.threshold                           AS threshold_pct,
       a.robust_z                            AS z,
       a.pct_vs_expected                     AS pct_vs_med,
       a.anomaly_flag,
       a.series                              AS metric,
       a.baseline_mode,
       DECODE(a.baseline_mode, 'TRAILING', 'TRL', 'SAME_DOW', 'DOW', 'HOW') AS mode_short,
       DECODE(a.baseline_mode, 'TRAILING', 1, 'SAME_DOW', 2, 3)             AS mode_rank,
       a.grain,
       a.ts,
       CASE a.grain
           WHEN 'HOUR' THEN TO_CHAR(a.ts, 'YYYY-MM-DD') || ' '
                            || DECODE(a.dow, 0, 'Mon', 1, 'Tue', 2, 'Wed', 3, 'Thu',
                                             4, 'Fri', 5, 'Sat', 'Sun')
                            || ' ' || TO_CHAR(a.ts, 'HH24:MI')
           ELSE TO_CHAR(a.ts, 'YYYY-MM-DD')
       END                                   AS ts_str,
       a.n_hist
FROM   capa_anom a
LEFT   JOIN capr_container c
  ON   c.dbid = a.dbid AND c.con_dbid = a.con_dbid
WHERE  a.kind = 'CPU'
  AND  a.anomaly_flag IS NOT NULL;

-- --------------------------------------------------------------------
-- CAPR_CPU_SHIFTS -- report section 5's second block (M10.3). Flagged rows
-- only (shift_flag IS NOT NULL), db_pdb resolved, and the window sizes and
-- both medians carried through so the section can print the whole claim on
-- one line without re-reading CAP_CONFIG. Ordered by the biggest absolute
-- move first via rank_shift (per database), so a driver bounds it with a
-- plain WHERE.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_cpu_shifts AS
SELECT s.dbid,
       s.con_dbid,
       NVL(c.db_pdb, TO_CHAR(s.con_dbid))    AS db_pdb,
       s.metric,
       s.last_day,
       TO_CHAR(s.last_day, 'YYYY-MM-DD')     AS day_str,
       s.recent_days,
       s.base_days,
       s.recent_med,
       s.base_med,
       s.shift_pct,
       s.base_mad_sigma,
       s.n_recent,
       s.n_base,
       s.n_above,
       s.n_below,
       s.threshold_pct,
       s.shift_flag,
       CASE WHEN s.shift_flag = 'UP' THEN 'WARN' ELSE 'INFO' END AS sev,
       ROW_NUMBER() OVER (PARTITION BY s.dbid
                          ORDER BY ABS(s.shift_pct) DESC NULLS LAST,
                                   s.con_dbid, s.metric)         AS rank_shift
FROM   capa_cpu_shift s
LEFT   JOIN capr_container c
  ON   c.dbid = s.dbid AND c.con_dbid = s.con_dbid
WHERE  s.shift_flag IS NOT NULL;

-- --------------------------------------------------------------------
-- CAPR_SERIES (M11) -- report section 7: the fixed-ceiling series
-- (PROCESSES / SESSIONS / REDO_GB_DAY / DB_SIZE_GB / ASM_DG:+<group> /
-- TEMP_PEAK:<ts> / UNDO_PEAK:<ts>), one row per (container, series). Same contract as the other CAPR_ views: db_pdb is
-- already resolved, every severity marker is computed here, and rank_series
-- (per database) lets a driver bound the list with a plain WHERE.
--   sev is the worse of the series' CAPR_SEVERITY SERIES_LIMIT and
--   SERIES_NEARLIMIT sev (the two alerts, collapsed into one column for
--   display); gated_by is the gate that held one of them back.
--   limit_worst / limit_best are the M9.1 days-to-limit range (lo = worst
--   case / soonest; best empty = might never get there).
-- Series with no ceiling (REDO_GB_DAY) simply carry NULL limit columns and
-- an OK severity: they are a trend, not a countdown. REDO_GB_DAY rows pass
-- fra_size_gb / fra_days_at_cur through (the days of redo the FRA holds at
-- today's rate), NULL on every other series.
-- worst_inst_pct / worst_inst (PROCESSES / SESSIONS, RAC) pass through from
-- CAPF_SERIES_FORECAST: the highest per-instance percent of its own limit
-- and that instance. pct_of_limit stays the summed fleet figure, and
-- SERIES_NEARLIMIT (hence sev) judges the larger of the two.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_series AS
SELECT s.dbid,
       s.con_dbid,
       NVL(c.db_pdb, TO_CHAR(s.con_dbid))  AS db_pdb,
       s.series,
       s.unit,
       s.last_day,
       s.train_n,
       s.cur_val,
       s.cur_limit,
       s.pct_of_limit,
       s.sat_value,
       s.slope_per_day,
       s.r2,
       s.proj_30,
       s.proj_90,
       s.days_to_limit,
       s.days_to_limit_lo                  AS limit_worst,
       s.days_to_limit_hi                  AS limit_best,
       NVL(v.sev, 'OK')                    AS sev,
       s.quality,
       -- Most urgent first: soonest days_to_limit, then fullest, then name.
       ROW_NUMBER() OVER (PARTITION BY s.dbid
                          ORDER BY s.days_to_limit NULLS LAST,
                                   s.pct_of_limit DESC NULLS LAST,
                                   s.con_dbid, s.series) AS rank_series,
       s.is_current,
       s.fra_size_gb,
       s.fra_days_at_cur,
       v.gated_by,
       s.worst_inst_pct,
       s.worst_inst
FROM   capf_series_forecast s
LEFT   JOIN (SELECT dbid, con_dbid, series_key,
                    DECODE(MIN(sev_rank), 1, 'CRIT', 2, 'WARN', 'OK') AS sev,
                    MAX(gated_by)                                    AS gated_by
             FROM   capr_severity
             WHERE  fit_kind = 'SERIES'
             GROUP  BY dbid, con_dbid, series_key) v
  ON   v.dbid = s.dbid AND v.con_dbid = s.con_dbid AND v.series_key = s.series
LEFT   JOIN capr_container c
  ON   c.dbid = s.dbid AND c.con_dbid = s.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_SERIES_ANOMALIES (M15) -- report section 7b: every flagged (day,
-- baseline mode) of an M11 series. PROCESSES / SESSIONS / REDO_GB_DAY /
-- PGA_ALLOC_GB are scored on their level, DB_SIZE_GB on its daily growth
-- (value GiB/day, raw_value the GiB moved since the previous row). unit is
-- CAPA_OBS's (COUNT / GIB_PER_DAY / GIB). days_ago is measured from the database's last
-- collected CAPD_SERIES_DAILY day.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_series_anomalies AS
SELECT a.dbid,
       a.con_dbid,
       NVL(c.db_pdb, TO_CHAR(a.con_dbid))    AS db_pdb,
       a.series,
       a.unit,
       a.baseline_mode,
       DECODE(a.baseline_mode, 'TRAILING', 'TRL', 'DOW')  AS mode_short,
       DECODE(a.baseline_mode, 'TRAILING', 1, 2)          AS mode_rank,
       a.ts                                  AS day_dt,
       TO_CHAR(a.ts, 'YYYY-MM-DD')           AS day_str,
       (SELECT MAX(d.day_dt) FROM capd_series_daily d WHERE d.dbid = a.dbid) - a.ts AS days_ago,
       a.value,
       a.raw_value,
       a.expected,
       a.threshold,
       a.robust_z                            AS z,
       a.n_hist,
       a.pct_vs_expected                     AS pct_vs_med,
       a.anomaly_flag
FROM   capa_anom a
LEFT   JOIN capr_container c
  ON   c.dbid = a.dbid AND c.con_dbid = a.con_dbid
WHERE  a.kind = 'SERIES'
  AND  a.anomaly_flag IS NOT NULL;

-- --------------------------------------------------------------------
-- CAPR_SEGMENT_GROWTH -- "who is filling it": one row per (dbid, con_dbid,
-- tablespace_name, owner, object_name, subobject_name) with the segment
-- growth over the last seg_window_days (CAP_CONFIG) days, counted back from
-- the dbid's newest snapshot day. Read by report/drill_tbspc.sql.
--   grown_bytes       SUM(space_allocated_delta) over the window: the space
--                     the segment took from its tablespace
--   used_grown_bytes  SUM(space_used_delta) over the same snapshots
--   share_pct         100 * grown_bytes / the summed grown_bytes of the
--                     tablespace's growing segments (grown_bytes > 0), so
--                     the growing segments of a tablespace add up to 100;
--                     NULL when no segment of the tablespace grew
--   rank_in_tbspc     1 = the biggest grower of its tablespace
--   window_from / window_to  the first and last day of the window
-- AWR keeps only the top segments per snapshot (CAPV_SEG_STAT), so the
-- shares are shares of the captured growth, not of every segment.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_segment_growth AS
WITH snap AS (
        SELECT dbid, snap_id, TRUNC(CAST(MAX(end_interval_time) AS DATE)) AS day_dt
        FROM   capv_snapshot
        GROUP  BY dbid, snap_id
     ),
     win AS (
        SELECT s.dbid,
               MAX(s.day_dt) - cfg.seg_window_days + 1 AS window_from,
               MAX(s.day_dt)                           AS window_to
        FROM   snap s CROSS JOIN cap_cfg cfg
        GROUP  BY s.dbid, cfg.seg_window_days
     ),
     g AS (
        SELECT x.dbid, x.con_dbid, x.tablespace_name, x.owner, x.object_name,
               x.subobject_name,
               MAX(x.object_type)                AS object_type,
               SUM(x.space_allocated_delta)      AS grown_bytes,
               SUM(x.space_used_delta)           AS used_grown_bytes,
               COUNT(DISTINCT x.snap_id)         AS n_snaps,
               MAX(w.window_from)                AS window_from,
               MAX(w.window_to)                  AS window_to
        FROM   capv_seg_stat x
        JOIN   snap s ON s.dbid = x.dbid AND s.snap_id = x.snap_id
        JOIN   win  w ON w.dbid = x.dbid
        WHERE  s.day_dt BETWEEN w.window_from AND w.window_to
        GROUP  BY x.dbid, x.con_dbid, x.tablespace_name, x.owner, x.object_name, x.subobject_name
     )
SELECT g.dbid,
       g.con_dbid,
       NVL(c.db_pdb, TO_CHAR(g.con_dbid))  AS db_pdb,
       g.tablespace_name,
       g.owner,
       g.object_name,
       g.subobject_name,
       g.object_type,
       g.grown_bytes,
       g.used_grown_bytes,
       g.grown_bytes      / 1048576        AS grown_mb,
       g.used_grown_bytes / 1048576        AS used_grown_mb,
       100 * g.grown_bytes
         / NULLIF(SUM(CASE WHEN g.grown_bytes > 0 THEN g.grown_bytes END)
                      OVER (PARTITION BY g.dbid, g.con_dbid, g.tablespace_name), 0) AS share_pct,
       ROW_NUMBER() OVER (PARTITION BY g.dbid, g.con_dbid, g.tablespace_name
                          ORDER BY g.grown_bytes DESC NULLS LAST,
                                   g.owner, g.object_name, g.subobject_name)      AS rank_in_tbspc,
       g.n_snaps,
       g.window_from,
       g.window_to
FROM   g
LEFT   JOIN capr_container c
  ON   c.dbid = g.dbid AND c.con_dbid = g.con_dbid;

-- ====================================================================
-- Point feeds for external dashboards (grafana/API.md over ORDS, and
-- elk/export_capacity.sql). One row per charted point, every kind in one
-- shape, so a consumer filters on kind/series instead of knowing which
-- CAPD_/CAPF_/CAPA_ view holds what. Columns past the API contract (the
-- tbspc/cpu detail, db_name/con_name) are there for the ELK documents.
-- Booleans are NUMBER 1/0, NULL where the notion does not apply.
-- ====================================================================

-- --------------------------------------------------------------------
-- CAPR_SERIES_POINTS -- every observed daily point: TBSPC used bytes, the
-- CPU metrics that CAPF_CPU_TREND fits (BUSY_PCT/BUSY_P95/BUSY_PEAK from
-- OSSTAT, DB_CPU_PCT/DB_CPU_P95/DB_CPU_SEC from the time model) and the M11
-- series. Exactly one row per CAPD row: the anomaly verdict comes from
-- CAPA_ANOM_DAY (one row per observation by construction) and the hour
-- verdicts are rolled up to the day first.
--   anomaly            1 when any DAY baseline mode flagged the point or any
--                      HOUR_OF_WEEK hour of that day flagged; 0 on a scored
--                      series; NULL on a series nobody scores (BUSY_P95,
--                      BUSY_PEAK, DB_CPU_P95, DB_CPU_SEC, and the SERIES
--                      names outside CAPA_OBS: ASM_DG / TEMP_PEAK /
--                      UNDO_PEAK). A SERIES series is scored when CAPA_OBS
--                      holds it, which shows here as CAPA_ANOM_DAY rows (one
--                      per CAPA_OBS DAY row) on any of its points.
--   limit_value / pct  the ceiling and the value as a percent of it. CPU
--                      percent rows carry the saturation line cpu_sat_pct,
--                      as CAPR_FIT and CAPR_FORECAST_POINTS do, so pct is
--                      100 * value / cpu_sat_pct; DB_CPU_SEC has neither.
--   anomaly_flag / z / expected / threshold
--                      the HEADLINE mode's numbers (CAPA_OBS.headline_bit:
--                      the lowest DAY mode the family alerts on, so TRAILING
--                      for tablespaces and SAME_DOW for CPU by default).
--   anomaly_modes      the DAY modes that flagged, comma-separated.
--   how_hours_flagged  HOUR_OF_WEEK hours flagged that day (CPU only).
--   doc_key            the stable id input for exporters (unique).
-- The cpu detail columns ride on the headline rows only (BUSY_PCT,
-- DB_CPU_PCT) so a sum over series does not count them twice.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_series_points AS
WITH hm AS (
        SELECT a.dbid, a.con_dbid, a.series, h.day_dt,
               COUNT(a.anomaly_flag) AS how_hours_flagged
        FROM   capa_anom a
        JOIN   capd_cpu_hourly h
          ON   h.dbid = a.dbid AND h.con_dbid = a.con_dbid
         AND   a.kind = 'CPU' AND h.metric = a.series AND h.hour_ts = a.ts
        WHERE  a.baseline_mode = 'HOUR_OF_WEEK'
        GROUP  BY a.dbid, a.con_dbid, a.series, h.day_dt
     )
SELECT p.dbid,
       p.con_dbid,
       NVL(c.db_pdb, TO_CHAR(p.con_dbid))  AS db,
       c.db_name,
       c.con_name,
       p.kind,
       p.series,
       p.ts,
       p.unit,
       p.value,
       p.limit_value,
       p.pct,
       p.gap,
       CASE WHEN d.anomaly = 1 OR p.how_hours_flagged > 0 THEN 1
            WHEN NVL(p.scored, MAX(CASE WHEN d.ts IS NOT NULL THEN 1 END)
                                 OVER (PARTITION BY p.dbid, p.con_dbid, p.kind, p.series)) = 1
                 THEN 0
       END                                 AS anomaly,
       d.anomaly_flag,
       d.robust_z                          AS z,
       d.expected,
       d.threshold,
       p.used_bytes,
       p.size_bytes,
       p.limit_bytes,
       p.limit_source,
       p.contents,
       p.delta_bytes,
       p.rate_bpd,
       p.busy_pct,
       p.busy_p95,
       p.busy_max,
       p.busy_peak_pct,
       p.host_busy_sec,
       p.num_cpus,
       p.num_cpu_cores,
       p.db_cpu_sec,
       p.db_time_sec,
       p.db_cpu_pct,
       p.db_cpu_p95_pct,
       p.db_cpu_per_core,
       d.anomaly_modes,
       p.how_hours_flagged,
       'obs|' || p.dbid || '|' || p.con_dbid || '|' || p.kind || '|' || p.series
         || '|' || TO_CHAR(p.ts, 'YYYY-MM-DD') AS doc_key
FROM  (
        SELECT t.dbid, t.con_dbid, 'TBSPC' AS kind, t.tablespace_name AS series, t.day_dt AS ts,
               'bytes'                                          AS unit,
               t.used_bytes                                     AS value,
               t.limit_bytes                                    AS limit_value,
               ROUND(100 * t.used_bytes / NULLIF(t.limit_bytes, 0), 2) AS pct,
               CAST(NULL AS NUMBER)                             AS gap,
               1                                                AS scored,
               CAST(NULL AS NUMBER)                             AS how_hours_flagged,
               t.used_bytes, t.size_bytes, t.limit_bytes, t.limit_source, t.contents,
               x.used_delta_bytes                               AS delta_bytes,
               x.used_rate_bpd                                  AS rate_bpd,
               CAST(NULL AS NUMBER) AS busy_pct,   CAST(NULL AS NUMBER) AS busy_p95,
               CAST(NULL AS NUMBER) AS busy_max,   CAST(NULL AS NUMBER) AS busy_peak_pct,
               CAST(NULL AS NUMBER) AS host_busy_sec,
               CAST(NULL AS NUMBER) AS num_cpus,   CAST(NULL AS NUMBER) AS num_cpu_cores,
               CAST(NULL AS NUMBER) AS db_cpu_sec, CAST(NULL AS NUMBER) AS db_time_sec,
               CAST(NULL AS NUMBER) AS db_cpu_pct, CAST(NULL AS NUMBER) AS db_cpu_p95_pct,
               CAST(NULL AS NUMBER) AS db_cpu_per_core
        FROM   capd_tbspc_daily t
        LEFT   JOIN capd_tbspc_delta x
          ON   x.dbid = t.dbid AND x.con_dbid = t.con_dbid
         AND   x.tablespace_name = t.tablespace_name AND x.day_dt = t.day_dt
        UNION ALL
        SELECT t.dbid, t.con_dbid, 'CPU', m.metric, t.day_dt,
               'pct', m.val, cfg.cpu_sat_pct, ROUND(100 * m.val / NULLIF(cfg.cpu_sat_pct, 0), 2),
               CASE t.gap_flag WHEN 'Y' THEN 1 ELSE 0 END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN 1 ELSE 0 END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN NVL(h.how_hours_flagged, 0) END,
               NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.busy_pct      END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.busy_p95      END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.busy_max      END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.busy_peak_pct END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.host_busy_sec END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.num_cpus      END,
               CASE WHEN m.metric = 'BUSY_PCT' THEN t.num_cpu_cores END,
               NULL, NULL, NULL, NULL, NULL
        FROM   capd_cpu_daily t
        CROSS  JOIN cap_cfg cfg
        CROSS  APPLY (SELECT 'BUSY_PCT'  AS metric, t.busy_pct      AS val FROM dual UNION ALL
                      SELECT 'BUSY_P95',            t.busy_p95             FROM dual UNION ALL
                      SELECT 'BUSY_PEAK',           t.busy_peak_pct        FROM dual) m
        LEFT   JOIN hm h
          ON   h.dbid = t.dbid AND h.con_dbid = t.con_dbid
         AND   h.series = m.metric AND h.day_dt = t.day_dt
        WHERE  m.val IS NOT NULL
        UNION ALL
        SELECT t.dbid, t.con_dbid, 'CPU', m.metric, t.day_dt,
               m.unit, m.val,
               CASE WHEN m.unit = 'pct' THEN cfg.cpu_sat_pct END,
               CASE WHEN m.unit = 'pct' THEN ROUND(100 * m.val / NULLIF(cfg.cpu_sat_pct, 0), 2) END,
               CASE t.gap_flag WHEN 'Y' THEN 1 ELSE 0 END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN 1 ELSE 0 END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN NVL(h.how_hours_flagged, 0) END,
               NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN t.db_cpu_sec      END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN t.db_time_sec     END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN t.db_cpu_pct      END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN t.db_cpu_p95_pct  END,
               CASE WHEN m.metric = 'DB_CPU_PCT' THEN t.db_cpu_per_core END
        FROM   capd_dbtime_daily t
        CROSS  JOIN cap_cfg cfg
        CROSS  APPLY (SELECT 'DB_CPU_PCT' AS metric, 'pct' AS unit, t.db_cpu_pct     AS val FROM dual UNION ALL
                      SELECT 'DB_CPU_P95',           'pct',         t.db_cpu_p95_pct        FROM dual UNION ALL
                      SELECT 'DB_CPU_SEC',           'sec',         t.db_cpu_sec            FROM dual) m
        LEFT   JOIN hm h
          ON   h.dbid = t.dbid AND h.con_dbid = t.con_dbid
         AND   h.series = m.metric AND h.day_dt = t.day_dt
        WHERE  m.val IS NOT NULL
        UNION ALL
        SELECT t.dbid, t.con_dbid, 'SERIES', t.series, t.day_dt,
               LOWER(t.unit), t.value, t.limit_value,
               ROUND(100 * t.value / NULLIF(t.limit_value, 0), 2),
               CASE t.gap_flag WHEN 'Y' THEN 1 ELSE 0 END,
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER),
               NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               NULL, NULL, NULL, NULL, NULL, NULL, NULL,
               NULL, NULL, NULL, NULL, NULL
        FROM   capd_series_daily t
      ) p
LEFT   JOIN capa_anom_day d
  ON   d.dbid = p.dbid AND d.con_dbid = p.con_dbid
 AND   d.kind = p.kind AND d.series = p.series AND d.ts = p.ts
LEFT   JOIN capr_container c
  ON   c.dbid = p.dbid AND c.con_dbid = p.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_HOURLY_POINTS (M15) -- one row per CAPD_CPU_HOURLY row: host
-- BUSY_PCT and per-container DB_CPU_PCT per END-hour bucket, with that
-- hour's HOUR_OF_WEEK verdict. ts is the DB wall clock (exporters stamp it
-- with a Z, a label, not an instant); dow is 0 = Monday (NLS-proof);
-- hour_of_day is the END hour. how_* are NULL when the hour was never
-- scored. doc_key is the stable id input for exporters (unique).
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_hourly_points AS
SELECT h.dbid,
       h.con_dbid,
       NVL(c.db_pdb, TO_CHAR(h.con_dbid))                     AS db,
       c.db_name,
       c.con_name,
       'CPU'                                                  AS kind,
       h.metric                                               AS series,
       h.hour_ts                                              AS ts,
       h.day_dt,
       MOD(TRUNC(h.hour_ts) - DATE '2020-01-06', 7)           AS dow,
       TO_NUMBER(TO_CHAR(h.hour_ts, 'HH24'))                  AS hour_of_day,
       'pct'                                                  AS unit,
       h.value,
       CASE h.gap_flag WHEN 'Y' THEN 1 ELSE 0 END             AS gap,
       h.ivl_hours,
       h.n_intervals,
       CASE WHEN a.anomaly_flag IS NOT NULL THEN 1 ELSE 0 END AS anomaly,
       a.expected                                             AS how_expected,
       a.threshold                                            AS how_threshold,
       a.robust_z                                             AS how_z,
       a.anomaly_flag                                         AS how_flag,
       a.n_hist                                               AS how_n_hist,
       'obsh|' || h.dbid || '|' || h.con_dbid || '|' || h.metric || '|'
         || TO_CHAR(h.hour_ts, 'YYYY-MM-DD"T"HH24')           AS doc_key
FROM   capd_cpu_hourly h
LEFT   JOIN capa_anom a
  ON   a.dbid = h.dbid AND a.con_dbid = h.con_dbid AND a.kind = 'CPU'
 AND   a.series = h.metric AND a.baseline_mode = 'HOUR_OF_WEEK' AND a.ts = h.hour_ts
LEFT   JOIN capr_container c
  ON   c.dbid = h.dbid AND c.con_dbid = h.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_DATA_WINDOW -- the collected day range per (dbid, con_dbid): the
-- first and last CAPD_SERIES_DAILY day and the first and last
-- CAPD_TBSPC_DAILY day. report_html.sql takes its chart window from the
-- series days in scope, else the tablespace days, so a SNAPSHOT report reads
-- these four dates instead of the daily views.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_data_window AS
SELECT dbid,
       con_dbid,
       MIN(series_first) AS series_first_day,
       MAX(series_last)  AS series_last_day,
       MIN(tbspc_first)  AS tbspc_first_day,
       MAX(tbspc_last)   AS tbspc_last_day
FROM  (SELECT dbid, con_dbid, MIN(day_dt) AS series_first, MAX(day_dt) AS series_last,
              CAST(NULL AS DATE) AS tbspc_first, CAST(NULL AS DATE) AS tbspc_last
       FROM   capd_series_daily
       GROUP  BY dbid, con_dbid
       UNION ALL
       SELECT dbid, con_dbid, CAST(NULL AS DATE), CAST(NULL AS DATE), MIN(day_dt), MAX(day_dt)
       FROM   capd_tbspc_daily
       GROUP  BY dbid, con_dbid)
GROUP  BY dbid, con_dbid;

-- --------------------------------------------------------------------
-- CAPR_FIT -- the current fit, one row per (container, kind, series), with
-- days_to_full meaning days to the series' ceiling (TBSPC full, CPU
-- saturation, M11 limit). sev is the worst CAPR_SEVERITY sev of the series
-- over its kinds (CRIT / WARN / OK), the same rows CAPR_ALERTS raises. CPU's
-- limit_value is the saturation threshold (cpu_sat_pct), not 100, and its
-- pct is 100 * value / cpu_sat_pct, as on the other point feeds.
-- is_current (every kind) and limit_below_used (TBSPC only, NULL for CPU and
-- SERIES) are the CAPF_ 'Y'/'N' flags as NUMBER 1/0, appended last so the
-- explicit column lists of the existing consumers keep working. After them,
-- the same way: the TBSPC CYCLIC columns (cycle_n, cycle_days,
-- cycle_peak_pct, peak_slope_per_day in bytes/day), and the CPU flags
-- slope_sig (every CPU row) and hot_now (BUSY_P95 / DB_CPU_P95 only) as 1/0.
-- Then the TBSPC sizing ask (need_gib_30 / _90 / _180, add_by_day), NULL for
-- CPU and SERIES. Then restart_reason (PURGE / STOP / START: why the TBSPC
-- fit window is shorter than train_days) and restart_day (its first day),
-- NULL for CPU and SERIES and for a window that was not restarted.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_fit AS
SELECT f.dbid,
       f.con_dbid,
       NVL(c.db_pdb, TO_CHAR(f.con_dbid))  AS db,
       c.db_name,
       c.con_name,
       f.kind,
       f.series,
       f.unit,
       f.method,
       f.value,
       f.limit_value,
       f.pct,
       f.slope_per_day,
       f.r2,
       f.quality,
       f.days_to_full,
       f.days_to_full_lo,
       f.days_to_full_hi,
       f.accel,
       f.train_n,
       DECODE(NVL(s.sev_rank, 3), 1, 'CRIT', 2, 'WARN', 'OK') AS sev,
       NVL(s.sev_rank, 3)                  AS sev_rank,
       f.limit_source,
       f.last_day,
       f.is_current,
       f.limit_below_used,
       f.cycle_n,
       f.cycle_days,
       f.cycle_peak_pct,
       f.peak_slope_per_day,
       f.slope_sig,
       f.hot_now,
       f.need_gib_30,
       f.need_gib_90,
       f.need_gib_180,
       f.add_by_day,
       f.restart_reason,
       f.restart_day
FROM  (
        SELECT t.dbid, t.con_dbid, 'TBSPC' AS kind, t.tablespace_name AS series,
               'bytes' AS unit, t.slope_method AS method,
               t.cur_used AS value, t.limit_bytes AS limit_value, t.pct_used AS pct,
               t.slope_bpd AS slope_per_day, t.r2, t.quality,
               t.days_to_full, t.days_to_full_lo, t.days_to_full_hi,
               t.accel_ratio AS accel, t.train_n,
               t.limit_source, t.last_day,
               CASE t.is_current WHEN 'Y' THEN 1 ELSE 0 END       AS is_current,
               CASE t.limit_below_used WHEN 'Y' THEN 1 ELSE 0 END AS limit_below_used,
               t.cycle_n, t.cycle_days, t.cycle_peak_pct,
               t.peak_slope_bpd                                   AS peak_slope_per_day,
               CAST(NULL AS NUMBER)                               AS slope_sig,
               CAST(NULL AS NUMBER)                               AS hot_now,
               t.need_gib_30, t.need_gib_90, t.need_gib_180, t.add_by_day,
               t.restart_reason, t.restart_day
        FROM   capf_tbspc_forecast t
        UNION ALL
        SELECT t.dbid, t.con_dbid, 'CPU', t.metric,
               CASE t.metric WHEN 'DB_CPU_SEC' THEN 'sec' ELSE 'pct' END, t.slope_method,
               t.cur_val,
               CASE WHEN t.metric <> 'DB_CPU_SEC' THEN cfg.cpu_sat_pct END,
               CASE WHEN t.metric <> 'DB_CPU_SEC'
                    THEN ROUND(100 * t.cur_val / NULLIF(cfg.cpu_sat_pct, 0), 1) END,
               t.slope_per_day, t.r2, t.quality,
               t.days_to_sat, t.days_to_sat_lo, t.days_to_sat_hi,
               NULL, t.train_n,
               NULL, t.last_day,
               CASE t.is_current WHEN 'Y' THEN 1 ELSE 0 END, NULL,
               NULL, NULL, NULL, NULL,
               CASE t.slope_sig WHEN 'Y' THEN 1 ELSE 0 END,
               CASE t.hot_now WHEN 'Y' THEN 1 WHEN 'N' THEN 0 END,
               NULL, NULL, NULL, CAST(NULL AS DATE),
               CAST(NULL AS VARCHAR2(5)), CAST(NULL AS DATE)
        FROM   capf_cpu_trend t
        CROSS  JOIN cap_cfg cfg
        UNION ALL
        SELECT t.dbid, t.con_dbid, 'SERIES', t.series,
               LOWER(t.unit), NULL,
               t.cur_val, t.cur_limit, t.pct_of_limit,
               t.slope_per_day, t.r2, t.quality,
               t.days_to_limit, t.days_to_limit_lo, t.days_to_limit_hi,
               NULL, t.train_n,
               NULL, t.last_day,
               CASE t.is_current WHEN 'Y' THEN 1 ELSE 0 END, NULL,
               NULL, NULL, NULL, NULL, NULL, NULL,
               NULL, NULL, NULL, CAST(NULL AS DATE),
               CAST(NULL AS VARCHAR2(5)), CAST(NULL AS DATE)
        FROM   capf_series_forecast t
      ) f
LEFT   JOIN (SELECT fit_kind, dbid, con_dbid, series_key, MIN(sev_rank) AS sev_rank
             FROM   capr_severity
             GROUP  BY fit_kind, dbid, con_dbid, series_key) s
  ON   s.fit_kind = f.kind AND s.dbid = f.dbid AND s.con_dbid = f.con_dbid
 AND   s.series_key = f.series
LEFT   JOIN capr_container c
  ON   c.dbid = f.dbid AND c.con_dbid = f.con_dbid;

-- ====================================================================
-- Memory sizing report views (M26.4), over the CAPM_ verdict layer of
-- ddl/42. Same contract as the section views above: db_pdb resolved, every
-- label, sentence and rank computed here, so the report drivers only format.
-- Instance level: con_dbid = dbid, as the CAPM_ views file their rows, so a
-- report scoped to a PDB shows no memory rows. No alert reads these views.
-- ====================================================================

-- --------------------------------------------------------------------
-- CAPR_MEM_AREA -- the memory areas in report order, with their labels. The
-- one place a report learns how to name and order an area.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_mem_area AS
SELECT CAST(area AS VARCHAR2(20))       AS area,
       area_rank,
       CAST(area_label AS VARCHAR2(20)) AS area_label
FROM  ( SELECT 'SGA_TOTAL' AS area, 1 AS area_rank, 'SGA total' AS area_label FROM dual
        UNION ALL SELECT 'BUFFER_CACHE', 2, 'Buffer cache' FROM dual
        UNION ALL SELECT 'SHARED_POOL',  3, 'Shared pool'  FROM dual
        UNION ALL SELECT 'SGA_BALANCE',  4, 'SGA balance'  FROM dual
        UNION ALL SELECT 'PGA_TARGET',   5, 'PGA target'   FROM dual
        UNION ALL SELECT 'PGA_LIMIT',    6, 'PGA limit'    FROM dual );

-- --------------------------------------------------------------------
-- CAPR_MEM_VERDICT -- report section 8: CAPM_VERDICT, one row per (dbid,
-- instance_number, area), ready to print.
--   reason_text     one sentence for the reason code (why; a row with an
--                   area serves that area only: ADVISOR_OFF names the
--                   parameters that switch that area's advisor off).
--   actionable      Y for a grade that advises a change or names a problem
--                   (gr): UNDERSIZED, OVERSIZED, THRASHING, DRIFTING. OK and
--                   INSUFFICIENT_EVIDENCE are N, and so is a reason whose adv
--                   row says N (POOL_SLACK_ASMM: nothing to set). The
--                   briefing lists the Y rows.
--   current_size / suggested_size  the two sizes as text: whole GiB when the
--                   size is a multiple of 1 GiB, else whole MiB, so a
--                   suggestion reads as the value to set.
--   change_pct      the suggestion against the current size, percent. NULL
--                   for SGA_BALANCE, whose current size is sga_target and
--                   whose suggestion is a pool floor.
--   headline        "<area> <grade phrase>." and, with a suggestion, what to
--                   do: a floor ("Set <parameter> to at least") when the
--                   balance is THRASHING or an ASMM pool should grow, "Raise
--                   <parameter> from .. to .." otherwise, "It could shrink
--                   from .. to .." for OVERSIZED; then the reason's advice
--                   (adv), and one sentence per note (limit_raise_bytes,
--                   exceeds_host_ram, exceeds_sga, exceeds_sga_max).
--   limit_raise_bytes / limit_raise_size / exceeds_sga_max  CAPM_VERDICT's,
--                   the size as text like the other two.
--   rank_mem        per database: by instance, then area_rank.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_mem_verdict AS
WITH why0 AS (
        SELECT 'NOT_COLLECTED' AS reason,
               'No memory history was collected in the window.' AS reason_text FROM dual
        UNION ALL SELECT 'AMM',                 'The instance runs automatic memory management (memory_target), which is not analysed.' FROM dual
        UNION ALL SELECT 'MANUAL_SIZING',       'The SGA pools are sized manually, so there is no SGA total or balance to grade.' FROM dual
        UNION ALL SELECT 'ADVISOR_THIN',        'The advisor has too little history at or near the current size.' FROM dual
        UNION ALL SELECT 'ADVISOR_AND_SYMPTOM', 'The advisor estimates a material gain at a larger size, and a pressure symptom was observed.' FROM dual
        UNION ALL SELECT 'GROW_UNPROVEN',       'A larger size looks worthwhile, but too few days were sampled to advise it.' FROM dual
        UNION ALL SELECT 'ADVISOR_ONLY',        'The advisor estimates a gain at a larger size, but no pressure symptom was observed.' FROM dual
        UNION ALL SELECT 'SYMPTOM_ONLY',        'A pressure symptom was observed, but the advisor estimates no material gain at a larger size.' FROM dual
        UNION ALL SELECT 'SHRINK_COSTS_LITTLE', 'The advisor estimates almost no cost at a smaller size, and no pressure was observed.' FROM dual
        UNION ALL SELECT 'POOL_SLACK_ASMM',     'The advisor estimates almost no cost at a smaller size, but under ASMM the pool takes what sga_target leaves it.' FROM dual
        UNION ALL SELECT 'SHRINK_UNPROVEN',     'A smaller size looks cheap, but too few days were sampled to advise it.' FROM dual
        UNION ALL SELECT 'SIZED_RIGHT',         'Neither a larger nor a smaller size would change much.' FROM dual
        UNION ALL SELECT 'RESIZE_CHURN',        'The instance keeps moving memory between the buffer cache and the shared pool.' FROM dual
        UNION ALL SELECT 'ONE_WAY_SHIFT',       'One pool was squeezed in favour of the other. See the SGA total verdict.' FROM dual
        UNION ALL SELECT 'STABLE',              'The split between the buffer cache and the shared pool is stable.' FROM dual
        UNION ALL SELECT 'NO_LIMIT',            'pga_aggregate_limit is 0, so there is no limit to grade.' FROM dual
        UNION ALL SELECT 'PEAK_NEAR_LIMIT',     'PGA allocation peaked close to pga_aggregate_limit.' FROM dual
        UNION ALL SELECT 'WINDOW_TOO_SHORT',    'Too few days were sampled to judge the limit.' FROM dual
        UNION ALL SELECT 'PEAK_BELOW_LIMIT',    'PGA allocation stayed clear of pga_aggregate_limit.' FROM dual
     ),
     why AS (
        SELECT reason, CAST(NULL AS VARCHAR2(20)) AS area, reason_text
        FROM   why0
        UNION ALL SELECT 'ADVISOR_OFF', 'PGA_TARGET',
               'The PGA advisor was off in the window. It runs while pga_aggregate_target is above 0 and STATISTICS_LEVEL is TYPICAL or ALL.' FROM dual
        UNION ALL SELECT 'ADVISOR_OFF', 'BUFFER_CACHE',
               'The buffer cache advisor was off in the window. It runs while db_cache_advice is ON and STATISTICS_LEVEL is TYPICAL or ALL.' FROM dual
     ),
     adv AS (
        SELECT 'POOL_SLACK_ASMM' AS reason, 'N' AS actionable,
               ' Under ASMM its size parameter is a floor, so lowering it frees nothing. A smaller SGA is the SGA total verdict''s call.' AS advice
        FROM   dual
     ),
     gr AS (
        SELECT 'UNDERSIZED' AS grade, 'is undersized' AS phrase, 'Y' AS actionable FROM dual
        UNION ALL SELECT 'OVERSIZED',             'is oversized',        'Y' FROM dual
        UNION ALL SELECT 'THRASHING',             'is thrashing',        'Y' FROM dual
        UNION ALL SELECT 'DRIFTING',              'is drifting',         'Y' FROM dual
        UNION ALL SELECT 'OK',                    'needs no change',     'N' FROM dual
        UNION ALL SELECT 'INSUFFICIENT_EVIDENCE', 'could not be judged', 'N' FROM dual
     ),
     v AS (
        SELECT m.*,
               CASE WHEN m.current_bytes IS NULL THEN NULL
                    WHEN MOD(m.current_bytes, 1073741824) = 0
                    THEN TO_CHAR(m.current_bytes / 1073741824, 'FM99999990') || ' GiB'
                    ELSE TO_CHAR(ROUND(m.current_bytes / 1048576), 'FM99999990') || ' MiB'
               END AS current_size,
               CASE WHEN m.suggested_bytes IS NULL THEN NULL
                    WHEN MOD(m.suggested_bytes, 1073741824) = 0
                    THEN TO_CHAR(m.suggested_bytes / 1073741824, 'FM99999990') || ' GiB'
                    ELSE TO_CHAR(ROUND(m.suggested_bytes / 1048576), 'FM99999990') || ' MiB'
               END AS suggested_size,
               CASE WHEN m.limit_raise_bytes IS NULL THEN NULL
                    WHEN MOD(m.limit_raise_bytes, 1073741824) = 0
                    THEN TO_CHAR(m.limit_raise_bytes / 1073741824, 'FM99999990') || ' GiB'
                    ELSE TO_CHAR(ROUND(m.limit_raise_bytes / 1048576), 'FM99999990') || ' MiB'
               END AS limit_raise_size
        FROM   capm_verdict m
     )
SELECT v.dbid,
       v.con_dbid,
       v.instance_number,
       NVL(c.db_pdb, TO_CHAR(v.dbid))           AS db_pdb,
       v.area,
       a.area_label,
       a.area_rank,
       v.mem_mode,
       v.grade,
       v.reason,
       CAST(w.reason_text AS VARCHAR2(200))     AS reason_text,
       CAST(NVL(x.actionable, NVL(g.actionable, 'N')) AS VARCHAR2(1)) AS actionable,
       v.current_bytes,
       v.suggested_bytes,
       CAST(v.current_size   AS VARCHAR2(20))   AS current_size,
       CAST(v.suggested_size AS VARCHAR2(20))   AS suggested_size,
       CASE WHEN v.area <> 'SGA_BALANCE' AND v.current_bytes > 0
            THEN ROUND(100 * (v.suggested_bytes - v.current_bytes) / v.current_bytes, 1)
       END                                      AS change_pct,
       v.suggested_param,
       v.exceeds_host_ram,
       v.exceeds_sga,
       v.n_evidence,
       v.n_pressure,
       v.n_days,
       v.window_start,
       v.window_end,
       CAST(a.area_label || ' ' || NVL(g.phrase, LOWER(v.grade)) || '.'
            || CASE WHEN v.suggested_bytes IS NULL THEN NULL
                    WHEN v.grade = 'THRASHING'
                    THEN ' Set ' || v.suggested_param || ' to at least ' || v.suggested_size || '.'
                    WHEN v.suggested_bytes > v.current_bytes AND v.mem_mode = 'ASMM'
                         AND v.area IN ('BUFFER_CACHE', 'SHARED_POOL')
                    THEN ' Set ' || v.suggested_param || ' to at least ' || v.suggested_size
                         || ' (the pool holds ' || v.current_size || ' now).'
                    WHEN v.suggested_bytes > v.current_bytes
                    THEN ' Raise ' || v.suggested_param || ' from ' || v.current_size || ' to '
                         || v.suggested_size || '.'
                    ELSE ' It could shrink from ' || v.current_size || ' to ' || v.suggested_size || '.'
               END
            || x.advice
            || CASE WHEN v.limit_raise_bytes IS NOT NULL
                    THEN ' pga_aggregate_limit defaults to the greater of 2 GB, twice the target and 3 MB per process:'
                         || ' if it is set explicitly, raise it to at least ' || v.limit_raise_size || '.' END
            || CASE WHEN v.exceeds_host_ram = 'Y'
                    THEN ' With the rest of the instance that passes '
                         || RTRIM(TO_CHAR(cfg.mem_host_ram_pct, 'FM990.99', 'NLS_NUMERIC_CHARACTERS=''.,'''), '.')
                         || '% of the host''s memory.' END
            || CASE WHEN v.exceeds_sga = 'Y'
                    THEN ' That does not fit in sga_target: raise sga_target first.' END
            || CASE WHEN v.exceeds_sga_max = 'Y'
                    THEN ' That is above sga_max_size: raise it as well, which takes a restart.' END
            AS VARCHAR2(600))                   AS headline,
       ROW_NUMBER() OVER (PARTITION BY v.dbid
                          ORDER BY v.instance_number, a.area_rank) AS rank_mem,
       v.limit_raise_bytes,
       CAST(v.limit_raise_size AS VARCHAR2(20)) AS limit_raise_size,
       v.exceeds_sga_max
FROM   v
JOIN   capr_mem_area a
  ON   a.area = v.area
LEFT   JOIN why w
  ON   w.reason = v.reason AND (w.area IS NULL OR w.area = v.area)
LEFT   JOIN adv x
  ON   x.reason = v.reason
LEFT   JOIN gr g
  ON   g.grade = v.grade
LEFT   JOIN capr_container c
  ON   c.dbid = v.dbid AND c.con_dbid = v.con_dbid
CROSS  JOIN cap_cfg cfg;

-- --------------------------------------------------------------------
-- CAPR_MEM_EVIDENCE -- report section 8b: CAPM_EVIDENCE, one row per signal,
-- with the area's label.
--   rank_ev  per database: by instance and area_rank, then the kind (USAGE,
--            ADVISOR, SYMPTOM, CONTEXT), PRESSURE before SLACK before
--            NEUTRAL, then the signal.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_mem_evidence AS
SELECT e.dbid,
       e.con_dbid,
       e.instance_number,
       NVL(c.db_pdb, TO_CHAR(e.dbid))           AS db_pdb,
       e.area,
       a.area_label,
       a.area_rank,
       e.kind,
       e.signal,
       e.direction,
       e.value,
       e.unit,
       e.threshold,
       e.observed_at,
       e.evidence_text,
       ROW_NUMBER() OVER (PARTITION BY e.dbid
                          ORDER BY e.instance_number, a.area_rank,
                                   DECODE(e.kind, 'USAGE', 1, 'ADVISOR', 2, 'SYMPTOM', 3, 4),
                                   DECODE(e.direction, 'PRESSURE', 1, 'SLACK', 2, 3),
                                   e.signal) AS rank_ev
FROM   capm_evidence e
JOIN   capr_mem_area a
  ON   a.area = e.area
LEFT   JOIN capr_container c
  ON   c.dbid = e.dbid AND c.con_dbid = e.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_MEM_COMPONENTS -- report section 8c: where the SGA goes. One row per
-- (dbid, instance_number, SGA component) that held memory in the evidence
-- window, from the component intervals (CAPM_COMP) ending in it. The minor
-- pools and the In-Memory area are listed with sizes and no grade.
--   current_bytes   the size at the component's latest window snapshot.
--   min_bytes / max_bytes  its smallest and largest size in the window.
--   pct_of_total    current_bytes as a percent of the listed components.
--   n_ops           resize operations in the window; n_grows / n_shrinks the
--                   intervals in which it rose or fell; n_forced_grows the
--                   rises whose last operation was IMMEDIATE.
--   last_resize_at  when its size last changed in the window.
--   rank_comp       per database: by instance, then the largest first.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_mem_components AS
WITH w AS (
        SELECT dbid, instance_number, component, is_pool,
               MAX(current_size) KEEP (DENSE_RANK LAST ORDER BY snap_id)            AS current_bytes,
               MIN(current_size)                                                    AS min_bytes,
               MAX(current_size)                                                    AS max_bytes,
               NVL(SUM(ops), 0)                                                     AS n_ops,
               COUNT(CASE WHEN net > 0 THEN 1 END)                                  AS n_grows,
               COUNT(CASE WHEN net < 0 THEN 1 END)                                  AS n_shrinks,
               COUNT(CASE WHEN net > 0 AND last_oper_mode = 'IMMEDIATE' THEN 1 END) AS n_forced_grows,
               MAX(CASE WHEN net <> 0 THEN end_time END)                            AS last_resize_at
        FROM   capm_comp
        WHERE  in_win = 'Y'
        GROUP  BY dbid, instance_number, component, is_pool
        HAVING MAX(current_size) > 0
     )
SELECT w.dbid,
       w.dbid                                   AS con_dbid,
       w.instance_number,
       NVL(c.db_pdb, TO_CHAR(w.dbid))           AS db_pdb,
       w.component,
       w.is_pool,
       w.current_bytes,
       w.min_bytes,
       w.max_bytes,
       ROUND(100 * w.current_bytes
             / NULLIF(SUM(w.current_bytes) OVER (PARTITION BY w.dbid, w.instance_number), 0), 1)
                                                AS pct_of_total,
       w.n_ops,
       w.n_grows,
       w.n_shrinks,
       w.n_forced_grows,
       w.last_resize_at,
       ROW_NUMBER() OVER (PARTITION BY w.dbid
                          ORDER BY w.instance_number, w.current_bytes DESC, w.component) AS rank_comp
FROM   w
LEFT   JOIN capr_container c
  ON   c.dbid = w.dbid AND c.con_dbid = w.dbid;

-- --------------------------------------------------------------------
-- CAPR_MEM_COMP_POINTS -- the component sizes over time, the point feed of
-- the HTML report's memory card: one row per (dbid, instance_number,
-- component, day) of the evidence window, for the components
-- CAPR_MEM_COMPONENTS lists.
--   ts         the day (TRUNC of the snapshot end time).
--   bytes      the size at the day's last snapshot; min_bytes / max_bytes
--              the day's range, which shows a pool moving inside a day.
--   ops        resize operations that day.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_mem_comp_points AS
SELECT p.dbid,
       p.dbid                                                      AS con_dbid,
       p.instance_number,
       p.component,
       TRUNC(p.end_time)                                           AS ts,
       MAX(p.current_size) KEEP (DENSE_RANK LAST ORDER BY p.snap_id) AS bytes,
       MIN(p.current_size)                                         AS min_bytes,
       MAX(p.current_size)                                         AS max_bytes,
       NVL(SUM(p.ops), 0)                                          AS ops
FROM  ( SELECT k.dbid, k.instance_number, k.component, k.snap_id, k.end_time, k.current_size, k.ops,
               MAX(k.current_size) OVER (PARTITION BY k.dbid, k.instance_number, k.component) AS win_max
        FROM   capm_comp k
        WHERE  k.in_win = 'Y' ) p
WHERE  p.win_max > 0
GROUP  BY p.dbid, p.instance_number, p.component, TRUNC(p.end_time);

-- ====================================================================
-- Tablespace families (ddl/32) for the reports. Sizes in GiB (2^30 bytes),
-- not rounded: the drivers format them.
-- ====================================================================

-- --------------------------------------------------------------------
-- CAPR_TBSPC_FAMILY -- one row per family: CAPF_TBSPC_FAMILY with the
-- container label, GiB sizes and the alert verdict.
--   sev          WARN when fits = 'N' (the TBSPC_FAMILY alert of CAPR_ALERTS
--                is this row), else OK.
--   actionable   Y when sev = WARN or next_over_limit = 'Y': the families
--                the briefing lists.
--   headline     one sentence: the filling member against its ceiling when
--                there is one, then the next member's size.
--   rank_family  per database: WARN first, then by family name.
-- A database without a family has no row.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_tbspc_family AS
SELECT f.dbid,
       f.con_dbid,
       NVL(c.db_pdb, TO_CHAR(f.con_dbid))            AS db_pdb,
       f.family_name,
       f.source,
       f.period,
       f.n_members,
       f.n_done,
       f.n_filling,
       f.n_empty,
       f.last_day,
       f.used_bytes / 1073741824                     AS used_gb,
       f.max_limit_bytes / 1073741824                AS max_limit_gb,
       f.slope_bpd / 1073741824                      AS slope_gb_day,
       f.period_days,
       f.growth_per_period_bytes / 1073741824        AS growth_per_period_gb,
       f.recent_n,
       f.trend_sig,
       f.trend_bpm / 1073741824                      AS trend_gb,
       f.next_member_bytes / 1073741824              AS next_member_gb,
       f.next_member_hi_bytes / 1073741824           AS next_member_hi_gb,
       f.next_over_limit,
       f.filling_member,
       f.filling_used_bytes / 1073741824             AS filling_used_gb,
       f.filling_limit_bytes / 1073741824            AS filling_limit_gb,
       f.filling_pct_used,
       f.filling_from,
       f.fill_rate_bpd / 1073741824                  AS fill_rate_gb_day,
       f.period_end_day,
       f.days_left,
       f.expected_final_bytes / 1073741824           AS expected_final_gb,
       f.expected_final_hi_bytes / 1073741824        AS expected_final_hi_gb,
       f.fits,
       CASE WHEN f.fits = 'N' THEN 'WARN' ELSE 'OK' END AS sev,
       CASE WHEN f.fits = 'N' OR f.next_over_limit = 'Y' THEN 'Y' ELSE 'N' END AS actionable,
       'Family ' || f.family_name || ': '
         || CASE WHEN f.fits IS NOT NULL
                 THEN f.filling_member
                      || CASE f.fits WHEN 'N' THEN ' may reach ' ELSE ' stays under its ceiling, at most ' END
                      || TO_CHAR(f.expected_final_hi_bytes / 1073741824, 'FM999999990.00') || ' GiB by '
                      || TO_CHAR(f.period_end_day, 'YYYY-MM-DD') || ' (expected '
                      || TO_CHAR(f.expected_final_bytes / 1073741824, 'FM999999990.00') || ' GiB), ceiling '
                      || TO_CHAR(f.filling_limit_bytes / 1073741824, 'FM999999990.00') || ' GiB. '
                 WHEN f.filling_member IS NOT NULL
                 THEN f.filling_member || ' is filling, its period end is not known. '
                 ELSE 'no member is filling. ' END
         || CASE WHEN f.next_member_bytes IS NOT NULL
                 THEN 'Next member: ' || TO_CHAR(f.next_member_bytes / 1073741824, 'FM999999990.00')
                      || ' GiB (cautious ' || TO_CHAR(f.next_member_hi_bytes / 1073741824, 'FM999999990.00')
                      || ' GiB)'
                      || CASE WHEN f.next_over_limit = 'Y'
                              THEN ', above the largest ceiling of '
                                   || TO_CHAR(f.max_limit_bytes / 1073741824, 'FM999999990.00') || ' GiB' END
                 ELSE 'Next member: no finished member to size it by' END    AS headline,
       ROW_NUMBER() OVER (PARTITION BY f.dbid
                          ORDER BY CASE WHEN f.fits = 'N' THEN 0 ELSE 1 END,
                                   f.con_dbid, f.family_name)                AS rank_family
FROM   capf_tbspc_family f
LEFT   JOIN capr_container c
  ON   c.dbid = f.dbid AND c.con_dbid = f.con_dbid;

-- --------------------------------------------------------------------
-- CAPR_TBSPC_FAMILY_MEMBERS -- one row per member: CAPF_TBSPC_FAMILY_MEMBER
-- with the container label and GiB sizes. Order a family by member_seq.
-- --------------------------------------------------------------------
CREATE OR REPLACE VIEW capr_tbspc_family_members AS
SELECT m.dbid,
       m.con_dbid,
       NVL(c.db_pdb, TO_CHAR(m.con_dbid))            AS db_pdb,
       m.family_name,
       m.tablespace_name,
       m.member_seq,
       m.state,
       m.source,
       m.period,
       m.period_start,
       m.period_end,
       m.last_day,
       m.cur_used / 1073741824                       AS used_gb,
       m.limit_bytes / 1073741824                    AS limit_gb,
       m.pct_used,
       m.final_bytes / 1073741824                    AS final_gb,
       m.fill_from,
       m.fill_to,
       m.fill_days,
       m.fill_rate_bpd / 1073741824                  AS fill_rate_gb_day,
       m.quality,
       m.restart_reason
FROM   capf_tbspc_family_member m
LEFT   JOIN capr_container c
  ON   c.dbid = m.dbid AND c.con_dbid = m.con_dbid;

-- ====================================================================
-- U09 BEGIN -- CAPR_DISK: the shared disk of each database (CAPF_DISK,
-- ddl/33) for the reports, and the single home of the DISK_FULL severity.
-- One row per database and disk, filed under the database itself
-- (con_dbid = dbid), so a report scoped to a PDB shows none.
--   db               the CAPR_CONTAINER label of the database
--   series_key       'DISK:' || disk_name, the DISK_FULL alert's key
--   grow_mb, grow_worst_mb   what the growing tablespaces take, MiB a day
--   warn_threshold, crit_threshold   the dtf_warn / dtf_crit knobs
--   raw_sev          CRIT / WARN / OK from disk_dtf against them
--   gated_by         NO OK FIT: disk_dtf is inside the window but no growing
--                    tablespace has fit quality OK (TBSPC_FULL needs OK too)
--   sev, sev_rank    raw_sev, or OK / 3 when gated
--   message          the DISK_FULL message, NULL when sev = OK
-- CAPR_ALERTS (ddl/55) raises the rows whose sev is not OK.
--
-- CAPR_TBSPC_SHARED, below it: the per-tablespace shared-disk columns of
-- CAPF_TBSPC_SHARED for the reports, one row per tablespace, GiB and MiB a
-- day. A view of its own and not columns of CAPR_FIT or
-- CAPR_TBSPC_DAYS_TO_FULL: with the simulation inside, CAPR_FIT's hard
-- parse went from 15 s to 42 s (19.27, fixture; 76 to 113 s as an outer
-- join), and every statement on it pays that. This view parses in 5 s.
-- Join it on (dbid, con_dbid, tablespace_name). rank_shared counts per
-- database: growing tablespaces first, the soonest stuck first.
-- ====================================================================
CREATE OR REPLACE VIEW capr_disk AS
WITH j AS (
        SELECT d.*,
               cfg.dtf_warn AS warn_threshold,
               cfg.dtf_crit AS crit_threshold,
               CASE WHEN d.disk_dtf <= cfg.dtf_crit THEN 'CRIT'
                    WHEN d.disk_dtf <= cfg.dtf_warn THEN 'WARN'
                    ELSE 'OK' END AS raw_sev
        FROM   capf_disk d
        CROSS  JOIN cap_cfg cfg
     ),
     g AS (
        SELECT j.*,
               CASE WHEN j.raw_sev <> 'OK' AND j.n_growing_ok = 0 THEN 'NO OK FIT' END AS gated_by
        FROM   j
     )
SELECT g.dbid,
       g.dbid                                         AS con_dbid,
       NVL(c.db_pdb, TO_CHAR(g.dbid))                 AS db,
       g.disk_name,
       'DISK:' || g.disk_name                         AS series_key,
       g.disk_source,
       g.disk_as_of,
       g.disk_free_gb,
       g.alloc_gb,
       g.disk_dtf,
       g.disk_dtf_worst,
       g.disk_full_day,
       g.newest_day,
       g.n_tbspc,
       g.n_growing,
       g.n_growing_ok,
       g.grow_bpd       / 1048576                     AS grow_mb,
       g.grow_worst_bpd / 1048576                     AS grow_worst_mb,
       g.top_growers,
       g.warn_threshold,
       g.crit_threshold,
       g.raw_sev,
       CASE WHEN g.gated_by IS NULL THEN g.raw_sev ELSE 'OK' END               AS sev,
       CASE WHEN g.gated_by IS NULL THEN DECODE(g.raw_sev, 'CRIT', 1, 'WARN', 2, 3)
            ELSE 3 END                                                         AS sev_rank,
       g.gated_by,
       CASE WHEN g.gated_by IS NULL AND g.raw_sev <> 'OK' THEN
            'Disk ' || g.disk_name || ' forecast full in '
            || TO_CHAR(g.disk_dtf, 'FM9999990') || ' days, on '
            || TO_CHAR(g.disk_full_day, 'YYYY-MM-DD') || ' ('
            || TO_CHAR(g.disk_free_gb, 'FM99999990.00') || ' GiB free, '
            || TO_CHAR(g.n_growing, 'FM99990') || ' growing tablespaces take '
            || TO_CHAR(g.grow_bpd / 1048576, 'FM99999990.0') || ' MiB/day'
            || CASE WHEN g.disk_dtf_worst IS NOT NULL
                    THEN ', worst case ' || TO_CHAR(g.disk_dtf_worst, 'FM9999990') || ' days' END
            || '). Fastest growing: ' || g.top_growers || ' MiB/day'
       END                                                                     AS message
FROM   g
LEFT   JOIN capr_container c
  ON   c.dbid = g.dbid AND c.con_dbid = g.dbid;

CREATE OR REPLACE VIEW capr_tbspc_shared AS
SELECT s.dbid,
       s.con_dbid,
       NVL(c.db_pdb, TO_CHAR(s.con_dbid))        AS db_pdb,
       s.tablespace_name,
       s.disk_name,
       s.quality,
       s.is_current,
       s.cur_used           / 1073741824         AS cur_gb,
       s.alloc_bytes        / 1073741824         AS alloc_gb,
       s.limit_bytes        / 1073741824         AS limit_gb,
       s.limit_own_bytes    / 1073741824         AS limit_own_gb,
       s.limit_live,
       s.grow_bpd           / 1048576            AS grow_mb,
       s.grow_worst_bpd     / 1048576            AS grow_worst_mb,
       s.ext_days,
       s.days_to_full,
       s.dtf_own,
       s.dtf_shared,
       s.dtf_shared_worst,
       s.limit_shared_bytes / 1073741824         AS limit_shared_gb,
       s.stopped_by,
       ROW_NUMBER() OVER (PARTITION BY s.dbid
                          ORDER BY CASE WHEN s.grow_bpd IS NOT NULL THEN 0 ELSE 1 END,
                                   s.dtf_shared NULLS LAST, s.grow_bpd DESC NULLS LAST,
                                   s.con_dbid, s.tablespace_name) AS rank_shared
FROM   capf_tbspc_shared s
LEFT   JOIN capr_container c
  ON   c.dbid = s.dbid AND c.con_dbid = s.con_dbid;
-- U09 END
