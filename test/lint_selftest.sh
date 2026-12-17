#!/usr/bin/env bash
# test/lint_selftest.sh -- the lints catch what they are written to catch.
# Copies test/lint_*.sh and test/repo_files.sh into a scratch git repository,
# plants one file per case (tracked, so the lints judge it), runs one lint
# and checks the outcome: "catch" = exit 1 and the planted path in its
# output, "pass" = exit 0. A lint change that opens a hole fails here. A new
# hole found in a lint is a case below plus the fix. test/lint_secrets.sh
# does not judge this file (it plants literals on purpose).
# Exit 1 and list the cases that went wrong.
set -u
cd "$(dirname "$0")/.." || exit 2
T=$(mktemp -d) || exit 2
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/test"
cp test/lint_*.sh test/repo_files.sh "$T/test/"
cd "$T" || exit 2
git init -q . && : > install.sql && git add install.sql || exit 2

n=0; bad=0
# plant <lint> <catch|pass> <path>: the file's text on stdin
plant() {
  local lint=$1 want=$2 path=$3 out rc ok=0
  mkdir -p "$(dirname "$path")"
  cat > "$path"
  git add -f "$path"
  out=$(bash "test/$lint.sh" 2>&1); rc=$?
  git rm -q -f "$path" >/dev/null
  n=$((n + 1))
  case $want in
    catch) [ $rc -ne 0 ] && grep -qF -- "$path" <<<"$out" && ok=1;;
    pass)  [ $rc -eq 0 ] && ok=1;;
  esac
  if [ $ok = 0 ]; then
    bad=1
    echo "lint_selftest: $lint should $want $path (exit $rc):"
    printf '%s\n' "$out" | sed 's/^/    /'
  fi
}

# ---- lint_dba_hist: PL/SQL files, split names, the 19c aliases ----
plant lint_dba_hist catch ml/plant.pkb <<'X'
SELECT snap_id FROM dba_hist_snapshot;
X
plant lint_dba_hist catch ml/plant.pks <<'X'
CURSOR c IS SELECT * FROM dba_hist_sysstat;
X
plant lint_dba_hist catch ddl/plant_split.sql <<'X'
    EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM dba_' || 'hist_snapshot' INTO v;
X
plant lint_dba_hist catch report/plant_split.py <<'X'
q = "SELECT * FROM dba_" + "hist_osstat"
X
plant lint_dba_hist catch ddl/plant_cdb.sql <<'X'
SELECT * FROM cdb_hist_sysstat;
X
plant lint_dba_hist catch ddl/plant_awr.sql <<'X'
SELECT * FROM awr_pdb_snapshot UNION ALL SELECT * FROM awr_root_snapshot;
X
plant lint_dba_hist pass ddl/plant_ok.sql <<'X'
-- reads dba_hist_snapshot through the seam
SELECT * FROM capv_snapshot;
X
plant lint_dba_hist pass repository/plant.sql <<'X'
SELECT * FROM dba_hist_snapshot;
X

# ---- lint_anom_joins: PL/SQL files ----
plant lint_anom_joins catch ml/plant.pkb <<'X'
SELECT COUNT(*) INTO v FROM capa_anom WHERE dbid = 1;
X
plant lint_anom_joins pass ml/plant.pkb <<'X'
SELECT COUNT(*) INTO v FROM capa_anom_day WHERE dbid = 1;
X

# ---- lint_nullif_args: &&name, a call over lines, PL/SQL files ----
plant lint_nullif_args catch report/plant1.sql <<'X'
SELECT NULLIF(TRIM('&1'), '-') FROM dual;
X
plant lint_nullif_args catch report/plant2.sql <<'X'
SELECT NULLIF(TRIM('&&top_n'), '-') FROM dual;
X
plant lint_nullif_args catch report/plant3.sql <<'X'
SELECT NULLIF(
           UPPER('&2'),
           '-') AS v FROM dual;
X
plant lint_nullif_args pass report/plant4.sql <<'X'
SELECT DECODE(TRIM('&1'), '-', NULL, TRIM('&1')), NULLIF('&1', '-') FROM dual;
X

