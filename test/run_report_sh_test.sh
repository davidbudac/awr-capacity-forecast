#!/usr/bin/env bash
# test/run_report_sh_test.sh -- report/run_report.sh exit rules, no Oracle.
# A mock sqlplus on PATH stands in for the real one; the wrapper runs in a
# temp copy of the repo so reports/ in the checkout is untouched.
#   1. sqlplus exits 1 (ORA- line printed, clean spool)  -> FAIL, non-zero
#   2. sqlplus exits 0, no ORA- line                     -> OK, exit 0
#   3. sqlplus exits 0 but the session log has an ORA-   -> FAIL, non-zero
#   4. --brief, clean                                   -> OK brief, exit 0
#   5. --brief, ORA- inside the briefing spool          -> FAIL brief, non-zero
#   6. --brief --keep 1                                 -> older cap_brief_*.html rotated away
#   7. --target cdb1 (and with --scope -:5)             -> the name is the drivers' dbid argument
#   8. --target with a bad name, or with --scope 123    -> exit 2, sqlplus never runs
#   9. an alert message quoting an ORA- inside a line (log and spool) -> OK:
#      only an ORA- / SP2- at the start of a line is a SQL*Plus error
#  10. --csv --snapshot                                -> the CSV driver gets SNAPSHOT too
#  11. the connect string goes to sqlplus on stdin (CONNECT), argv is /nolog only
#  12. --keep rotates per stem: another target's reports stay
#  13. an AWRCAP-ERROR line (report_csv.sql's HOST step failed) -> FAIL
#  14. report/csv_tidy.sh: empty first line and a SNAPSHOT file's SNAP_RUN_ID
#      field dropped, LIVE files and empty files kept, a failure named
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/run_report_test.XXXXXX")
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/repo/report" "$T/bin"
cp "$HERE/report/run_report.sh" "$T/repo/report/"

cat > "$T/bin/sqlplus" <<'MOCK'
#!/usr/bin/env bash
call=$(cat)
printf '%s\n' "$*" > "$MOCK_ARGS"
mkdir -p reports
case "$call" in
    *report_csv.sql*)
        if [ -n "${MOCK_WANT_CSV:-}" ]; then
            case "$call" in *"$MOCK_WANT_CSV"*) ;; *) echo "ORA-20999: mock wanted '$MOCK_WANT_CSV' in: $call"; exit 1 ;; esac
        fi
        mkdir -p reports/cap_csv_mock_20990101000000
        [ "${MOCK_MODE:-}" = tidyfail ] && echo "AWRCAP-ERROR: CSV post-processing failed for reports/cap_csv_mock_20990101000000/capr_fit.csv"
        echo "CSV written to: reports/cap_csv_mock_20990101000000"; exit 0 ;;
esac
if [ -n "${MOCK_WANT:-}" ]; then
    case "$call" in *"$MOCK_WANT"*) ;; *) echo "ORA-20999: mock wanted '$MOCK_WANT' in: $call"; exit 1 ;; esac
fi
echo "clean report" > reports/cap_report_mock.txt
case "$call" in
    *report_brief.sql*)
        f=reports/cap_brief_mock_209901010000.html
        case "${MOCK_MODE:-}" in
            briefora) echo "ORA-00942: table or view does not exist" > $f ;;
            quoted)   echo '<li class="warn"><p>No AWR snapshot copied for X: collect failing: ORA-02019: no link</p></li>' > $f ;;
            *)        echo "clean brief" > $f ;;
        esac
        echo "Report written to: $f"; exit 0 ;;
esac
case "${MOCK_MODE:-}" in
    exit1)  echo "ORA-01435: user does not exist"; echo "Report written to: reports/cap_report_mock.txt"; exit 1 ;;
    logora) echo "ORA-65011: Pluggable database does not exist"; echo "Report written to: reports/cap_report_mock.txt"; exit 0 ;;
    quoted) echo "WARN DATA_STALE   No AWR snapshot copied for X; last error: ORA-02019: no link" | tee reports/cap_report_mock.txt
            echo "Report written to: reports/cap_report_mock.txt"; exit 0 ;;
    *)      echo "Report written to: reports/cap_report_mock.txt"; exit 0 ;;
esac
MOCK
chmod +x "$T/bin/sqlplus" "$T/repo/report/run_report.sh"

fails=0
run_case() {  # <name> <mock mode> <want exit: 0|nz|N> <want text> [extra wrapper args] [text the driver call must hold] [text the CSV call must hold]
    # shellcheck disable=SC2086
    out=$(cd "$T/repo" && PATH="$T/bin:$PATH" MOCK_ARGS="$T/sqlplus.args" MOCK_MODE="$2" MOCK_WANT="${6:-}" MOCK_WANT_CSV="${7:-}" report/run_report.sh "/ as sysdba" --schema NOPE ${5:-} 2>&1)
    rc=$?
    ok=1
    case "$3" in
        0)  [ $rc -eq 0 ] || ok=0 ;;
        nz) [ $rc -ne 0 ] || ok=0 ;;
        *)  [ $rc -eq "$3" ] || ok=0 ;;
    esac
    case "$out" in *"$4"*) ;; *) ok=0 ;; esac
    if [ $ok -eq 1 ]; then
        echo "PASS $1 (exit $rc)"
    else
        echo "FAIL $1: exit $rc, wanted $3 and '$4'"
        echo "$out" | sed 's/^/    /'
        fails=$((fails+1))
    fi
}

