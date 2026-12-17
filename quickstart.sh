#!/usr/bin/env bash
# quickstart.sh -- this database as its own target, the suite, a first report,
# in one command.
#
#   ./quickstart.sh                              # sqlplus / as sysdba (CDB$ROOT)
#   ./quickstart.sh 'sys/pw@//host/svc as sysdba'  # any SYSDBA connect sqlplus accepts
#
# The connect string goes to sqlplus on its standard input (a CONNECT line
# after `sqlplus /nolog`), never on its command line, where ps would show a
# password in it. Give the password inside it: sqlplus reads no prompt here.
#
# Optional environment, passed to quickstart.sql as DEFINEs:
#   CAP_OWNER         the suite owner (default AWRCAP, in the PDB)
#   CAP_READER        the read-only reader (default C##AWRRDR; AWRRDR in a non-CDB)
#   CAP_READER_RESET  Y: give an existing reader a new password (default: keep
#                     it; see target/self.sql)
#   CAP_CONTAINER     the PDB the suite lives in (default: the one open PDB)
#   CAP_SELF_CONNECT  the loopback link's address (default
#                     //<listener host>:<listener port>/<the root's default service>)
#
# Needs sqlplus on PATH (source oraenv first on the DB host) and a SYSDBA
# connection: it creates the reader and a schema-only owner and installs into
# that owner, never into SYS. Runs from the repo directory regardless of
# where you call it from, because the SQL*Plus @@ includes resolve relative to
# the outermost script. Exits non-zero if doctor.sql reports a FAIL or a step
# fails.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

command -v sqlplus >/dev/null 2>&1 || {
  echo "quickstart: sqlplus not found on PATH (on the DB host: . oraenv)" >&2
  exit 1
}
mkdir -p reports

defs=""
define() {
  local name=$1 value=$2 pattern=$3 what=$4
  [[ -z $value ]] && return 0
  [[ $value =~ $pattern ]] || { echo "quickstart: $what" >&2; exit 2; }
  defs+="DEFINE $name = '$value'"$'\n'
}
sql_name='^[A-Za-z][A-Za-z0-9_$#]{0,127}$'
define owner        "${CAP_OWNER:-}"        "$sql_name"    "CAP_OWNER must be a plain SQL name"
define reader       "${CAP_READER:-}"       "$sql_name"    "CAP_READER must be a plain SQL name"
define reader_reset "${CAP_READER_RESET:-}" '^[YyNn]$'     "CAP_READER_RESET must be Y or N"
define container    "${CAP_CONTAINER:-}"    "$sql_name"    "CAP_CONTAINER must be a plain SQL name"
define self_connect "${CAP_SELF_CONNECT:-}" "^[^\"'&]+$"   "CAP_SELF_CONNECT may not contain quotes or &"

[[ $# -eq 0 ]] && set -- / as sysdba
printf 'WHENEVER SQLERROR EXIT FAILURE\nCONNECT %s\n%s@quickstart.sql\nEXIT\n' "$*" "$defs" \
  | sqlplus -S -L /nolog
