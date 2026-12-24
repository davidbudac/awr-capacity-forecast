import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { runOn } from "../../server/sqlplus/run.ts";
import { replaying, type Tape } from "./sqlplus/tape.ts";

// Every directory below ./sqlplus holds a script, what sqlplus 19.27 printed for it
// (expected/) and what the database answered (tape.json), all three recorded by
// `app/dev/sqlplus_parity.sh <SCHEMA> --fixtures`.
const FIXTURES = join(import.meta.dirname, "sqlplus");

function filesBelow(directory: string): Map<string, string> {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(
    files.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [relative(directory, path), readFileSync(path, "utf8")];
    }),
  );
}

for (const { name } of readdirSync(FIXTURES, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  test(`${name}: prints what sqlplus printed`, async () => {
    const root = join(FIXTURES, name);
    const tape = JSON.parse(readFileSync(join(root, "tape.json"), "utf8")) as Tape;
    const outDir = mkdtempSync(join(tmpdir(), "sqlplus_test_"));
    try {
      let terminal = "";
      const onOutput = (chunk: string) => (terminal += chunk);
      const result = await runOn(replaying(tape), { root, script: "script.sql", outDir, onOutput });
      const expected = filesBelow(join(root, "expected"));
      assert.equal(terminal, expected.get("stdout"));
      assert.equal(`${result.exitCode}\n`, expected.get("status"));
      expected.delete("stdout");
      expected.delete("status");
      assert.deepEqual(filesBelow(outDir), expected);
      assert.deepEqual([...new Set(result.spooled)].sort(), [...expected.keys()].sort());
    } finally {
      rmSync(outDir, { recursive: true });
    }
  });
}
