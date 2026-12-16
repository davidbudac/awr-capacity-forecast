#!/usr/bin/env bash
# test/dbmint_upgrade.sh -- install this checkout over an older release and
# prove the operator's data survives (SYSDBA + CURRENT_SCHEMA, like
# test/dbmint_harness.sh).
#
#   test/dbmint_upgrade.sh <SCHEMA> [--from TAG] [--check-only]
#
#   <SCHEMA>    throwaway fixture schema (CAPX1 etc.). Its current install
#               must be a fixture one: the lever wipes it first.
#   --from TAG  the release to upgrade from (default: v27.0), taken with
#               git archive, so it needs the tag in this clone
#   --check-only  step 5 alone, on the schema as steps 1 to 4 left it (the
#               acknowledged key is read from the last log): to finish a
#               run whose connection dropped during the check
#
# Steps, one SQL*Plus session each:
#   1. wipe     in the schema's fixture install: cap_forecast_ml.drop_all,
#               then every CAP% object and job of the schema (refused when
#               the installed seam is not the fixture one)
#   2. old      the TAG tree: test/fixture_install.sql, install.sql (fixture)
#   3. operate  the TAG tree: knob dtf_warn set to 75 (shipped 90),
#               cap_results.refresh, the first open alert acknowledged
#   4. new      this tree: test/fixture_install.sql, install.sql (fixture)
#   5. check    this tree: no INVALID CAP% object, dtf_warn still 75, the
#               ack still on its state, CAP_CFG_CHECK without a BAD or
#               MISSING row, suite_version this tree's (ddl/05), and a
#               cap_results.refresh over the old run history
# The schema is left on this tree's fixture install, with dtf_warn 75: the
# next test/dbmint_harness.sh run reloads the fixture, and the knob carries
# over a re-install, so reset it there first (UPDATE cap_config SET
# cfg_value = cfg_default WHERE cfg_name = 'dtf_warn').
#
# The host comes from test/lever_env.sh (AWRCAP_TEST_SSH / _PDB / _SID).
# The trees go to ~/awr_cap_<schema>/ (this one, as the harness syncs it)
# and ~/awr_cap_<schema>_from/ (TAG). Refused while the harness has a run on
# the schema. Log: /tmp/dbmint_upgrade_<SCHEMA>.log, its UPGRADE lines are
# echoed at the end. About 15 minutes on dbmint (2 vCPU). Exit 0 when every
# check passed, 1 when one failed or a step failed, 2 usage, 3 sync or the
# host, 4 offline checks.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCHEMA=${1:?schema}; shift
FROM=v27.0; CHECK_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) shift; FROM=${1:?--from needs a tag};;
    --check-only) CHECK_ONLY=1;;
    *) echo "unknown arg $1" >&2; exit 2;;
  esac; shift
done
SCHEMA=$(echo "$SCHEMA" | tr 'a-z' 'A-Z')
REMOTE=awr_cap_$(echo "$SCHEMA" | tr 'A-Z' 'a-z')
OLD=${REMOTE}_from
. "$HERE/test/lever_env.sh"
SSH=$TEST_SSH
LOG=/tmp/dbmint_upgrade_${SCHEMA}.log
VERSION=$(sed -n "s/.*SELECT 'suite_version', *\([0-9.]*\),.*/\1/p" "$HERE/ddl/05_config.sql")
[ -n "$VERSION" ] || { echo "no suite_version seed row in ddl/05_config.sql" >&2; exit 2; }

git -C "$HERE" rev-parse -q --verify "refs/tags/$FROM" >/dev/null \
  || { echo "no tag $FROM in this clone (git fetch --tags)" >&2; exit 2; }
if "$HERE"/test/dbmint_harness.sh "$SCHEMA" --status | grep -q ': running'; then
  echo "refused: the harness has a run on $SCHEMA" >&2; exit 3
fi
"$HERE"/test/check.sh >/dev/null || { echo "offline checks failed (test/check.sh): not syncing"; exit 4; }

TMP=$(mktemp -d) || exit 2
trap 'rm -rf "$TMP"' EXIT
git -C "$HERE" archive "$FROM" | tar -x -C "$TMP" || exit 2
EXCL=(--exclude .git --exclude .claude --exclude reports --exclude '__pycache__'
      --exclude grafana/.ords.env --exclude grafana/ords/config --exclude grafana/.env)
