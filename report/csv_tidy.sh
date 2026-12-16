#!/bin/sh
# report/csv_tidy.sh DIR -- report/report_csv.sql runs it (HOST) on the
# directory it spooled. In every DIR/*.csv it drops an empty first line
# (SQL*Plus 19c starts each CSV spool with one) and, when the header starts
# with "SNAP_RUN_ID" (a SNAPSHOT file: CSV markup ignores NOPRINT), the first
# field of every line, so LIVE and SNAPSHOT files have the view's columns.
# POSIX sh and awk: no sed -i (GNU only). A file it cannot rewrite is left as
# it was and named on a line starting AWRCAP-ERROR; exit 1.
rc=0
for f in "$1"/*.csv; do
    [ -f "$f" ] || continue
    if awk 'NR == 1 && $0 == "" { next }
            !h { h = 1; snap = ($0 ~ /^"SNAP_RUN_ID",/) }
            snap { sub(/^("SNAP_RUN_ID"|"?[0-9]+"?),/, "") }
            { print }' "$f" > "$f.tmp" && mv -f "$f.tmp" "$f"; then
        :
    else
        echo "AWRCAP-ERROR: CSV post-processing failed for $f"
        rm -f "$f.tmp"
        rc=1
    fi
done
exit $rc
