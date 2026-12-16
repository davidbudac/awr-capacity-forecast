#!/usr/bin/env bash
# test/dbmint_seam_test.sh -- test the production seam (repository/seam.sql,
# installed as ddl/13 over the CAP_H_* copies) against designed data, in a
# throwaway schema on the test database.
#
#   test/dbmint_seam_test.sh <SCHEMA> [--no-fixture] [--no-install] [--wait-slot [N]]
#   test/dbmint_seam_test.sh <SCHEMA> --attach | --status
#
#   <SCHEMA>      throwaway schema (CAPI1 etc.; the harness's privileges).
#                 Never a repository with targets: test/seam_fixture.sql
#                 deletes every copy row first, and refuses a schema that
#                 holds a target or a copied DBID it did not put there.
#   --no-fixture  skip test/fixture_install.sql (its tables are loaded)
#   --no-install  skip the install too (the repository seam is installed):
#                 reload the copies and test, about a minute
#
# The steps, one SQL*Plus session each, run by test/dbmint_harness.sh
# --sql-only (so the run is detached and --attach / --status / --wait-slot
# and the exit statuses are the harness's; log
# /tmp/dbmint_harness_<SCHEMA>.log, test/check.sh runs first):
#   1. test/fixture_install.sql  the CAP_FIXTURE_* story
#   2. test/seam_install.sql     install.sql with deploy_mode = repository
#   3. test/seam_fixture.sql     the story mapped back into the copies, plus
#                                two designed DBIDs (a CDB, a non-CDB) and
#                                four registered targets
#   4. test/seam_test.sql        the assertions, "RESULT: n passed, m failed",
#                                non-zero exit on a failure
# The host, PDB and ORACLE_SID are the harness's (AWRCAP_TEST_SSH,
# AWRCAP_TEST_PDB, AWRCAP_TEST_SID where the harness reads them).
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCHEMA=${1:?schema}; shift
FIXTURE=1; INSTALL=1; PASS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --no-fixture) FIXTURE=0;;
    --no-install) FIXTURE=0; INSTALL=0;;
    --attach|--status) exec "$HERE/test/dbmint_harness.sh" "$SCHEMA" "$1";;
    --wait-slot) PASS+=(--wait-slot)
      case "${2-}" in ''|*[!0-9]*) ;; *) PASS+=("$2"); shift;; esac;;
    *) echo "unknown arg $1" >&2; exit 2;;
  esac; shift
done
STEPS=()
[ $FIXTURE = 1 ] && STEPS+=(--sql test/fixture_install.sql)
[ $INSTALL = 1 ] && STEPS+=(--sql test/seam_install.sql)
STEPS+=(--sql test/seam_fixture.sql --sql test/seam_test.sql)
exec "$HERE/test/dbmint_harness.sh" "$SCHEMA" --sql-only "${STEPS[@]}" "${PASS[@]+"${PASS[@]}"}"
