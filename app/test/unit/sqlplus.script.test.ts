import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Database } from "../../server/sqlplus/database.ts";
import { runOn } from "../../server/sqlplus/run.ts";
import type { RunScriptOptions } from "../../server/sqlplus/types.ts";
import { silent } from "./sqlplus/tape.ts";

let base: string;
let root: string;
let outDir: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "sqlplus_test_"));
  root = join(base, "root");
  outDir = join(base, "out");
  for (const directory of [root, outDir, join(root, "sub")]) mkdirSync(directory);
  writeFileSync(join(base, "outside.sql"), "PROMPT escaped\n");
});
afterEach(() => rmSync(base, { recursive: true }));

/** Accepts every statement and remembers what was asked of it. */
function fakeDatabase(calls: string[] = [], overrides: Partial<Database> = {}): Database {
  return {
    ...silent,
    execute: async ({ text }) => {
      calls.push(text);
      return { query: false, rowsAffected: 0, compilationErrors: false };
    },
    outputLines: async () => [],
    commit: async () => void calls.push("<commit>"),
    rollback: async () => void calls.push("<rollback>"),
    ...overrides,
  };
}

async function runText(script: string, options: Partial<RunScriptOptions> = {}, database = fakeDatabase()) {
  writeFileSync(join(root, "main.sql"), script);
  let terminal = "";
  const onOutput = (chunk: string) => (terminal += chunk);
  const result = await runOn(database, { root, outDir, script: "main.sql", onOutput, ...options });
  return { ...result, terminal };
}

test("arguments and defines reach the script; its defines come back", async () => {
  const { terminal, defines } = await runText("DEFINE c = '&a-&2'\nPROMPT &1 &c\n", { args: ["x", "y z"], defines: { A: "b" } });
  assert.equal(terminal, "x b-y z\n");
  assert.equal(defines.get("c"), "b-y z");
});

test("includes start at the root, whoever includes them", async () => {
  writeFileSync(join(root, "sub/one.sql"), "PROMPT one &1\n@@sub/two\n");
  writeFileSync(join(root, "sub/two.sql"), "PROMPT two\n");
  assert.equal((await runText("@sub/one.sql arg\nPROMPT end\n")).terminal, "one arg\ntwo\nend\n");
});

test("an include cannot leave the root", async () => {
  symlinkSync(join(base, "outside.sql"), join(root, "link.sql"));
  const names = ["../outside.sql", join(base, "outside.sql"), "link.sql", "sub/../../outside"];
  const { terminal, errors } = await runText(names.map((name) => `@${name}\n`).join(""));
  assert.equal(errors.length, names.length);
  assert.doesNotMatch(terminal, /escaped/);
});

test("spool files and directories cannot leave the output directory", async () => {
  symlinkSync(base, join(outDir, "link"));
  const { spooled, errors, terminal } = await runText(
    "SPOOL ../a.txt\nSPOOL link/a.txt\nHOST mkdir -p ../made\nHOST mkdir -p deep/er\nSPOOL deep/er/a\nPROMPT in\nSPOOL OFF\n",
  );
  assert.deepEqual(spooled, ["deep/er/a.lst"]);
  assert.equal(readFileSync(join(outDir, "deep/er/a.lst"), "utf8"), "in\n");
  assert.deepEqual([existsSync(join(base, "a.txt")), existsSync(join(base, "made"))], [false, false]);
  assert.equal(errors.filter((line) => line.startsWith("SP2-0606")).length, 2);
  assert.match(terminal, /cannot create directory \.\.\/made/);
});

test("HOST runs two commands and nothing else", async () => {
  const { errors } = await runText(
    `HOST touch ${outDir}/x\nHOST mkdir -p a; touch ${outDir}/x\nHOST mkdir -p a b\nHOST sh -c 'mkdir a'\nHOST\n`,
  );
  assert.equal(errors.length, 5);
  assert.deepEqual([existsSync(join(outDir, "x")), existsSync(join(outDir, "a"))], [false, false]);
});

test("unknown commands and options are errors", async () => {
  const { errors } = await runText("bogus\nSET BOGUS 1\nACCEPT x\nCOLUMN x BOGUS\n");
  assert.deepEqual(errors, [
    'SP2-0042: unknown command "bogus" - rest of line ignored.',
    'SP2-0158: unknown SET option "BOGUS"',
    'SP2-0738: Restricted command "accept" not available',
    'SP2-0158: unknown COLUMN option "BOGUS"',
  ]);
});

test("TERMOUT OFF hides the terminal but keeps the errors", async () => {
  const { errors, terminal } = await runText("SET TERMOUT OFF\nPROMPT hidden\nbogus\nSET TERMOUT ON\nPROMPT shown\n");
  assert.equal(terminal, "shown\n");
  assert.equal(errors.length, 1);
});

test("the end of the script and EXIT commit, EXIT ... ROLLBACK rolls back", async () => {
  for (const [script, code, end] of [["PROMPT a\n", 0, "<commit>"], ["EXIT 3\nPROMPT no\n", 3, "<commit>"], ["EXIT FAILURE ROLLBACK\n", 1, "<rollback>"]] as const) {
    const calls: string[] = [];
    assert.equal((await runText(script, {}, fakeDatabase(calls))).exitCode, code);
    assert.deepEqual(calls, [end]);
  }
});

test("abort breaks the running call, rolls back and rejects with an AbortError", async () => {
  const calls: string[] = [];
  const controller = new AbortController();
  let fail = (_: Error) => {};
  const database = fakeDatabase(calls, {
    execute: () => {
      setImmediate(() => controller.abort());
      return new Promise((_, reject) => (fail = reject));
    },
    break: async () => fail(new Error("ORA-01013")),
  });
  await assert.rejects(runText("SPOOL a.txt\nPROMPT kept\nSELECT 1 FROM dual;\n", { signal: controller.signal }, database), { name: "AbortError" });
  assert.deepEqual(calls, ["<rollback>"]);
  assert.equal(readFileSync(join(outDir, "a.txt"), "utf8"), "kept\n");
  await assert.rejects(runText("PROMPT a\n", { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("a lost session rejects instead of running on", async () => {
  const database = fakeDatabase([], { execute: () => Promise.reject(new Error("NJS-500: connection closed")) });
  await assert.rejects(runText("SELECT 1 FROM dual;\nPROMPT no\n", {}, database), /NJS-500/);
});
