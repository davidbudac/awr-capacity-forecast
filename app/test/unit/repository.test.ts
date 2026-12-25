import assert from "node:assert/strict";
import { test } from "node:test";
import type { Row, Session } from "../../server/oracle/gateway.ts";
import { probeStatus } from "../../server/oracle/repository.ts";

/** A repository whose newest run is marked RUNNING. `lock` is what taking the refresh's table answers. */
function session(lock: () => void, after = "RUNNING") {
  const said: string[] = [];
  const row = (sql: string): Row[] =>
    /all_objects/.test(sql) ? ["CAP_CONFIG", "CAPR_RUNS", "CAP_RESULTS"].map((object_name) => ({ object_name, object_type: "VIEW", status: "VALID" }))
    : /run_id = :id/.test(sql) ? [{ status: after }]
    : /capr_runs/.test(sql) ? [{ run_id: "9", status: "RUNNING", started_at: "2026-03-10T01:00:00", ended_at: null, as_of_day: "2026-03-10T00:00:00" }, { run_id: "8", status: "OK", started_at: "2026-03-09T01:00:00", ended_at: "2026-03-09T01:08:00", as_of_day: "2026-03-09T00:00:00" }]
    : [{ v: "27.1", schema_name: "AWRCAP" }];
  return {
    said,
    s: { query: async (sql: string) => row(sql), one: async (sql: string) => row(sql)[0] ?? null, exec: async (sql: string) => { said.push(sql); lock(); }, rollback: async () => { said.push("rollback"); }, raw: { oracleServerVersionString: "19.27.0.0.0" } } as unknown as Session,
  };
}
const lastRun = async (s: Session) => (await probeStatus(s)).lastRun?.status;

test("a run marked RUNNING is alive while its table is locked", async () => {
  assert.equal(await lastRun(session(() => { throw new Error("ORA-00054: resource busy"); }).s), "RUNNING");
  assert.equal(await lastRun(session(() => { throw new Error("ORA-01031: insufficient privileges"); }).s), "RUNNING");
});
test("and was stopped when nobody holds it", async () => {
  const { s, said } = session(() => {});
  assert.equal(await lastRun(s), "STOPPED");
  assert.equal(said.at(-1), "rollback");
});
test("unless it ended between the two looks", async () => {
  assert.equal(await lastRun(session(() => {}, "OK").s), "RUNNING");
});
