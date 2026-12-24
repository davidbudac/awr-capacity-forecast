import assert from "node:assert/strict";
import { test } from "node:test";
import { tidyCsv } from "../../server/sqlplus/host.ts";
import { daySecond, wallClock, yearMonth } from "../../server/sqlplus/oracle-database.ts";
import { compileNumberFormat, formatDefault, parseDecimal } from "../../server/sqlplus/number-format.ts";
import { Scanner } from "../../server/sqlplus/scanner.ts";
import { applySet, defaultSettings } from "../../server/sqlplus/settings.ts";
import { bindNames, compilationWarning, feedbackText } from "../../server/sqlplus/sql-text.ts";
import { substitute } from "../../server/sqlplus/substitution.ts";
import { tabify, wrapHard, wrapMessage, wrapOutput, wrapWords } from "../../server/sqlplus/wrap.ts";

const rules = { define: "&", concat: ".", escape: null };
const values: Record<string, string> = { v: "abc", "1": "one", "1abc": "two" };
const replaced = (line: string, extra = {}) => substitute(line, { ...rules, ...extra }, (name) => values[name]);

test("substitution", () => {
  const cases: [string, string][] = [
    ["&v.def &&V x&v..y '&v'", "abcdef abc xabc.y 'abc'"],
    ["&1abc &1 &1.abc", "two one oneabc"],
    ["a & v", "a abc"],
    ["a&%b &", "a&%b &"],
  ];
  for (const [line, text] of cases) assert.deepEqual(replaced(line), { ok: true, text });
  assert.deepEqual(replaced("x &nope y"), { ok: false, missing: "nope" });
  assert.deepEqual(replaced("&v ~v", { define: "~" }), { ok: true, text: "&v abc" });
  assert.deepEqual(replaced("&v", { define: null }), { ok: true, text: "&v" });
  assert.deepEqual(replaced("\\&v &v", { escape: "\\" }), { ok: true, text: "&v abc" });
  assert.deepEqual(replaced("&v.x", { concat: null }), { ok: true, text: "abc.x" });
});

test("numbers without a format fit NUMWIDTH", () => {
  const cases: [string, number, string][] = [
    [".3333333333333333333333333333333333333333", 10, ".333333333"],
    ["123456789012", 10, "1.2346E+11"],
    ["1234567.891", 10, "1234567.89"],
    [".000001234", 10, ".000001234"],
    ["-.000000012345", 10, "-1.235E-08"],
    ["99999.999999", 7, "100000"],
    ["123456789", 5, "#####"],
    ["0", 10, "0"],
  ];
  for (const [text, width, shown] of cases) assert.equal(formatDefault(parseDecimal(text)!, width), shown, text);
});

test("number formats", () => {
  const cases: [string, string, string][] = [
    ["990.0", "1234.5", "######"],
    ["990.0", "-.04", "-0.0"],
    ["S9990.0", "5", "+5.0"],
    ["999,990.99", "1234567.8", "###########"],
    ["999,990.99", "12345.675", "12,345.68"],
    ["FM9990.99", "7.5", "7.5"],
    ["FM9990.99", "7", "7."],
    ["0999", "7", "0007"],
    [".999", "0", ".000"],
    ["9.99EEEE", "12345", "1.23E+04"],
    ["$99.99", "-1.5", "-$1.50"],
    ["999PR", "-12", "<12>"],
    ["TM9", "12345678901234567890123", "12345678901234567890123"],
  ];
  for (const [model, value, shown] of cases) assert.equal(compileNumberFormat(model)!.format(parseDecimal(value)!), shown, model);
  assert.equal(compileNumberFormat("999,990.99")!.width, 11);
  assert.equal(compileNumberFormat("Z9"), null);
});

test("column wrapping", () => {
  assert.deepEqual(wrapHard("aaaaaaaaaa\nbbb ccc", 10), ["aaaaaaaaaa", "", "bbb ccc"]);
  assert.deepEqual(wrapHard("abcdef", 4), ["abcd", "ef"]);
  assert.deepEqual(wrapWords("aaa bbb,ccc-ddd/eee", 10), ["aaa", "bbb,ccc-dd", "d/eee"]);
  assert.deepEqual(wrapWords("  aaa bbbbbbb cc ", 10), ["aaa", "bbbbbbb cc", ""]);
  assert.deepEqual(wrapWords("", 10), [""]);
});

test("DBMS_OUTPUT formats", () => {
  assert.deepEqual(wrapOutput("  aaa bbb", 6, "WRAPPED"), ["  aaa ", "bbb"]);
  assert.deepEqual(wrapOutput("  aaa bbb", 6, "WORD_WRAPPED"), ["aaa", "bbb"]);
  assert.deepEqual(wrapOutput("  aaa bbb", 6, "TRUNCATED"), ["  aaa "]);
  assert.deepEqual(wrapOutput("", 6, "WRAPPED"), [""]);
  assert.deepEqual(wrapOutput("", 6, "WORD_WRAPPED"), []);
});

test("error text wraps one short of LINESIZE", () => {
  assert.deepEqual(wrapMessage("ORA-20001: aa bb\n  cc\n\ndd", 14), ["ORA-20001: aa ", "bb ", "cc ", "dd "]);
});