# ---- lint_secrets: blanks around "=", quoted passwords ----
plant lint_secrets catch tools/plant1.py <<'X'
ords_password = "Hunter2xyz"
X
plant lint_secrets catch tools/plant2.sh <<'X'
echo "conn system/\"Hunter2x\"@pdb1" | sqlplus -s /nolog
X
plant lint_secrets catch tools/plant2.sql <<'X'
conn system/"Hunter2x"@pdb1
X
plant lint_secrets catch tools/plant3.sh <<'X'
sqlplus -s system/Hunter2x@//db:1521/pdb1 @x.sql
X
plant lint_secrets pass tools/plant4.py <<'X'
ords_password = os.environ["ORDS_PASSWORD"]
password = getpass.getpass()
if password == "abcdefgh": pass
X
plant lint_secrets pass tools/plant5.sh <<'X'
sqlplus -s "system/<password>@//db:1521/pdb1"
conn system/"password"@pdb1
X

# ---- lint_lab: workstation paths, private and tailnet addresses ----
plant lint_lab catch docs/plant1.html <<'X'
<pre># from /home/someone/github/awr-capacity-forecast</pre>
X
plant lint_lab catch bench/plant2.sh <<'X'
DB_HOST=192.168.0.10
X
plant lint_lab catch grafana/plant3.md <<'X'
Open http://100.101.12.7:3000/ on the tailnet.
X
plant lint_lab catch docs/plant4.md <<'X'
Grafana: https://box.tail1a2b3c.ts.net/
X
plant lint_lab catch docs/plant5.json <<'X'
{"path": "/Users/someone/projects/x.html"}
X
plant lint_lab pass docs/plant6.md <<'X'
ORACLE_HOME under /home/oracle/product, release 19.27.0.0.250415, //127.0.0.1:1521/cdb1
X

# ---- lint_19c_floor: one case per rule, and what 19c allows ----
plant lint_19c_floor catch ddl/plant_window.sql <<'X'
SELECT a, ROW_NUMBER() OVER w AS rn FROM t WINDOW w AS (ORDER BY a);
X
plant lint_19c_floor catch ddl/plant_exists.sql <<'X'
CREATE TABLE IF NOT EXISTS t (a NUMBER);
X
plant lint_19c_floor catch ddl/plant_nofrom.sql <<'X'
PROMPT Don't let this quote open a string
SELECT 1;
X
plant lint_19c_floor catch ddl/plant_bool.sql <<'X'
BEGIN
    EXECUTE IMMEDIATE 'CREATE TABLE t (flag BOOLEAN)';
END;
/
X
plant lint_19c_floor catch ddl/plant_json.sql <<'X'
CREATE TABLE t (doc JSON);
X
plant lint_19c_floor catch ddl/plant_except.sql <<'X'
SELECT a FROM t EXCEPT SELECT a FROM u;
X
plant lint_19c_floor catch ml/plant_agg.pkb <<'X'
CREATE OR REPLACE PACKAGE BODY p AS
    PROCEDURE x IS v NUMBER; BEGIN SELECT BIT_AND_AGG(a) INTO v FROM t; END;
END;
/
X
plant lint_19c_floor catch ddl/plant_values.sql <<'X'
SELECT * FROM (VALUES (1), (2)) v (a);
X
plant lint_19c_floor pass ddl/plant_ok.sql <<'X'
PROMPT A prompt that says SELECT and isn't SQL
GRANT SELECT ON t TO u;
SELECT 'no FROM; in a string' AS s, EXTRACT(DAY FROM d) AS dd FROM t;
CREATE TABLE t2 (c CLOB CONSTRAINT t2_ck CHECK (c IS JSON));
CREATE OR REPLACE FUNCTION f(p BOOLEAN) RETURN BOOLEAN IS
    v BOOLEAN := TRUE;
BEGIN
    RETURN p AND v;
END;
/
SELECT a, ROW_NUMBER() OVER (ORDER BY a) AS rn FROM t;
X

[ $bad = 0 ] && echo "lint_selftest: $n planted cases, each judged as intended"
exit $bad
