#!/usr/bin/env bash
# test/lint_lab.sh -- no tracked file names the author's lab.
# The repository is public. A workstation path, a private or tailnet address
# or a lab host name in a tracked file reads as one person's setup and maps
# their network. Examples use placeholders (db-prod-01.example.com,
# <host>, 1234567890). Fails on:
#   home path        /home/<user>/... or /Users/<user>/... (/home/oracle,
#                    the Oracle software owner's home, is allowed)
#   private address  10.x.x.x, 172.16-31.x.x, 192.168.x.x and 100.64-127.x.x
#                    (the shared range Tailscale and carrier NAT use)
#   tailnet name     <machine>.<tailnet>.ts.net
#   local patterns   one extended regular expression per line in
#                    test/lab_patterns.local (gitignored, optional): the lab's
#                    host names, DBIDs and the like, which a tracked file
#                    must not spell out, so not even this one does.
# Not judged: this file and test/lint_selftest.sh (they name the patterns),
# binary files. The default of the test levers (test/lever_env.sh names the
# author's VM by its ssh alias) is not an address and passes.
# Exit 1 and list file:line:match per offender.
set -u
cd "$(dirname "$0")/.." || exit 2
. test/repo_files.sh
list=$(mktemp)
trap 'rm -f "$list"' EXIT
repo_files '*' \
  | grep -vE '^(test/lint_lab\.sh|test/lint_selftest\.sh|test/lab_patterns\.local|LAB\.md)$' \
  | grep -vE '(^|/)\.env$' > "$list"

O='[0-9]{1,3}'
pat="(/home/[a-z_][a-z0-9_.-]*/|/Users/[A-Za-z][A-Za-z0-9_.-]*/)"
pat="$pat|(^|[^0-9.])(10\.$O\.$O\.$O|192\.168\.$O\.$O|172\.(1[6-9]|2[0-9]|3[01])\.$O\.$O"
pat="$pat|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.$O\.$O)([^0-9.]|$)"
pat="$pat|[A-Za-z0-9-]+\.[A-Za-z0-9-]+\.ts\.net"
if [ -f test/lab_patterns.local ]; then
  while IFS= read -r p; do
    case "$p" in ''|'#'*) continue;; esac
    pat="$pat|$p"
  done < test/lab_patterns.local
fi

hits=$(tr '\n' '\0' < "$list" | xargs -0 grep -n -H -I -E -e "$pat" -- 2>/dev/null \
       | grep -vE '^[^:]+:[0-9]+:.*/home/oracle/' )
# A line that names /home/oracle and something else is judged without it.
hits2=$(tr '\n' '\0' < "$list" | xargs -0 grep -n -H -I -E -e '/home/oracle/' -- 2>/dev/null \
        | sed 's|/home/oracle/||g' | grep -E -e "$pat")
hits=$(printf '%s\n%s\n' "$hits" "$hits2" | grep . | sort -u)
n=$(grep -c . "$list")
if [ -n "$hits" ]; then
  echo "FAIL lab details in tracked files ($n files read):"
  printf '%s\n' "$hits" | sed 's/^/  /'
  exit 1
fi
echo "OK   no lab path, private address or lab name in $n tracked files"