test("TAB ON replaces blanks up to a stop, but not a single or a trailing one", () => {
  assert.equal(tabify("a        b"), "a\t b");
  assert.equal(tabify("abcdefg h"), "abcdefg h");
  assert.equal(tabify("a          "), "a          ");
});

test("SET applies several options and stops at the first bad one", () => {
  const settings = defaultSettings();
  assert.equal(applySet(settings, new Scanner("define '~' verify off feedback off serveroutput on size unlimited format wrapped")), undefined);
  assert.equal(settings.define, "~");
  assert.equal(settings.feedback, null);
  assert.deepEqual(settings.serverOutput, { on: true, format: "WRAPPED", size: null });
  assert.equal(applySet(settings, new Scanner("PAGESIZE 0 BOGUS 1 LINESIZE 50")), 'SP2-0158: unknown SET option "BOGUS"');
  assert.deepEqual([settings.pageSize, settings.lineSize], [0, 80]);
  assert.equal(applySet(settings, new Scanner("LINESIZE 99999")), "SP2-0267: linesize option 99999 out of range (1 through 32767)");
});

test("bind variables are found outside literals, comments and labels", () => {
  assert.deepEqual(bindNames("BEGIN :a := ':b' || :c; /* :d */ x:=1; -- :e\n y := q'[:f]' || :A; END;"), ["A", "C"]);
  assert.deepEqual(bindNames("CREATE TRIGGER t BEFORE INSERT ON x BEGIN :new.a := 1; END;"), []);
  assert.deepEqual(bindNames("SELECT TO_CHAR(d, 'HH24:MI:SS') FROM t"), []);
});

test("feedback of statements", () => {
  const cases: [string, boolean, number, string][] = [
    ["INSERT INTO t VALUES (1)", false, 1, "1 row created."],
    ["MERGE INTO t USING s ON (1=1)", false, 0, "0 rows merged."],
    ["ALTER SESSION SET a = b", false, 0, "Session altered."],
    ["CREATE GLOBAL TEMPORARY TABLE t (a NUMBER)", false, 0, "Table created."],
    ["CREATE OR REPLACE PACKAGE BODY p AS END;", true, 0, "Package body created."],
    ["CREATE OR REPLACE FORCE VIEW v AS SELECT 1 FROM dual", false, 0, "View created."],
    ["DROP DATABASE LINK l", false, 0, "Database link dropped."],
    ["/* x */ BEGIN NULL; END;", true, 0, "PL/SQL procedure successfully completed."],
    ["COMMIT", false, 0, "Commit complete."],
  ];
  for (const [sql, plsql, rows, text] of cases) assert.equal(feedbackText(sql, plsql, rows), text);
  assert.equal(compilationWarning("CREATE OR REPLACE PACKAGE BODY p AS"), "Warning: Package Body created with compilation errors.");
});

test("CSV files lose the empty first line and a snapshot's SNAP_RUN_ID column", () => {
  assert.equal(tidyCsv('\n"SNAP_RUN_ID","A"\n"12","x"\n12,"y"\n'), '"A"\n"x"\n"y"\n');
  assert.equal(tidyCsv('"A","SNAP_RUN_ID"\n"x","1"\n'), '"A","SNAP_RUN_ID"\n"x","1"\n');
  assert.equal(tidyCsv(""), "");
});

test("a DATE keeps its digits in summer and winter, and in the hour a clock change repeats", (t) => {
  const zone = process.env["TZ"];
  t.after(() => (zone === undefined ? delete process.env["TZ"] : (process.env["TZ"] = zone)));
  process.env["TZ"] = "Europe/Prague";
  assert.equal(new Date(2026, 7, 1).toISOString(), "2026-07-31T22:00:00.000Z");
  // The driver builds a DATE from its parts in the same way.
  assert.equal(wallClock(new Date(2026, 7, 1)), "2026-08-01 00:00:00.000");
  assert.equal(wallClock(new Date(2026, 11, 24, 18, 5, 9)), "2026-12-24 18:05:09.000");
  assert.equal(wallClock(new Date(2026, 9, 25, 2, 30)), "2026-10-25 02:30:00.000");
});

test("an INTERVAL shows the digits its column declares", () => {
  const minutes = (days: number, hours: number, m: number, seconds = 0, fseconds = 0) => ({ days, hours, minutes: m, seconds, fseconds });
  assert.equal(daySecond(minutes(0, 1, 30), { leading: 3, fraction: 0 }), "+000 01:30:00");
  assert.equal(daySecond(minutes(-1, -12, 0), { leading: 9, fraction: 9 }), "-000000001 12:00:00.000000000");
  assert.equal(daySecond(minutes(0, 0, 0, 1, 250_000_000), { leading: 2, fraction: 2 }), "+00 00:00:01.25");
  assert.equal(daySecond(minutes(0, 23, 59, 59, 960_000_000), { leading: 2, fraction: 1 }), "+01 00:00:00.0");
  assert.equal(yearMonth({ years: 0, months: -3 }, { leading: 4, fraction: 0 }), "-0000-03");
});
