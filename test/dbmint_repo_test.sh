#!/usr/bin/env bash
# test/dbmint_repo_test.sh -- cap_repo's deleting writers (purge, rewind,
# remove_target of one DBID, set_address) against closed forms (plan 009).
# Syncs this checkout to the dbmint VM and runs test/repo_purge_test.sql in
# a repository-mode schema of PDB1 as SYSDBA + CURRENT_SCHEMA, over two
# synthetic targets cloned from the schema's own real target.
#
#   test/dbmint_repo_test.sh <SCHEMA> [--source S] [--install | --package]
#
#   <SCHEMA>    a repository schema that may be purged: the test refuses
#               (before any change) when a purge could reach a real copy
#   --source S  schema whose lowest registered DBID is cloned (default:
#               SCHEMA itself, which then must have collected a target)
#   --install   first install deploy_mode = repository into SCHEMA
#   --package   first reload repository/cap_repo.sql only (a code change
#               to cap_repo without a whole install)
#
# PURGE01 is the source's history moved one span (+2 days) back, PURGE02
# one more span back, so both are older than every real copy. Both are
# removed again at the end. Log: /tmp/dbmint_repo_test_<SCHEMA>.log.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCHEMA=${1:?schema}; shift
SRC=""; INSTALL=0; PACKAGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --source) shift; SRC=$1;;
    --install) INSTALL=1;;
    --package) PACKAGE=1;;
    *) echo "unknown arg $1" >&2; exit 2;;
  esac; shift
done
case "$SCHEMA" in
  CAPX2|CAPX3|CAPM[1-6]|CAPDEMO|CAPTEST|AWRCAP|C##*)
    echo "refusing $SCHEMA: not a throwaway purge schema" >&2; exit 2;;
esac
SRC=${SRC:-$SCHEMA}
REMOTE=awr_cap_$(echo "$SCHEMA" | tr 'A-Z' 'a-z')
. "$HERE/test/lever_env.sh"
SSH=$TEST_SSH
LOG=/tmp/dbmint_repo_test_${SCHEMA}.log

python3 "$HERE"/repository/build.py --check || { echo "generated seam stale: not syncing"; exit 4; }
"$HERE"/test/lint_dba_hist.sh >/dev/null || { echo "lint_dba_hist failed: not syncing"; exit 4; }
rsync -az --delete -e "$TEST_RSH" \
  --exclude .git --exclude .claude --exclude reports --exclude '__pycache__' \
  --exclude grafana/.ords.env --exclude grafana/ords/config --exclude grafana/.env \
  "$HERE"/ "$TEST_DEST":~/"$REMOTE"/ || exit 3

run() {   # run <label> <SQL*Plus lines>: one session, exit status of sqlplus
  echo "### $1" >> "$LOG"
  $SSH 'bash -s' <<REMOTE_EOF >> "$LOG" 2>&1
$TEST_ORAENV
cd ~/$REMOTE && sqlplus -S -L / as sysdba <<'SQL'
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = $TEST_PDB;
ALTER SESSION SET CURRENT_SCHEMA = $SCHEMA;
SET SERVEROUTPUT ON SIZE UNLIMITED
$2
EXIT
SQL
REMOTE_EOF
}
fail() { echo "### $1 failed, see $LOG"; grep -E 'RESULT:|FAIL|ORA-|SP2-' "$LOG" | tail -20; exit 1; }
reset="BEGIN cap_repo.remove_target('PURGE01'); EXCEPTION WHEN OTHERS THEN NULL; END;
/
BEGIN cap_repo.remove_target('PURGE02'); EXCEPTION WHEN OTHERS THEN NULL; END;
/"

: > "$LOG"
if [ $INSTALL = 1 ]; then
  run install "DEFINE deploy_mode = repository
@install.sql" || fail install
elif [ $PACKAGE = 1 ]; then
  run package "@repository/cap_repo.sql
SET HEADING OFF FEEDBACK OFF
SELECT 'INVALID ' || object_name || ' ' || object_type FROM all_objects
WHERE  owner = '$SCHEMA' AND object_name = 'CAP_REPO' AND status <> 'VALID';" || fail package
  grep -q '^INVALID ' "$LOG" && fail package
fi
run reset "$reset" || fail reset
run span "SET HEADING OFF FEEDBACK OFF
SELECT 'SPAN ' || CEIL(MAX(CAST(end_interval_time AS DATE)) - MIN(CAST(end_interval_time AS DATE)))
FROM   \"$SRC\".cap_h_snapshot
WHERE  dbid = (SELECT MIN(dbid) FROM \"$SRC\".cap_target_dbid);" || fail span
span=$(sed -n 's/^SPAN //p' "$LOG" | tail -1)
[ -n "$span" ] && [ "$span" -ge 3 ] || fail "span (the source holds '$span' days, 3 or more needed)"
s1=$((span + 2)); s2=$((2 * span + 4))
run synth "@test/repo_synth_target.sql PURGE01 3900000001 $s1 - $SRC
@test/repo_synth_target.sql PURGE02 3900000002 $s2 - $SRC" || fail synth
run test "@test/repo_purge_test.sql"; rc=$?
run cleanup "$reset" || echo "### cleanup failed, see $LOG"
grep -E 'RESULT:|^\* FAIL|ORA-|SP2-' "$LOG"
exit $rc
