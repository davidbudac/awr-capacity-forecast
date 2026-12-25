#!/usr/bin/env bash
# app/dev/sqlplus_parity.sh <SCHEMA> [options] -- proves the SQL*Plus engine
# (app/server/sqlplus) against the real one: runs the repository's drivers in
# SCHEMA through sqlplus on the database host and through runScript() here,
# and compares exit status, terminal output and every spool file byte by byte.
# Only clock readings taken during the run (the report's generation time, the
# stamp in a file name) and durations (Elapsed: lines, the HTML report's
# seconds per block, doctor.sql's age of the newest copy) are masked first, on
# both sides.
# Read-only: no driver or fixture writes to the database.
#
#   app/dev/sqlplus_parity.sh MYSCHEMA
#   app/dev/sqlplus_parity.sh MYSCHEMA --only '^(text|csv)$'
#   --only REGEX   cases to run (default: all; --list names them)
#   --keep DIR     keep both sides' files below DIR
#   --fixtures     compare the scripts of the unit tests instead
#                  (app/test/unit/sqlplus/*/script.sql) and write what sqlplus
#                  printed and what the database answered beside each: the
#                  offline tests replay those. Run it after editing one.
#
# The host is test/lever_env.sh's. This machine reaches the database at
# AWRCAP_PARITY_CONNECT with AWRCAP_PARITY_PASSWORD, or CC_CONNECT and
# CC_OWNER_PW of app/.env.lab (gitignored). The password goes to sqlplus on
# stdin, never on a command line.
# Exit 0 only when every case ran on both sides and nothing differs.
set -eu
cd "$(dirname "$0")/../.."
. test/lever_env.sh
export TEST_SSH TEST_ORAENV
exec node app/dev/sqlplus_parity.ts "$@"
