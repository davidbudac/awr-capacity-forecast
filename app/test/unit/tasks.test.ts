import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { test } from "node:test";
import { findKind, parseParams, taskKinds, taskTitle } from "../../server/tasks/kinds.ts";
import { zip } from "../../server/tasks/zip.ts";
import { SUITE } from "../support/server.ts";

const parsed = (kind: string, raw: unknown) => parseParams(findKind(kind), raw);

test("every script kind runs a script the suite ships and the build packs", () => {
  const packed = /const SUITE = (\[.*?\]);/s.exec(readFileSync(new URL("../../dev/build.mjs", import.meta.url), "utf8"))![1]!;
  const entries = JSON.parse(packed) as string[];
  for (const k of taskKinds.values()) {
    if (k.runs !== "script") continue;
    const { script } = k.plan(parsed(k.kind, Object.fromEntries(k.params.filter((p) => "required" in p && p.required).map((p) => [p.name, "X"]))));
    assert.ok(existsSync(join(SUITE, script)), `${k.kind}: ${script}`);
    assert.ok(entries.some((e) => script === e || script.startsWith(`${e}/`)), `${script} is not in dev/build.mjs`);
  }
});
test("a report passes the drivers their six positional arguments", () => {
  const k = findKind("report.html");
  assert.ok(k.runs === "script");
  assert.deepEqual(k.plan(parsed("report.html", {})).args, ["-", "-", "AUTO", "-", "-", "SNAPSHOT"]);
  assert.deepEqual(k.plan(parsed("report.html", { topN: 12, target: "CRMPRD", source: "LIVE", container: 42 })).args, ["12", "-", "AUTO", "CRMPRD", "42", "LIVE"]);
});
test("what SQL*Plus or PL/SQL would read as syntax does not get through", () => {
  for (const tablespace of ['USERS"', "A&B", "A\nB", "", "X".repeat(129)]) assert.throws(() => parsed("drill.tablespace", { tablespace }), { code: "bad_params" }, JSON.stringify(tablespace));
  for (const target of ["A B", "1;DROP", "A'--"]) assert.throws(() => parsed("report.html", { target }), { code: "bad_params" }, target);
  const train = findKind("model.train_tablespace");
  assert.ok(train.runs === "database-job");
  assert.equal(train.action(parsed("model.train_tablespace", { tablespace: "O'BRIEN" })), "cap_forecast_ml.train_tablespace('O''BRIEN', NULL);");
});
test("an unknown parameter or value is refused in the form's words", () => {
  assert.throws(() => parsed("report.html", { colour: "red" }), { code: "bad_params" });
  assert.throws(() => parsed("report.html", { topN: 0 }), (e: Error) => e.message.startsWith("Rows per section: "));
  assert.throws(() => findKind("rm.rf"), { code: "not_found" });
});
test("a title names its subject", () => assert.equal(taskTitle(findKind("drill.tablespace"), { tablespace: "USERS" }), "Tablespace drill-down, USERS"));

test("the zip holds each file with its size and content", () => {
  const files = [{ name: "a.csv", data: Buffer.from("day,value\n1,2\n") }, { name: "größe.txt", data: Buffer.from("x".repeat(5000)) }];
  const z = zip(files, new Date(2026, 11, 24, 6, 30));
  const end = z.length - 22;
  assert.equal(z.readUInt16LE(end + 10), 2);
  let at = z.readUInt32LE(end + 16);
  for (const f of files) {
    const [packed, size, nameLength, local] = [z.readUInt32LE(at + 20), z.readUInt32LE(at + 24), z.readUInt16LE(at + 28), z.readUInt32LE(at + 42)];
    assert.equal(z.toString("utf8", at + 46, at + 46 + nameLength), f.name);
    assert.equal(size, f.data.length);
    const body = local + 30 + z.readUInt16LE(local + 26);
    assert.deepEqual(inflateRawSync(z.subarray(body, body + packed)), f.data);
    at += 46 + nameLength;
  }
});
