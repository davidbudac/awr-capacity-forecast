#!/usr/bin/env bash
# test/lint_scripts.sh -- every tracked shell and Python script parses.
#   bash -n      each *.sh (sh -n for a #!/bin/sh script)
#   compile      each *.py, compiled in memory (no __pycache__ is written)
#   lint         each *.sh with shellcheck at severity error, when it is installed;
#                without it the line "SKIP shellcheck: not installed" says so
#                (test/check.sh prints SKIP lines of a passing check)
# Exit 1 and list the failures.
set -u
cd "$(dirname "$0")/.." || exit 2
. test/repo_files.sh
rc=0
SH=(); PY=()
while IFS= read -r f; do SH+=("$f"); done < <(repo_files '*.sh')
while IFS= read -r f; do PY+=("$f"); done < <(repo_files '*.py')

for f in "${SH[@]}"; do
  if head -1 "$f" | grep -q '^#!/bin/sh'; then out=$(sh -n "$f" 2>&1); else out=$(bash -n "$f" 2>&1); fi
  [ $? -eq 0 ] || { printf 'lint_scripts: %s does not parse:\n%s\n' "$f" "$out"; rc=1; }
done

if [ ${#PY[@]} -gt 0 ]; then
  python3 - "${PY[@]}" <<'PY' || rc=1
import sys
bad = 0
for f in sys.argv[1:]:
    try:
        compile(open(f, encoding="utf-8").read(), f, "exec")
    except SyntaxError as e:
        print("lint_scripts: %s does not compile: %s" % (f, e))
        bad = 1
sys.exit(bad)
PY
fi

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -S error "${SH[@]}" || { echo "lint_scripts: shellcheck -S error found the errors above"; rc=1; }
  sc="shellcheck -S error"
else
  echo "SKIP shellcheck: not installed"
  sc="no shellcheck"
fi

[ $rc = 0 ] && echo "lint_scripts: ${#SH[@]} shell and ${#PY[@]} Python scripts parse ($sc)"
exit $rc