rsync -az --delete -e "$TEST_RSH" "${EXCL[@]}" "$HERE"/ "$TEST_DEST":~/"$REMOTE"/ || exit 3
[ $CHECK_ONLY = 1 ] || rsync -az --delete -e "$TEST_RSH" "$TMP"/ "$TEST_DEST":~/"$OLD"/ || exit 3

PRE="WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = $TEST_PDB;
ALTER SESSION SET CURRENT_SCHEMA = $SCHEMA;
SET SERVEROUTPUT ON SIZE UNLIMITED"

# step <label> <tree dir> <SQL*Plus lines>: one session, stops the lever
# on a non-zero exit.
step() {
  local t0 src
  echo "### $1" | tee -a "$LOG"
  t0=$(date +%s)
  $SSH 'bash -s' <<REMOTE_EOF >> "$LOG" 2>&1
$TEST_ORAENV
cd ~/$2 && sqlplus -S -L / as sysdba <<'SQL'
$PRE
$3
EXIT
SQL
REMOTE_EOF
  src=$?
  echo "### elapsed $(( $(date +%s) - t0 )) s" >> "$LOG"
  if [ $src -ne 0 ]; then
    grep -E '^UPGRADE' "$LOG"
    echo "### $1 failed (exit $src), see $LOG"
    grep -E '^(ORA-|PLS-|SP2-)' "$LOG" | tail -10
    exit 1
  fi
}

if [ $CHECK_ONLY = 1 ]; then
  [ -f "$LOG" ] || { echo "--check-only: no log $LOG of an earlier run" >&2; exit 2; }
  echo "### check only, on the schema as the last run left it" | tee -a "$LOG"
else
: > "$LOG"
echo "upgrade $FROM -> $(git -C "$HERE" rev-parse --short HEAD) (suite_version $VERSION) in $SCHEMA" | tee -a "$LOG"

step "1. wipe the fixture install" "$REMOTE" "DECLARE
    v_mode VARCHAR2(16);
BEGIN
    EXECUTE IMMEDIATE 'SELECT cap_results.deploy_mode FROM dual' INTO v_mode;
    IF v_mode <> 'fixture' THEN
        RAISE_APPLICATION_ERROR(-20001, '$SCHEMA holds a ' || v_mode || ' install, not a fixture one: not wiped.');
    END IF;
    EXECUTE IMMEDIATE 'BEGIN cap_forecast_ml.drop_all; END;';
END;
/
BEGIN
    FOR j IN (SELECT job_name FROM all_scheduler_jobs
              WHERE owner = '$SCHEMA' AND job_name LIKE 'CAP%') LOOP
        DBMS_SCHEDULER.DROP_JOB('\"$SCHEMA\".\"' || j.job_name || '\"', force => TRUE);
    END LOOP;
    FOR o IN (SELECT object_name, object_type FROM all_objects
              WHERE  owner = '$SCHEMA' AND object_name LIKE 'CAP%'
                AND  object_type IN ('TABLE', 'VIEW', 'PACKAGE', 'PROCEDURE', 'FUNCTION',
                                     'TYPE', 'SEQUENCE', 'SYNONYM')
              ORDER  BY DECODE(object_type, 'VIEW', 1, 'PACKAGE', 2, 'TABLE', 3, 4)) LOOP
        BEGIN
            EXECUTE IMMEDIATE 'DROP ' || o.object_type || ' \"$SCHEMA\".\"' || o.object_name || '\"'
                || CASE o.object_type WHEN 'TABLE' THEN ' CASCADE CONSTRAINTS PURGE'
                                      WHEN 'TYPE'  THEN ' FORCE' END;
        EXCEPTION
            WHEN OTHERS THEN IF SQLCODE NOT IN (-942, -4043) THEN RAISE; END IF;
        END;
    END LOOP;
END;
/
SELECT 'UPGRADE wiped: ' || COUNT(*) || ' CAP% objects left' FROM all_objects
WHERE owner = '$SCHEMA' AND object_name LIKE 'CAP%' AND object_type <> 'INDEX';"

step "2. install $FROM" "$OLD" "@test/fixture_install.sql
DEFINE deploy_mode = fixture
@install.sql"

step "3. operate $FROM: a knob, a refresh, an ack" "$OLD" "UPDATE cap_config SET cfg_value = 75 WHERE cfg_name = 'dtf_warn';
COMMIT;
EXEC cap_results.refresh
DECLARE
    v_key VARCHAR2(400);
