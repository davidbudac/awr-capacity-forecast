import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDoctor } from "../../web/lib/doctor.ts";

const sections = parseDoctor(readFileSync(new URL("../fixtures/doctor.txt", import.meta.url), "utf8"));
const section = (no: number) => sections.find((s) => s.no === no)!;

test("every numbered section is found, the summary is not one", () => {
  assert.deepEqual(sections.filter((s) => s.no).map((s) => [s.no, s.title]), [[1, "Target schema"], [4, "Privileges to install"], [7, "Readiness per feature"], [10, "Results layer and seam coverage"], [12, "Alert volume"]]);
  assert.ok(!sections.some((s) => s.title === "Summary"));
});
test("a check line gives status, label, detail and the notes under it", () => {
  assert.deepEqual(section(1).items, [{ status: "PASS", label: "current schema", detail: "AWRCAP", notes: ["Sections 2, 3, 5 and 6 check a measured database: run @target/check.sql", "on each target (as SYSDBA in its CDB$ROOT, or in a non-CDB)."] }]);
  assert.equal(section(4).items[1]!.status, "FAIL");
});
test("the readiness table becomes checks", () => {
  assert.deepEqual(section(7).items.map((i) => [i.status, i.label, i.detail]), [["PASS", "trend fit", "37 of 14 days"], ["WARN", "ESM +30 horizon", "37 of 120 days"]]);
});
test("tables and advice are kept as text beside the verdict", () => {
  const s = section(12);
  assert.equal(s.items.length, 1);
  assert.ok(s.text.some((l) => l.includes("UPDATE cap_config SET cfg_value = 29")));
});
test("a finding longer than the script's line is read whole, a blank at the break included", () => {
  const print = (text: string) => text.match(/.{1,200}/g)!.map((l) => l.trimEnd()).join("\n");
  const detail = "memory history not collected (no rows in " + Array.from({ length: 30 }, (_, i) => `CAP_H_COPY_${i}`).join(", ") + ")";
  for (const pad of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const long = "x".repeat(pad) + detail;
    const [s] = parseDoctor(["11. Repository targets", "-".repeat(40), print(`  [WARN] ${"memory CRMPRD".padEnd(30)} ${long}`), `  [PASS] ${"link CRMPRD".padEnd(30)} answers`].join("\n"));
    assert.deepEqual(s!.items.map((i) => i.detail), [long, "answers"]);
    assert.deepEqual(s!.text, []);
  }
});
