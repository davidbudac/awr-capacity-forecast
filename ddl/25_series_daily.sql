--
-- ddl/25_series_daily.sql -- CAPD_SERIES_DAILY: fixed-ceiling series (M11).
-- =====================================================================
-- Milestone M11 adds three more capacity series that share one property the
-- tablespace/CPU layers already exploit: each has (or can have) a HARD CEILING
-- the value is approaching. Rather than one view per series, they land in a
-- single GENERIC daily view keyed by a `series` name, so the forecast layer
-- (ddl/35_series_forecast.sql), the report and CAPR_ALERTS handle all of them
-- -- and any future one -- with no extra code:
--
--   PROCESSES    (M11.1) sessions/processes in use vs the instance's
--   SESSIONS     (M11.1) `processes` / `sessions` limit (CAPV_RESOURCE_LIMIT):
--                the day's highest sampled CURRENT_UTILIZATION (a level),
--                MAX_UTILIZATION where the sample has none. unit COUNT.
--                limit = the parameter value. The high-water mark since
--                startup rides along as hwm_value / worst_inst_pct.
--   REDO_GB_DAY  (M11.2) redo generated per day in GiB (CAPV_SYSSTAT
--                'redo size' counter deltas). unit GIB_PER_DAY. NO limit --
--                FRA / archive-destination sizing is an operator decision, so
--                the series is a trend, not a days-to-limit.
--   IOPS         (M27) physical I/O requests per second, read + write
--   IO_MBPS      (M27) physical I/O megabytes per second (MB = 2^20 bytes),
--                read + write. Both from the CAPV_SYSSTAT 'physical read /
--                write total IO requests' and '... total bytes' counter
--                deltas, per container. The day's value is the 95th
--                percentile of its per-interval rates (delta / interval
--                seconds), the statistic BUSY_P95 / DB_CPU_P95 use for a
--                rate: the busy hours without one short interval setting
--                the day, which MAX would allow. units IO_PER_SEC and
--                MB_PER_SEC. NO limit: what storage delivers is not in AWR,
--                so the series are a trend and an anomaly baseline.
--   PGA_ALLOC_GB (M26) the day's highest sampled 'total PGA allocated'
--                (CAPV_PGASTAT) in GiB, against pga_aggregate_limit
--                (CAPV_PARAMETER at the same snapshot; 0 = no limit = NULL).
--                unit GIB. A sample: PGA allocated between two snapshots is
--                not seen (CAPM_PGA_LIMIT reads the high-water mark for that).
--   DB_SIZE_GB   (M11.3) total database size = SUM(used_bytes) over
--                CAPD_TBSPC_DAILY, with SUM(limit_bytes) as the ceiling.
--                unit GIB.
--   ASM_DG:+<name>  used space of one ASM diskgroup (CAPV_ASM_DISKGROUP),
--                (total_mb - free_mb) / 1024 at the day's LAST sample,
--                against total_mb / 1024. unit GIB. Raw MB before
--                mirroring, so the percent is right for any redundancy and
--                the GiB are raw. Autoextend maxsize is often fiction (every
--                autoextend smallfile datafile reports 32 GiB), and the
--                diskgroup is the real ceiling under it. The '+' is added
--                here because AWR stores the name without it.
--   TEMP_PEAK:<tablespace>  the day's PEAK used space of a TEMPORARY or
--   UNDO_PEAK:<tablespace>  UNDO tablespace: MAX(used blocks) over the day's
--                samples * block size, in GiB, against the day's MAX of
--                (GREATEST(maxsize, allocated size) when autoextend, else
--                allocated size), as in CAPD_TBSPC_DAILY. unit GIB.
--                CAPD_TBSPC_DAILY leaves these tablespaces out because their
--                level is not growth, but running out of them is an outage
--                (ORA-01652 / ORA-30036), so here they are read as peaks.
--                A peak is the highest SAMPLED value: usage between two
--                snapshots is not seen. CAP_TBSPC_OVERRIDE does not apply.
--
-- Column contract:
--   (dbid, con_dbid, series, day_dt, value, limit_value, unit, n_samples,
--    covered_sec, is_complete, day_gap, max_interval_hours, gap_flag,
--    worst_inst_pct, worst_inst, hwm_value)
-- limit_value is NULL when the series has no ceiling (REDO_GB_DAY, IOPS,
-- IO_MBPS, and PGA_ALLOC_GB under pga_aggregate_limit 0) or when it could
-- not be resolved (an UNLIMITED / non-numeric resource limit).
-- covered_sec / is_complete mean what they mean in CAPD_CPU_DAILY, and only a
-- flow series has them: REDO_GB_DAY sums counter deltas, so a day with half
-- its intervals reads half the redo, and an IOPS / IO_MBPS day with half its
-- intervals may have missed its busy hours. The level series (PROCESSES,
-- SESSIONS, PGA_ALLOC_GB, DB_SIZE_GB, ASM_DG, TEMP_PEAK, UNDO_PEAK) read
-- samples of a level, so they carry covered_sec NULL and is_complete 'Y'.
-- n_samples on IOPS / IO_MBPS is the number of snapshots whose rate entered
-- the percentile, and their covered_sec counts only those snapshots'
-- intervals: an interval with no rate (a gap, a restart) covers nothing.
-- M15 gap columns, read by the anomaly layer (a gap day is neither scored
-- nor used as baseline):
--   day_gap            = days since the series' previous row.
--   max_interval_hours = REDO_GB_DAY / IOPS / IO_MBPS: the longest counter
--                        interval ending that day; NULL for the level series.
--   gap_flag           = 'Y' for REDO_GB_DAY / IOPS / IO_MBPS when
--                        max_interval_hours > cpu_gap_hours (the day carries
--                        more than a day of redo; an I/O rate over such an
--                        interval is an average across the outage and stays
--                        out of the percentile, as in CAPD_CPU_INTERVAL);
--                        for DB_SIZE_GB when n_samples differs from the
--                        previous row's (the tablespace SET changed, so the
--                        day-over-day move measures membership, not growth);
--                        else 'N'. ASM_DG / TEMP_PEAK / UNDO_PEAK /
--                        PGA_ALLOC_GB count samples, not members, so they
--                        read 'N'.
--
-- worst_inst_pct / worst_inst (RAC) are filled on PROCESSES / SESSIONS /
-- PGA_ALLOC_GB only, NULL on every other series: the day's highest
-- per-instance 100 * peak / limit, and the instance_number that had it (the
-- highest number on a tie). The peak is the high-water mark on PROCESSES /
-- SESSIONS and the sample on PGA_ALLOC_GB. The series value / limit_value
-- stay the summed fleet figures, so a node at 990 of 1000 beside one at 10
-- of 1000 reads 50% there and 99% here; SERIES_NEARLIMIT judges the larger
-- (ddl/45 CAPR_SEVERITY), so a burst that reached the limit between two
-- samples still raises it. On a single instance worst_inst_pct is the
-- high-water mark's percent of limit and worst_inst is that instance. NULL
-- when no instance has a numeric limit.
-- hwm_value (PROCESSES / SESSIONS only, NULL elsewhere) = the day's
-- MAX_UTILIZATION, summed across instances like value.
--
-- Seam-agnostic: only CAPV_* (+ CAPD_TBSPC_DAILY and CAPD_COUNTER_DELTA,
-- both seam-agnostic). The ASM_DG and TEMP/UNDO branches give each series a
-- name of its own, so CAPF_SERIES_FORECAST, the SERIES_LIMIT /
-- SERIES_NEARLIMIT alerts, report section 7 and the point feeds cover them
-- with no code of their own.
-- 19c note: every LAG carries an inline OVER (PARTITION BY ... ORDER BY ...).
--
-- Facts worth knowing before changing this file:
--   * DBA_HIST_RESOURCE_LIMIT.MAX_UTILIZATION is a HIGH-WATER MARK since
--     instance startup: within one startup it only rises, so one connection
--     storm would hold the series at its peak for the rest of the startup,
--     read as growth by the fit and as a level shift by the anomaly
--     baseline. The value is therefore the sampled CURRENT_UTILIZATION; the
--     mark is kept for the near-limit test (worst_inst_pct, hwm_value).
--   * RAC: limits are PER INSTANCE, so both the utilization and the limit are
--     SUMMED across instances -- the fleet-wide ceiling is the sum of the
--     instance ceilings. If ANY instance's limit is non-numeric (UNLIMITED)
--     the day's limit_value is NULL rather than an understated sum. The
--     sum hides one exhausted node, so the day also carries the WORST
--     instance (worst_inst_pct / worst_inst, above) for the near-limit
--     alert; the series itself stays one fleet row (no instance_number
--     anywhere downstream).
--   * DB_SIZE_GB inherits CAPD_TBSPC_DAILY's rules: UNDO and TEMPORARY
--     tablespaces are EXCLUDED (their usage is transient, not growth), and
--     CAP_TBSPC_OVERRIDE limits / exclusions (M9.5) are already applied. So
--     "total DB size" here means permanent-tablespace bytes actually used.
--   * REDO_GB_DAY is per container (CAPV_SYSSTAT reads
--     DBA_HIST_CON_SYSSTAT). The log stream is shared, so the CDB's redo is
--     the SUM over its containers.
--   * IOPS / IO_MBPS are per container too, and the root row is CDB$ROOT
--     alone. AWR writes no row for a container's statistic that is still
--     zero since startup (a PDB that has not written yet has read rows
--     only), so an interval counts with either side and the missing side
--     reads 0. The interval in which a counter first appears has no delta
--     for it (CAPD_COUNTER_DELTA needs a predecessor) and reads without it.
--     RAC: a snapshot's rate is the sum of its instances' rates, NULL when
--     one of them spans more than cpu_gap_hours, restarted inside the
--     interval, or took the previous snapshot of the database but not this
--     one (its I/O since then is not in any counter row): a partial sum
--     would understate the database.
--   * PROCESSES / SESSIONS are CDB-wide: DBA_HIST_RESOURCE_LIMIT is root-only
--     in CDB$ROOT. So is PGA_ALLOC_GB: DBA_HIST_PGASTAT and the
--     pga_aggregate_limit row CAPV_PARAMETER keeps are the root's.
--
SET DEFINE OFF