bash -n "$HERE/report/run_report.sh" || fails=$((fails+1))
run_case "sqlplus exit 1"      exit1  nz "FAIL text"
run_case "clean run"           ok     0  "OK   text"
run_case "ORA- in session log" logora nz "FAIL text"
run_case "brief clean"         ok      0  "OK   brief: reports/cap_brief_mock_209901010000.html" --brief
run_case "ORA- in brief spool" briefora nz "FAIL brief" --brief
run_case "ORA- quoted inside a line" quoted 0 "OK   brief" --brief
run_case "--target reaches the driver"  ok 0 "OK   text" "--target cdb1" "@report/report.sql - - - cdb1 - LIVE"
run_case "--target with --scope -:C"    ok 0 "OK   text" "--target cdb1 --scope -:5" "@report/report.sql - - - cdb1 5 LIVE"
run_case "--target, call check bites"   ok nz "FAIL text" "--target cdb1" "@report/report.sql - - - cdb2 - LIVE"
run_case "--target bad name"            ok 2 "run_report.sh: --target" "--target 1cdb"
run_case "--target without a name"      ok 2 "run_report.sh: --target" "--target"
run_case "--target with --scope dbid"   ok 2 "run_report.sh: --target and a --scope dbid" "--target cdb1 --scope 123"
run_case "--csv --snapshot reaches the CSV driver" ok 0 "OK   csv" "--csv --snapshot" "@report/report.sql - - - - - SNAPSHOT" "@report/report_csv.sql - - SNAPSHOT"
run_case "--csv, failed HOST step"      tidyfail nz "FAIL csv" "--csv"
run_case "connect string on stdin"      ok 0 "OK   text" "" "CONNECT / as sysdba"
if [ "$(cat "$T/sqlplus.args")" = "-S -L /nolog" ]; then
    echo "PASS sqlplus's command line holds no connect string"
else
    echo "FAIL sqlplus's command line: $(cat "$T/sqlplus.args")"
    fails=$((fails+1))
fi
mkdir -p "$T/repo/reports"
touch "$T/repo/reports/cap_brief_mock_202001010000.html" "$T/repo/reports/cap_brief_mock_202101010000.html"
run_case "brief rotation"      ok      0  "OK   brief" "--brief --keep 1"
left=$(cd "$T/repo/reports" && ls cap_brief_*.html)
if [ "$left" = "cap_brief_mock_209901010000.html" ]; then
    echo "PASS brief rotation keeps only the newest"
else
    echo "FAIL brief rotation left: $left"
    fails=$((fails+1))
fi
# Another target's reports and CSV directories, older and newer than the
# mock's stem: --keep 1 keeps the newest of each stem.
touch "$T/repo/reports/cap_brief_CDB_1_202001010000.html" "$T/repo/reports/cap_brief_CDB_1_210001010000.html" \
      "$T/repo/reports/cap_brief_fleet_202001010000.html"
mkdir -p "$T/repo/reports/cap_csv_CDB_1_20200101000000" "$T/repo/reports/cap_csv_CDB_1_20210101000000"
run_case "rotation per stem"   ok      0  "OK   csv" "--brief --csv --keep 1"
left=$(cd "$T/repo/reports" && ls -d cap_brief_*.html cap_csv_* | tr '\n' ' ')
if [ "$left" = "cap_brief_CDB_1_210001010000.html cap_brief_fleet_202001010000.html cap_brief_mock_209901010000.html cap_csv_CDB_1_20210101000000 cap_csv_mock_20990101000000 " ]; then
    echo "PASS rotation keeps the newest of each stem"
else
    echo "FAIL rotation per stem left: $left"
    fails=$((fails+1))
fi
# report/csv_tidy.sh, which report_csv.sql runs with HOST.
D="$T/tidy"; mkdir -p "$D"
printf '\n"SNAP_RUN_ID","KIND","N"\n"12","TBSPC","1"\n12,"CPU",2\n' > "$D/snap.csv"
printf '\n"KIND","N"\n"12","x"\n' > "$D/live.csv"
: > "$D/empty.csv"
sh "$HERE/report/csv_tidy.sh" "$D"; trc=$?
if [ $trc -eq 0 ] && [ "$(cat "$D/snap.csv")" = '"KIND","N"
"TBSPC","1"
"CPU",2' ] && [ "$(cat "$D/live.csv")" = '"KIND","N"
"12","x"' ] && [ ! -s "$D/empty.csv" ] && [ "$(ls "$D")" = "$(printf 'empty.csv\nlive.csv\nsnap.csv')" ]; then
    echo "PASS csv_tidy.sh rewrites the CSV files"
else
    echo "FAIL csv_tidy.sh (exit $trc):"; head "$D"/*.csv | sed 's/^/    /'
    fails=$((fails+1))
fi
chmod 555 "$D"
tout=$(sh "$HERE/report/csv_tidy.sh" "$D" 2>/dev/null); trc=$?
chmod 755 "$D"
if [ $trc -ne 0 ] && printf '%s\n' "$tout" | grep -q '^AWRCAP-ERROR: CSV post-processing failed for .*live.csv'; then
    echo "PASS csv_tidy.sh names a file it cannot rewrite"
elif [ "$(id -u)" = 0 ]; then
    echo "SKIP csv_tidy.sh failure case (root writes anywhere)"
else
    echo "FAIL csv_tidy.sh on a read-only directory: exit $trc, said: $tout"
    fails=$((fails+1))
fi
if [ $fails -eq 0 ]; then
    echo "run_report.sh test: all passed"
else
    echo "run_report.sh test: $fails failed"
    exit 1
fi
