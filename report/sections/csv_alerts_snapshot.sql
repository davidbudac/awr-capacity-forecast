-- report/sections/csv_alerts_snapshot.sql -- report_csv.sql's alert list,
-- SNAPSHOT: CAPR_ALERTS_LATEST (open alerts, an acknowledged one hidden while
-- the ack holds), the list report.sql, report_html.sql and report_brief.sql
-- show under SNAPSHOT, in CAPR_ALERTS's columns (csv_alerts_live.sql).
-- is_current is not kept in the alert state: it comes from the run's
-- CAPR_ALERTS_S row, NULL for an alert inside its resolve grace (the run did
-- not raise it).
SELECT l.severity,
       l.sev_rank,
       l.kind,
       l.dbid,
       l.con_dbid,
       l.db_pdb,
       l.series_key,
       l.day_dt,
       l.value,
       l.threshold,
       l.unit,
       l.message,
       l.baseline_mode,
       l.alert_key,
       l.state_key,
       l.direction,
       l.alarm_threshold,
       (SELECT MAX(s.is_current) FROM capr_alerts_s s
        WHERE  s.alert_key = l.alert_key)                      AS is_current,
       l.first_day,
       l.n_days,
       l.max_z
FROM   capr_alerts_latest l
WHERE  (&cap_sdbid IS NULL OR l.dbid = &cap_sdbid)
  AND  (&cap_scon  IS NULL OR l.con_dbid = &cap_scon)
ORDER  BY l.sev_rank, l.kind, l.db_pdb, l.series_key, l.day_dt;