CREATE OR REPLACE VIEW capd_series_daily AS
WITH snap AS (
        -- CAPV_SNAPSHOT sets con_dbid := dbid (the source has no CON_DBID), so
        -- every join below is on (dbid, snap_id, instance_number) and the real
        -- con_dbid comes from the fact view -- the same rule CAPD_CPU_DAILY uses.
        SELECT dbid, instance_number, snap_id, end_interval_time, startup_time
        FROM   capv_snapshot
     ),
     -- ------- PROCESSES / SESSIONS (M11.1), PGA_ALLOC_GB (M26) -------
     -- One row per snapshot and instance: the sampled level and the
     -- instance's ceiling at that snapshot.
     rl AS (
        SELECT r.dbid, r.con_dbid, r.instance_number,
               TRUNC(s.end_interval_time)  AS day_dt,
               UPPER(r.resource_name)      AS series,
               'COUNT'                     AS unit,
               NVL(r.current_utilization, r.max_utilization) AS util,
               r.max_utilization           AS hwm,
               r.limit_value               AS lim
        FROM   capv_resource_limit r
        JOIN   snap s
          ON   s.dbid = r.dbid AND s.snap_id = r.snap_id
         AND   s.instance_number = r.instance_number
        WHERE  NVL(r.current_utilization, r.max_utilization) IS NOT NULL
        UNION ALL
        -- pga_aggregate_limit 0 means no limit: NULL, not a zero ceiling.
        SELECT p.dbid, p.con_dbid, p.instance_number,
               TRUNC(s.end_interval_time),
               'PGA_ALLOC_GB',
               'GIB',
               p.value / 1073741824,
               CAST(NULL AS NUMBER),
               NULLIF(l.value_num, 0) / 1073741824
        FROM   capv_pgastat p
        JOIN   snap s
          ON   s.dbid = p.dbid AND s.snap_id = p.snap_id
         AND   s.instance_number = p.instance_number
        LEFT   JOIN capv_parameter l
          ON   l.dbid = p.dbid AND l.snap_id = p.snap_id
         AND   l.instance_number = p.instance_number
         AND   l.parameter_name = 'pga_aggregate_limit'
        WHERE  p.stat_name = 'total PGA allocated'
          AND  p.value IS NOT NULL
     ),
     -- Per instance first (the limit is per instance), then summed.
     rl_inst AS (
        SELECT dbid, con_dbid, series, unit, day_dt, instance_number,
               MAX(util) AS util,
               MAX(hwm)  AS hwm,
               MAX(lim)  AS lim,
               COUNT(*)  AS n_samples,
               100 * GREATEST(MAX(util), NVL(MAX(hwm), MAX(util))) / NULLIF(MAX(lim), 0) AS pct
        FROM   rl
        GROUP  BY dbid, con_dbid, series, unit, day_dt, instance_number
     ),
     rl_day AS (
        SELECT dbid, con_dbid, series, unit, day_dt,
               SUM(util)      AS val,
               SUM(hwm)       AS hwm,
               -- NULL (not an understated sum) if any instance is UNLIMITED.
               CASE WHEN COUNT(*) = COUNT(lim) THEN SUM(lim) END AS lim,
               SUM(n_samples) AS n_samples,
               -- Worst node: its percent of its OWN limit, and which node.
               -- NULLS FIRST so DENSE_RANK LAST lands on the largest number.
               MAX(pct)       AS worst_pct,
               CASE WHEN MAX(pct) IS NOT NULL
                    THEN MAX(instance_number) KEEP (DENSE_RANK LAST ORDER BY pct NULLS FIRST)
               END            AS worst_inst
        FROM   rl_inst
        GROUP  BY dbid, con_dbid, series, unit, day_dt
     ),
     -- ---------------- REDO_GB_DAY (M11.2) ----------------
     -- 'redo size' is a cumulative BYTE counter, differenced once in
     -- CAPD_COUNTER_DELTA with the same restart rule as the CPU views.
     -- covered_sec is per instance, as in CAPD_CPU_DAILY.
     -- day_dt is projected in an inline view and grouped as a column: a
     -- GROUP BY TRUNC(end_time) here raised ORA-00979 on 19c once
     -- CAPR_FORECAST_POINTS merged it with the CPU views over the same
     -- CAPD_COUNTER_DELTA.
     redo_day AS (
        SELECT dbid, con_dbid,
               'REDO_GB_DAY'                                  AS series,
               day_dt,
               SUM(delta) / 1073741824                        AS val,
               CAST(NULL AS NUMBER)                           AS lim,
               COUNT(*)                                       AS n_samples,
               SUM(ivl_sec) / COUNT(DISTINCT instance_number) AS covered_sec,
               MAX(ivl_sec) / 3600                            AS max_ivl
        FROM  ( SELECT dbid, con_dbid, instance_number,
                       TRUNC(end_time) AS day_dt, delta, ivl_sec
                FROM   capd_counter_delta
                WHERE  source = 'SYSSTAT'
                  AND  stat_name = 'redo size'
                  AND  delta IS NOT NULL
                  AND  is_restart = 'N' )
        GROUP  BY dbid, con_dbid, day_dt
     ),
     -- ---------------- IOPS / IO_MBPS (M27) ----------------
     -- Read + write deltas of one interval side by side, per instance. The
     -- GROUP BY carries prev_end_time, so two counters pair up only when
     -- they difference the same pair of snapshots (as CAPD_CPU_INTERVAL
     -- does). One present side is enough: see the header on statistics AWR
     -- does not write while they are zero. A restart interval is kept,
     -- flagged, so that io_snap voids its snapshot instead of summing the
     -- other instances alone.
     -- series is projected in the inline view and grouped as a column, for
     -- the ORA-00979 reason given at redo_day.
     io_inst AS (
        SELECT dbid, con_dbid, series, instance_number, snap_id, end_time, ivl_sec,
               SUM(delta) AS d, MAX(is_restart) AS is_restart
        FROM  ( SELECT dbid, con_dbid, instance_number, snap_id, end_time,
                       prev_end_time, ivl_sec, delta, is_restart,
                       CASE WHEN stat_name IN ('physical read total IO requests',
                                               'physical write total IO requests')
                            THEN 'IOPS' ELSE 'IO_MBPS' END AS series
                FROM   capd_counter_delta
                WHERE  source = 'SYSSTAT'
                  AND  stat_name IN ('physical read total IO requests',
                                     'physical write total IO requests',
                                     'physical read total bytes',
                                     'physical write total bytes') )
        GROUP  BY dbid, con_dbid, series, instance_number, snap_id, end_time,
                  prev_end_time, ivl_sec
        HAVING COUNT(delta) > 0 AND ivl_sec > 0
     ),
     -- RAC: the snapshots that lost an instance, i.e. one that took the
     -- database's previous snapshot and not this one. Never true on a
     -- single instance: when it is down the database takes no snapshot.
     io_lost AS (
        SELECT DISTINCT p.dbid, p.next_snap AS snap_id
        FROM  ( SELECT dbid, instance_number, snap_id,
                       LEAD(snap_id) OVER (PARTITION BY dbid, instance_number
                                           ORDER BY snap_id) AS inst_next
                FROM   capv_snapshot ) i
        JOIN  ( SELECT dbid, snap_id,
                       LEAD(snap_id) OVER (PARTITION BY dbid ORDER BY snap_id) AS next_snap
                FROM  ( SELECT DISTINCT dbid, snap_id FROM capv_snapshot ) ) p
          ON   p.dbid = i.dbid AND p.snap_id = i.snap_id
        WHERE  p.next_snap IS NOT NULL
          AND  (i.inst_next IS NULL OR i.inst_next > p.next_snap)
     ),
     -- One rate per snapshot: the instances' rates summed. An interval
     -- longer than cpu_gap_hours has no rate (an average across an outage
     -- would dilute the day's percentile), nor has a restart interval, and
     -- then neither has the snapshot; nor has a snapshot that lost an
     -- instance (io_lost). Restart intervals stay out of ivl_sec and
     -- max_ivl_sec, as CAPD_CPU_DAILY drops them before its gap test.
     io_snap AS (
        SELECT dbid, con_dbid, series, snap_id,
               TRUNC(MIN(end_time))                              AS day_dt,
               CASE WHEN COUNT(*) = COUNT(rate) AND MAX(lost) IS NULL
                    THEN SUM(rate) END                           AS rate,
               SUM(CASE WHEN is_restart = 'N' THEN ivl_sec END)  AS ivl_sec,
               COUNT(DISTINCT CASE WHEN is_restart = 'N' THEN instance_number END) AS n_inst,
               MAX(CASE WHEN is_restart = 'N' THEN ivl_sec END)  AS max_ivl_sec
        FROM  ( SELECT i.dbid, i.con_dbid, i.series, i.instance_number, i.snap_id,
                       i.end_time, i.ivl_sec, i.is_restart,
                       CASE WHEN i.ivl_sec <= cfg.cpu_gap_hours * 3600 AND i.is_restart = 'N'
                            THEN i.d / i.ivl_sec
                                 / CASE i.series WHEN 'IO_MBPS' THEN 1048576 ELSE 1 END
                       END AS rate,
                       l.snap_id AS lost
                FROM   io_inst i
                LEFT   JOIN io_lost l ON l.dbid = i.dbid AND l.snap_id = i.snap_id
                CROSS  JOIN cap_cfg cfg )
        GROUP  BY dbid, con_dbid, series, snap_id
     ),
     -- covered_sec counts the snapshots with a rate only: a day of one
     -- short interval after a long outage is not a complete day.
     io_day AS (
        SELECT dbid, con_dbid, series, day_dt,
               PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY rate) AS val,
               COUNT(rate)                                        AS n_samples,
               SUM(CASE WHEN rate IS NOT NULL THEN ivl_sec END)
                   / MAX(CASE WHEN rate IS NOT NULL THEN n_inst END) AS covered_sec,
               MAX(max_ivl_sec) / 3600                            AS max_ivl
        FROM   io_snap
        GROUP  BY dbid, con_dbid, series, day_dt
     ),
     -- ---------------- DB_SIZE_GB (M11.3) ----------------
     -- One number per container per day: the sum of every permanent
     -- tablespace's last-of-day used bytes, against the sum of their ceilings.
     -- Excluded tablespaces (M9.5) and UNDO/TEMPORARY are already gone at this
     -- point, so nothing needs re-filtering here.
     size_day AS (
        SELECT dbid, con_dbid,
               'DB_SIZE_GB'                  AS series,
               day_dt,
               SUM(used_bytes)  / 1073741824 AS val,
               SUM(limit_bytes) / 1073741824 AS lim,
               COUNT(*)                      AS n_samples   -- tablespaces summed
        FROM   capd_tbspc_daily
        GROUP  BY dbid, con_dbid, day_dt
     ),
     -- Space usage has no instance_number: the day comes from the snapshot's
     -- earliest end time across instances, as in CAPD_TBSPC_DAILY.
     snap_time AS (
        SELECT dbid, snap_id, MIN(end_interval_time) AS eit
        FROM   capv_snapshot
        GROUP  BY dbid, snap_id
     ),
     -- ---------------- ASM_DG ----------------
     -- A level: the day's last sample. A dismounted group reads total_mb 0
     -- and is skipped.
     -- day_dt is projected in the inline view and grouped as a column, for
     -- the ORA-00979 reason given at redo_day.
     asm_day AS (
        SELECT dbid, con_dbid, series, day_dt,
               MAX(used_mb)  KEEP (DENSE_RANK LAST ORDER BY eit) / 1024 AS val,
               MAX(total_mb) KEEP (DENSE_RANK LAST ORDER BY eit) / 1024 AS lim,
               COUNT(*)                                                AS n_samples
        FROM  ( SELECT a.dbid, a.con_dbid,
                       'ASM_DG:+' || a.group_name AS series,
                       TRUNC(st.eit)              AS day_dt,
                       st.eit,
                       a.total_mb - a.free_mb     AS used_mb,
                       a.total_mb
                FROM   capv_asm_diskgroup a
                JOIN   snap_time st
                  ON   st.dbid = a.dbid AND st.snap_id = a.snap_id
                WHERE  a.total_mb > 0
                  AND  a.free_mb IS NOT NULL )
        GROUP  BY dbid, con_dbid, series, day_dt
     ),
     -- ---------------- TEMP_PEAK / UNDO_PEAK ----------------
     -- Read straight off the seam: CAPD_TBSPC_DAILY drops these contents.
     -- Block size as in CAPD_TBSPC_DAILY (tablespace dim first, datafile
     -- fallback: DBA_HIST_DATAFILE has no tempfiles anyway).
     tu AS (
        SELECT u.dbid, u.con_dbid,
               CASE t.contents WHEN 'TEMPORARY' THEN 'TEMP_PEAK:' ELSE 'UNDO_PEAK:' END
                 || t.tablespace_name                                         AS series,
               TRUNC(st.eit)                                                  AS day_dt,
               u.tablespace_usedsize * COALESCE(t.block_size, b.block_size)   AS used_bytes,
               CASE WHEN u.tablespace_maxsize > 0
                    THEN GREATEST(u.tablespace_maxsize, u.tablespace_size)
                    ELSE u.tablespace_size END
                 * COALESCE(t.block_size, b.block_size)                       AS limit_bytes
        FROM   capv_tbspc_usage u
        JOIN   snap_time st
          ON   st.dbid = u.dbid AND st.snap_id = u.snap_id
        JOIN   capv_tablespace t
          ON   t.dbid = u.dbid AND t.con_dbid = u.con_dbid AND t.tablespace_id = u.tablespace_id
        LEFT   JOIN (SELECT dbid, con_dbid, tablespace_id, MAX(block_size) AS block_size
                     FROM   capv_datafile
                     GROUP  BY dbid, con_dbid, tablespace_id) b
          ON   b.dbid = u.dbid AND b.con_dbid = u.con_dbid AND b.tablespace_id = u.tablespace_id
        WHERE  t.contents IN ('TEMPORARY','UNDO')
     ),
     tu_day AS (
        SELECT dbid, con_dbid, series, day_dt,
               MAX(used_bytes)  / 1073741824 AS val,
               MAX(limit_bytes) / 1073741824 AS lim,
               COUNT(*)                      AS n_samples
        FROM   tu
        WHERE  used_bytes IS NOT NULL
        GROUP  BY dbid, con_dbid, series, day_dt
     ),
     u AS (
        SELECT dbid, con_dbid, series, day_dt, val, lim,
               unit, n_samples,
               CAST(NULL AS NUMBER) AS covered_sec, 'Y' AS is_complete,
               CAST(NULL AS NUMBER) AS max_ivl,
               worst_pct, worst_inst, hwm
        FROM   rl_day
        UNION ALL
        SELECT r.dbid, r.con_dbid, r.series, r.day_dt, r.val, r.lim,
               'GIB_PER_DAY' AS unit, r.n_samples,
               r.covered_sec,
               CASE WHEN r.covered_sec >= cfg.complete_day_pct / 100 * 86400
                    THEN 'Y' ELSE 'N' END,
               r.max_ivl,
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER), CAST(NULL AS NUMBER)
        FROM   redo_day r
        CROSS  JOIN cap_cfg cfg
        UNION ALL
        -- A day whose every interval is a gap has no rate and no row.
        SELECT i.dbid, i.con_dbid, i.series, i.day_dt, i.val,
               CAST(NULL AS NUMBER),
               CASE i.series WHEN 'IOPS' THEN 'IO_PER_SEC' ELSE 'MB_PER_SEC' END,
               i.n_samples,
               i.covered_sec,
               CASE WHEN i.covered_sec >= cfg.complete_day_pct / 100 * 86400
                    THEN 'Y' ELSE 'N' END,
               i.max_ivl,
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER), CAST(NULL AS NUMBER)
        FROM   io_day i
        CROSS  JOIN cap_cfg cfg
        WHERE  i.val IS NOT NULL
        UNION ALL
        SELECT dbid, con_dbid, series, day_dt, val, lim,
               'GIB'         AS unit, n_samples,
               CAST(NULL AS NUMBER), 'Y', CAST(NULL AS NUMBER),
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER), CAST(NULL AS NUMBER)
        FROM   size_day
        UNION ALL
        SELECT dbid, con_dbid, series, day_dt, val, lim,
               'GIB', n_samples, CAST(NULL AS NUMBER), 'Y', CAST(NULL AS NUMBER),
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER), CAST(NULL AS NUMBER)
        FROM   asm_day
        UNION ALL
        SELECT dbid, con_dbid, series, day_dt, val, lim,
               'GIB', n_samples, CAST(NULL AS NUMBER), 'Y', CAST(NULL AS NUMBER),
               CAST(NULL AS NUMBER), CAST(NULL AS NUMBER), CAST(NULL AS NUMBER)
        FROM   tu_day
     )
SELECT u.dbid, u.con_dbid, u.series, u.day_dt, u.val AS value, u.lim AS limit_value,
       u.unit, u.n_samples, u.covered_sec, u.is_complete,
       u.day_dt - LAG(u.day_dt) OVER (PARTITION BY u.dbid, u.con_dbid, u.series
                                      ORDER BY u.day_dt)                      AS day_gap,
       ROUND(u.max_ivl, 2)                                                    AS max_interval_hours,
       CASE
           WHEN u.max_ivl > cfg.cpu_gap_hours THEN 'Y'
           WHEN u.series = 'DB_SIZE_GB'
            AND u.n_samples <> LAG(u.n_samples) OVER (PARTITION BY u.dbid, u.con_dbid, u.series
                                                      ORDER BY u.day_dt) THEN 'Y'
           ELSE 'N'
       END                                                                    AS gap_flag,
       u.worst_pct                                                            AS worst_inst_pct,
       u.worst_inst,
       u.hwm                                                                  AS hwm_value
FROM   u CROSS JOIN cap_cfg cfg;
