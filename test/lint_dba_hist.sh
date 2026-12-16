#!/usr/bin/env bash
# test/lint_dba_hist.sh -- AWR is read in one place (M25): only code under
# repository/ (the seam template, the manifest and cap_repo's probes),
# target/ (the reader's grants and checks), standalone/ (the no-install
# queries), test/ and bench/ names a
# DBA_HIST_* view, plus ddl/13_seam_repository.sql, which repository/build.py
# generates and whose CAP_REPO_SOURCE holds the pull statements. Everything
# else reads the CAPV_* seam. The 19c names of the same data count too:
# CDB_HIST_*, AWR_PDB_*, AWR_ROOT_*, AWR_CDB_*. Judged: SQL, PL/SQL
# (*.pkb, *.pks), shell and Python code; a name split over concatenated
# literals ('dba_' || 'hist_x', "dba_" + "hist_x") is joined first.
# Comments do not count (SQL "--", shell and Python "#" lines), nor do the
# prose files (*.md, *.html, docs/).
# Exit 1 and list the offending lines.
set -u
cd "$(dirname "$0")/.." || exit 2
. test/repo_files.sh
rc=0
AWR='(dba_hist|cdb_hist|awr_pdb|awr_root|awr_cdb)_[a-z]'
# the end of one literal, a concatenation, the start of the next
JOIN="[\"'][[:space:]]*([|][|]|[+])[[:space:]]*[\"']"

while IFS= read -r f; do
  case "$f" in
    repository/*|target/*|standalone/*|test/*|bench/*|docs/*|*.md|*.html) continue;;
    ddl/13_seam_repository.sql) continue;;
  esac
  case "$f" in
    *.sql|*.pkb|*.pks) hits=$(awk -v re="$AWR" '{ sub(/--.*$/, ""); l = tolower($0); gsub(JOIN, "", l) }
                                   l ~ re { print FNR ": " $0 }' JOIN="$JOIN" "$f") ;;
    *.sh|*.py) hits=$(awk -v re="$AWR" '!/^[[:space:]]*#/ { l = tolower($0); gsub(JOIN, "", l); if (l ~ re) print FNR ": " $0 }' JOIN="$JOIN" "$f") ;;
    *) continue;;
  esac
  if [ -n "$hits" ]; then
    echo "$hits" | sed "s|^|lint_dba_hist: $f: |"
    rc=1
  fi
done < <(repo_files '*.sql' '*.pkb' '*.pks' '*.sh' '*.py')

[ $rc = 0 ] && echo "lint_dba_hist: no DBA_HIST_* read outside repository/, target/, standalone/, test/, bench/"
exit $rc
