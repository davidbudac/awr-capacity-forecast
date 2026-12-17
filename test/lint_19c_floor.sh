#!/usr/bin/env bash
# test/lint_19c_floor.sh -- the suite runs on Oracle 19c: no syntax of a later
# release in tracked SQL (*.sql) and PL/SQL (*.pkb, *.pks). Comments and
# string literals are not judged (dynamic SQL is, for column types), nor are
# SQL*Plus command lines (PROMPT, SET, ...). It fails on:
#   window-clause     the standalone WINDOW clause (21c): write OVER (...)
#                     inline on every window call
#   if-exists         CREATE / DROP ... IF [NOT] EXISTS (23ai)
#   select-from       a SELECT without a FROM (23ai): SELECT ... FROM dual
#   sql-type          BOOLEAN, VECTOR or JSON as a column type in CREATE /
#                     ALTER TABLE (also in dynamic DDL and add_col calls), or
#                     as a CAST target (21c / 23ai)
#   set-op            EXCEPT, MINUS ALL, INTERSECT ALL (21c)
#   function          BIT_AND_AGG / BIT_OR_AGG / BIT_XOR_AGG, CHECKSUM,
#                     KURTOSIS_* and SKEWNESS_* (21c)
#   object-23ai       CREATE DOMAIN, MLE MODULE / ENV, PROPERTY GRAPH, JSON
#                     DUALITY VIEW, a VALUES row constructor in FROM (23ai)
# select-from counts SELECT and FROM keywords per statement (PL/SQL: per
# ";"), so a subquery without FROM next to a FROM elsewhere goes unseen.
# Exit 1 and list file:line: rule: text per offender.
set -u
cd "$(dirname "$0")/.." || exit 2
. test/repo_files.sh

repo_files '*.sql' '*.pkb' '*.pks' | python3 -c '
import re, sys

PLUS = {"PROMPT", "PRO", "PROM", "PROMP", "REM", "REMARK", "SET", "COLUMN", "COL",
        "DEFINE", "DEF", "UNDEFINE", "UNDEF", "SPOOL", "SPO", "HOST", "ACCEPT", "ACC",
        "TTITLE", "BTITLE", "BREAK", "COMPUTE", "CLEAR", "VARIABLE", "VAR", "PRINT",
        "WHENEVER", "EXEC", "EXECUTE", "START", "CONNECT", "CONN", "DISCONNECT", "EXIT",
        "QUIT", "PAUSE", "SHOW", "DESCRIBE", "DESC", "TIMING", "STORE", "SAVE", "GET",
        "EDIT", "RUN", "LIST", "PASSWORD", "ARCHIVE", "STARTUP", "SHUTDOWN", "RECOVER"}
PLSQL = re.compile(r"\s*(DECLARE|BEGIN|CREATE\s+(OR\s+REPLACE\s+)?(EDITIONABLE\s+|NONEDITIONABLE\s+)?"
                   r"(PACKAGE|PROCEDURE|FUNCTION|TRIGGER|TYPE|LIBRARY))\b", re.I)
PAIR = {"[": "]", "(": ")", "{": "}", "<": ">"}

def scan(text):
    """Returns (code, code_s, cuts): code has comments, string contents and
    SQL*Plus command lines blanked; code_s keeps the strings; cuts are the
    offsets that end a statement (a ";" outside a block, or a lone "/")."""
    n = len(text)
    code = list(text); code_s = list(text); cuts = []
    def blank(a, b, keep_s=False):
        for k in range(a, b):
            if text[k] != "\n":
                code[k] = " "
                if not keep_s: code_s[k] = " "
    i = 0; start = True; block = False
    while i < n:
        if start:
            # a new statement: skip blank space, decide its kind
            m = re.compile(r"[ \t\r\n]*").match(text, i)
            j = m.end()
            if j >= n: break
            eol = text.find("\n", j); eol = n if eol < 0 else eol
            line = text[j:eol]
            word = re.match(r"[@!]|[A-Za-z]+", line)
            w = word.group(0).upper() if word else ""
            if w in ("@", "!") or (w in PLUS and not re.match(r"(EXECUTE|SET)\s+(IMMEDIATE|TRANSACTION|ROLE|CONSTRAINTS?)\b", line, re.I)) or line.strip() == "/":
                blank(j, eol); i = eol; continue
            if line.startswith("--") or line.startswith("/*"):
                pass
            else:
                block = bool(PLSQL.match(line))
                start = False
            i = j
        c = text[i]
        if text.startswith("--", i):
            e = text.find("\n", i); e = n if e < 0 else e
            blank(i, e); i = e; continue
        if text.startswith("/*", i):
            e = text.find("*/", i + 2); e = n if e < 0 else e + 2
            blank(i, e); i = e; continue
        if c in "qQ" and text.startswith("\x27", i + 1) and i + 2 < n and (i == 0 or not (text[i-1].isalnum() or text[i-1] == "_")):
            d = text[i + 2]; close = PAIR.get(d, d) + "\x27"
            e = text.find(close, i + 3); e = n if e < 0 else e + 2
            blank(i + 3, e - 2, keep_s=True); i = e; continue
        if c == "\x27":
            k = i + 1
            while k < n:
                if text[k] == "\x27":
                    if text.startswith("\x27\x27", k): k += 2; continue
                    break
                k += 1
            blank(i + 1, k, keep_s=True); i = k + 1; continue
        if c == "\"":
            e = text.find("\"", i + 1); e = n if e < 0 else e
            i = e + 1; continue
        if c == "\n":
            nl = text.find("\n", i + 1); nl = n if nl < 0 else nl
            if text[i + 1:nl].strip() == "/":
                cuts.append(i + 1); blank(i + 1, nl); i = nl; start = True; block = False; continue
        if c == ";":
            cuts.append(i)
            if not block: start = True
        i += 1
    return "".join(code), "".join(code_s), cuts

