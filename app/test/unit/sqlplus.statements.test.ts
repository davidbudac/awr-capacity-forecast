import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseBreaks } from "../../server/sqlplus/breaks.ts";
import { Columns } from "../../server/sqlplus/columns.ts";
import { abbreviates, Scanner } from "../../server/sqlplus/scanner.ts";
import { applySet, defaultSettings } from "../../server/sqlplus/settings.ts";
import { splitStatements, type Statement } from "../../server/sqlplus/statements.ts";

const REPOSITORY = join(import.meta.dirname, "../../..");
const texts = (script: string) => splitStatements(script).map((each) => ("text" in each ? each.text : each.kind));

test("SQL ends at a trailing semicolon or a slash, PL/SQL at a slash only", () => {
  assert.deepEqual(splitStatements("SELECT 1\nFROM dual;\nSELECT 2 FROM dual\n/\nBEGIN\n  NULL;\nEND;\n/\n"), [
    { kind: "sql", text: "SELECT 1\nFROM dual", plsql: false },
    { kind: "sql", text: "SELECT 2 FROM dual", plsql: false },
    { kind: "sql", text: "BEGIN\n  NULL;\nEND;", plsql: true },
  ] satisfies Statement[]);
});

test("a blank line abandons SQL unless SQLBLANKLINES is ON, and never ends PL/SQL", () => {
  const script = "SELECT 1\n\nBEGIN\n\nNULL; END;\n/\nSET SQLBLANKLINES ON\nSELECT 2\n\nFROM dual;\n";
  assert.deepEqual(splitStatements(script).map((each) => each.kind), ["buffered", "sql", "command", "sql"]);
});

test("a comment after the semicolon keeps the statement open", () => {
  assert.deepEqual(texts("SELECT 1 FROM dual; -- one\nWHERE 1 = 1;\n"), ["SELECT 1 FROM dual; -- one\nWHERE 1 = 1"]);
});

test("a hyphen continues a command and the first line of a statement, not an include", () => {
  assert.deepEqual(texts("COLUMN x -\n FORMAT 99\nSELECT 5 -\n FROM dual;\nSELECT 5\n -\n 1 FROM dual;\n@a b -\nPROMPT c\n"), [
    "COLUMN x   FORMAT 99",
    "SELECT 5   FROM dual",
    "SELECT 5\n -\n 1 FROM dual",
    "@a b -",
    "PROMPT c",
  ]);
});

test("remarks and comments between statements are skipped", () => {
  assert.deepEqual(texts("-- a -\nREM b\n/* c\n; d */\n/* e */ SELECT 1 FROM dual;\n/\n"), [" SELECT 1 FROM dual", "run"]);
});

test("a stored unit is PL/SQL however its CREATE is spread, a view is not", () => {
  const units = [
    "CREATE OR REPLACE\nPACKAGE BODY p AS\nBEGIN NULL; END;\n/",
    "create or replace editionable type t as object (n number);\n/",
    "WITH FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END;\nSELECT f FROM dual\n/",
  ];
  for (const unit of units) {
    const [first, ...others] = splitStatements(unit);
    assert.equal(first?.kind === "sql" && first.plsql, true, unit);
    assert.deepEqual(others, []);
  }
  assert.deepEqual(splitStatements("CREATE OR REPLACE VIEW v AS SELECT 1 a FROM dual;").map((each) => each.kind), ["sql"]);
});

function scripts(...paths: string[]): string[] {
  return paths.flatMap((path) =>
    path.includes(".") ? [path] : readdirSync(join(REPOSITORY, path)).filter((name) => /\.(sql|pks|pkb)$/.test(name)).map((name) => `${path}/${name}`),
  );
}

/** The engine refuses what it does not know, so every option a driver uses must be in its tables. */
function optionError(command: string, columns: Columns): string | undefined {
  const args = new Scanner(command);
  const word = args.next()!.text;
  if (abbreviates(word, "SET", 3)) return applySet(defaultSettings(), args);
  if (abbreviates(word, "COLUMN", 3)) return columns.define(args.next()!.text, args, "|");
  if (!abbreviates(word, "BREAK", 3)) return undefined;
  const breaks = parseBreaks(args);
  return typeof breaks === "string" ? breaks : undefined;
}

const KNOWN_COMMAND = /^\s*(?:@|BREAK|CLEAR|COL|DEF|EXEC|EXIT|HOST|PRO|SET|SPO|TIMING|UNDEF|VAR|WHENEVER)/i;

for (const path of scripts("ddl", "ml", "report", "report/sections", "report/html", "repository", "elk/export_capacity.sql", "install.sql", "install_jobs.sql", "uninstall_jobs.sql", "doctor.sql")) {
  test(`${path} splits into complete statements and known commands`, () => {
    const script = readFileSync(join(REPOSITORY, path), "utf8");
    const statements = splitStatements(script);
    const columns = new Columns();
    for (const each of statements) {
      if (each.kind === "command") {
        assert.match(each.text, KNOWN_COMMAND);
        assert.equal(optionError(each.text, columns), undefined, each.text);
      } else assert.equal(each.kind, "sql");
      if (each.kind === "sql") assert.match(each.text, each.plsql ? /;\s*$/ : /[^;\s]\s*$/);
    }
    const slashes = script.split("\n").filter((line) => line.trim() === "/").length;
    assert.equal(statements.filter((each) => each.kind === "sql" && each.plsql).length, slashes);
  });
}
