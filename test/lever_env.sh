# shellcheck shell=bash
# test/lever_env.sh -- sourced by the test levers that run on a database
# host (test/dbmint_*.sh, test/standalone_test.sh, test/snapshot_parity.sh):
# where that host is. The defaults are the author's lab VM; set these to run
# the levers against your own 19c:
#
#   AWRCAP_TEST_SSH  the ssh command line that reaches the database host as
#                    the oracle software owner, destination last
#                    (default: ssh -p 2200 oracle@dbmint)
#   AWRCAP_TEST_PDB  the PDB the test schemas live in (default: PDB1)
#   AWRCAP_TEST_SID  the ORACLE_SID oraenv takes on the host (default: cdb1)
#
# The levers run SQL*Plus there as "/ as sysdba" with CONTAINER and
# CURRENT_SCHEMA set, and rsync the tree over the same ssh command.
# Sets: TEST_SSH (the command), TEST_RSH (it without the destination: the
# rsync transport), TEST_DEST (user@host), TEST_PDB, TEST_SID and
# TEST_ORAENV (the line that sets the Oracle environment on the host).
AWRCAP_TEST_SSH=${AWRCAP_TEST_SSH:-ssh -p 2200 oracle@dbmint}
AWRCAP_TEST_PDB=${AWRCAP_TEST_PDB:-PDB1}
AWRCAP_TEST_SID=${AWRCAP_TEST_SID:-cdb1}
TEST_SSH=$AWRCAP_TEST_SSH
TEST_DEST=${TEST_SSH##* }
TEST_RSH=${TEST_SSH% *}
[ "$TEST_RSH" = "$TEST_SSH" ] && TEST_RSH=ssh
TEST_PDB=$AWRCAP_TEST_PDB
TEST_SID=$AWRCAP_TEST_SID
TEST_ORAENV="export ORACLE_SID=$TEST_SID; export ORAENV_ASK=NO; . oraenv >/dev/null 2>&1"
export AWRCAP_TEST_SSH AWRCAP_TEST_PDB AWRCAP_TEST_SID