RULES = [
    ("window-clause", re.compile(r"\bWINDOW\s+[A-Za-z_][A-Za-z0-9_$#]*\s+AS\s*\(", re.I)),
    ("if-exists",     re.compile(r"\bIF\s+(NOT\s+)?EXISTS\b", re.I)),
    ("set-op",        re.compile(r"\bEXCEPT\b|\b(MINUS|INTERSECT)\s+ALL\b", re.I)),
    ("function",      re.compile(r"\b(BIT_(AND|OR|XOR)_AGG|CHECKSUM|KURTOSIS_(POP|SAMP)|SKEWNESS_(POP|SAMP))\s*\(", re.I)),
    ("object-23ai",   re.compile(r"\bCREATE\s+(OR\s+REPLACE\s+)?(DOMAIN|MLE\s+(MODULE|ENV)|PROPERTY\s+GRAPH|JSON\s+(RELATIONAL\s+)?DUALITY\s+VIEW)\b"
                                 r"|\bFROM\s*\(\s*VALUES\b", re.I)),
]
TABLE_DDL = re.compile(r"\bCREATE\s+((GLOBAL|PRIVATE)\s+TEMPORARY\s+)?TABLE\b|\bALTER\s+TABLE\b|\badd_col\s*\(", re.I)
TYPE_USE  = re.compile(r"\b([A-Za-z_][A-Za-z0-9_$#]*)\s+(BOOLEAN|VECTOR|JSON)\b", re.I)
CAST_TO   = re.compile(r"\bCAST\s*\([^()]*\bAS\s+(BOOLEAN|VECTOR|JSON)\b", re.I)
NOT_TYPE  = {"IS", "NOT", "FORMAT", "RETURNING", "AS"}

bad = 0
def report(f, text, pos, rule):
    global bad
    ln = text.count("\n", 0, pos) + 1
    src = text.splitlines()[ln - 1].strip() if text else ""
    print("lint_19c_floor: %s:%d: %s: %s" % (f, ln, rule, src[:120]))
    bad = 1

for f in sys.stdin.read().split("\n"):
    if not f: continue
    try:
        text = open(f, encoding="utf-8", errors="replace").read()
    except OSError:
        continue
    code, code_s, cuts = scan(text)
    for rule, rx in RULES:
        for m in rx.finditer(code):
            report(f, text, m.start(), rule)
    for m in CAST_TO.finditer(code):
        report(f, text, m.start(), "sql-type")
    edges = [0] + [c + 1 for c in cuts] + [len(code)]
    for a, b in zip(edges, edges[1:]):
        chunk = code[a:b]; chunk_s = code_s[a:b]
        head = chunk.lstrip().upper()
        if not re.match(r"(GRANT|REVOKE|AUDIT|NOAUDIT)\b", head):
            sel = [m.start() for m in re.finditer(r"\bSELECT\b", chunk, re.I)]
            if len(sel) > len(re.findall(r"\bFROM\b", chunk, re.I)):
                report(f, text, a + sel[-1], "select-from")
        if TABLE_DDL.search(chunk_s):
            for m in TYPE_USE.finditer(chunk_s):
                if m.group(1).upper() not in NOT_TYPE:
                    report(f, text, a + m.start(2), "sql-type")
sys.exit(bad)
'
rc=$?
[ $rc = 0 ] && echo "lint_19c_floor: no syntax past 19c"
exit $rc
