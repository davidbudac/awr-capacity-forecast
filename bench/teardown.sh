#!/usr/bin/env bash
# bench/teardown.sh -- undo what setup.sh did.
#
#   ./bench/teardown.sh [--schemas] [--tablespaces] [--awr]
#
# With no flags it does all three, in that order. Destructive: it drops the
# SOE and SH schemas, their tablespaces and the wizard account in the PDB,
# and sets the AWR snapshot settings of CDB$ROOT back to the ones setup.sh
# saved before it changed them (bench/logs/awr_settings.saved). Without that
# file --awr refuses: it never guesses a retention, because a shorter one
# makes MMON purge AWR history. The redo logs (setup.sh --redo) are not
# reversed. The prompt names every change before anything runs.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

do_schemas=0; do_tbs=0; do_awr=0
if [[ $# -eq 0 ]]; then do_schemas=1; do_tbs=1; do_awr=1; fi
for a in "$@"; do
    case "$a" in
        --schemas)     do_schemas=1 ;;
        --tablespaces) do_tbs=1 ;;
        --awr)         do_awr=1 ;;
        *) echo "unknown flag: $a" >&2; exit 2 ;;
    esac
done

if [[ $do_awr -eq 1 ]]; then
    if [[ ! -f "$AWR_SAVED" ]]; then
        echo "bench: no saved AWR settings ($AWR_SAVED), so --awr would have to guess." >&2
        echo "Set them by hand (DBMS_WORKLOAD_REPOSITORY.MODIFY_SNAPSHOT_SETTINGS), or run" >&2
        echo "./bench/teardown.sh --schemas --tablespaces." >&2
        exit 2
    fi
    # shellcheck disable=SC1090
    source "$AWR_SAVED"
    [[ "${AWR_INTERVAL_MIN:-}" =~ ^[0-9]+$ && "${AWR_RETENTION_MIN:-}" =~ ^[0-9]+$ && "${AWR_DBID:-}" =~ ^[0-9]+$ ]] \
        || { echo "bench: $AWR_SAVED is incomplete" >&2; exit 2; }
fi

echo "This changes the database on $DBMINT_SSH_HOST (ORACLE_SID $DBMINT_ORACLE_SID):"
[[ $do_schemas -eq 1 ]] && echo "  - drops the schemas $SOE_USER and $SH_USER with their data (oewizard / shwizard -drop, $CONNECT_STRING)"
[[ $do_tbs -eq 1 ]]     && echo "  - drops the tablespaces SOETBS and SHTBS with their datafiles, and the user $BENCH_ADMIN_USER, in $DBMINT_PDB"
[[ $do_awr -eq 1 ]]     && echo "  - sets the AWR snapshot settings (CDB\$ROOT, dbid $AWR_DBID) to interval $AWR_INTERVAL_MIN min, retention $AWR_RETENTION_MIN min, as saved on $AWR_HOST"
echo "  Not changed: the redo logs."
read -r -p "Type YES to continue: " ans
[[ "$ans" == "YES" ]] || { echo "aborted"; exit 1; }

if [[ $do_schemas -eq 1 ]]; then
    log "dropping $SOE_USER and $SH_USER"
    "$SWINGBENCH_HOME/bin/oewizard" -cl -drop -cs "$CONNECT_STRING" -dt thin \
        -dba "$BENCH_ADMIN_USER" -dbap "$BENCH_ADMIN_PASS" -u "$SOE_USER" -p "$SOE_PASS" || true
    "$SWINGBENCH_HOME/bin/shwizard" -cl -drop -cs "$CONNECT_STRING" -dt thin \
        -dba "$BENCH_ADMIN_USER" -dbap "$BENCH_ADMIN_PASS" -u "$SH_USER" -p "$SH_PASS" || true
fi

[[ $do_tbs -eq 1 ]] && { log "dropping tablespaces + wizard account"; \
    run_sql_pdb "$BENCH_DIR/teardown.sql" "admin_user=$BENCH_ADMIN_USER"; }

if [[ $do_awr -eq 1 ]]; then
    log "restoring AWR settings ($AWR_INTERVAL_MIN min / $AWR_RETENTION_MIN min)"
    sql_root_inline <<SQL
DECLARE
    v_dbid NUMBER;
BEGIN
    SELECT dbid INTO v_dbid FROM v\$database;
    IF v_dbid <> $AWR_DBID THEN
        RAISE_APPLICATION_ERROR(-20001, 'dbid ' || v_dbid || ' is not the saved $AWR_DBID: not restored');
    END IF;
    DBMS_WORKLOAD_REPOSITORY.MODIFY_SNAPSHOT_SETTINGS(interval => $AWR_INTERVAL_MIN, retention => $AWR_RETENTION_MIN);
    DBMS_OUTPUT.PUT_LINE('AWR settings restored');
END;
/
SQL
    mv "$AWR_SAVED" "$AWR_SAVED.restored"
fi

log "teardown done"