BEGIN
    SELECT MIN(state_key) INTO v_key FROM cap_alert_state
    WHERE  state <> 'RESOLVED' AND acked_at IS NULL;
    IF v_key IS NULL THEN
        RAISE_APPLICATION_ERROR(-20002, 'no open alert to acknowledge after the refresh');
    END IF;
    cap_results.ack(v_key, p_note => 'upgrade test');
    DBMS_OUTPUT.PUT_LINE('UPGRADE-ACK ' || v_key);
END;
/
SELECT 'UPGRADE from suite_version ' || cfg_value FROM cap_config WHERE cfg_name = 'suite_version';"

step "4. install this tree over it" "$REMOTE" "@test/fixture_install.sql
DEFINE deploy_mode = fixture
@install.sql"
fi

KEY=$(sed -n 's/^UPGRADE-ACK //p' "$LOG" | tail -1)
[ -n "$KEY" ] || { echo "### no acknowledged key in the log"; exit 1; }
QKEY=${KEY//\'/\'\'}

step "5. check" "$REMOTE" "SET FEEDBACK OFF HEADING OFF PAGESIZE 0 LINESIZE 300
DECLARE
    n_fail PLS_INTEGER := 0;
    v_n    NUMBER;
    v_s    VARCHAR2(4000);
    PROCEDURE chk(p_label VARCHAR2, p_ok BOOLEAN, p_got VARCHAR2) IS
    BEGIN
        IF p_ok THEN DBMS_OUTPUT.PUT_LINE('UPGRADE PASS ' || p_label);
        ELSE DBMS_OUTPUT.PUT_LINE('UPGRADE FAIL ' || p_label || ' (got ' || p_got || ')'); n_fail := n_fail + 1;
        END IF;
    END;
BEGIN
    SELECT COUNT(*), LISTAGG(object_name, ',') WITHIN GROUP (ORDER BY object_name)
    INTO   v_n, v_s FROM all_objects
    WHERE  owner = '$SCHEMA' AND object_name LIKE 'CAP%' AND status <> 'VALID';
    chk('no INVALID CAP% object', v_n = 0, v_n || ' ' || v_s);
    SELECT MAX(cfg_value) INTO v_n FROM cap_config WHERE cfg_name = 'dtf_warn';
    chk('knob dtf_warn kept at 75', v_n = 75, TO_CHAR(v_n));
    SELECT COUNT(*) INTO v_n FROM cap_alert_state
    WHERE  state_key = '$QKEY' AND acked_at IS NOT NULL AND ack_note = 'upgrade test';
    chk('ack kept on $QKEY', v_n = 1, TO_CHAR(v_n));
    SELECT COUNT(*), LISTAGG(knob || ' ' || status, ',') WITHIN GROUP (ORDER BY knob)
    INTO   v_n, v_s FROM cap_cfg_check WHERE status <> 'OK';
    chk('CAP_CFG_CHECK has no BAD or MISSING row', v_n = 0, v_n || ' ' || v_s);
    SELECT MAX(cfg_value) INTO v_n FROM cap_config WHERE cfg_name = 'suite_version';
    chk('suite_version = $VERSION', v_n = $VERSION, TO_CHAR(v_n));
    SELECT COUNT(*) INTO v_n FROM cap_run;
    chk('the run history survived (runs before the new refresh >= 1)', v_n >= 1, TO_CHAR(v_n));
    cap_results.refresh;
    SELECT COUNT(*) INTO v_n FROM cap_run WHERE status = 'OK';
    chk('cap_results.refresh over the old history (OK runs >= 2)', v_n >= 2, TO_CHAR(v_n));
    SELECT COUNT(*) INTO v_n FROM cap_alert_state WHERE state_key = '$QKEY' AND acked_at IS NOT NULL;
    DBMS_OUTPUT.PUT_LINE('UPGRADE note: after the refresh the ack is ' || CASE v_n WHEN 1 THEN 'still set' ELSE 'cleared (an escalation or reopen clears it)' END);
    DBMS_OUTPUT.PUT_LINE('UPGRADE RESULT: ' || CASE n_fail WHEN 0 THEN 'PASS' ELSE n_fail || ' FAILED' END);
    IF n_fail > 0 THEN RAISE_APPLICATION_ERROR(-20003, 'upgrade check: ' || n_fail || ' failed'); END IF;
END;
/"

grep -E '^UPGRADE' "$LOG"
echo "log: $LOG"
