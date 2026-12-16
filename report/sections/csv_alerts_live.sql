-- report/sections/csv_alerts_live.sql -- report_csv.sql's alert list, LIVE:
-- every CAPR_ALERTS row in the scope. Its SNAPSHOT twin is
-- csv_alerts_snapshot.sql; the two write the same columns. cap_s is empty
-- here (LIVE); the suffix keeps test/lint_snapshot_reads.sh's rule.
SELECT *
FROM   capr_alerts&cap_s
WHERE  (&cap_sdbid IS NULL OR dbid = &cap_sdbid)
  AND  (&cap_scon  IS NULL OR con_dbid = &cap_scon)
ORDER  BY sev_rank, kind, db_pdb, series_key, day_dt;
