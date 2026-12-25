import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import type { ServerEvent } from "../../shared/domain.ts";
import { Poller } from "../../server/poller.ts";
import type { OracleGateway, Row, Session } from "../../server/oracle/gateway.ts";
import { testServer } from "../support/server.ts";

const EVENT: Row = { event_id: "500001", event: "NEW", severity: "CRIT", prev_severity: null, target: "ECOMPRD", db_pdb: "ECOMPRD/SHOP_PDB", kind: "TBSPC_FULL", series_key: "ORDERS_DATA", state_key: "TBSPC_FULL|1|1|ORDERS_DATA|-", message: "ORDERS_DATA is full in 12 days", at_time: "2026-12-24T01:10:00", acked: "N" };

/** An installed repository whose answers a test can change. */
function repository(t: TestContext) {
  const { services } = testServer(t);
  const { store, bus, dispatcher } = services;
  const id = store.saveConnection(null, { name: "Production", connectString: "db.example.com/pdb1", username: "awrcap", password: "secret", schema: null, readOnly: false });
  const seen: ServerEvent[] = [];
  bus.subscribe((e) => seen.push(e));
  const db = { newest: "400001", rows: [] as Row[], log: 1, broken: null as RegExp | null, refresh: "none" as "none" | "running" | "killed" };
  const query = async (sql: string): Promise<Row[]> => {
    if (db.broken?.test(sql)) throw new Error("ORA-00937: not a single-group group function");
    if (/all_objects/.test(sql)) return ["CAP_CONFIG", "CAPR_RUNS", "CAP_RESULTS", "CAP_REPO"].map((object_name) => ({ object_name, object_type: "VIEW", status: "VALID" }));
    if (/MAX\(event_id\)/.test(sql)) return [{ event_id: db.newest }];
    if (/capr_alert_events/.test(sql)) return db.rows;
    if (/cap_collect_log/.test(sql)) return [{ v: `${db.log}:ECOMPRDY` }];
    if (/capr_runs/.test(sql)) return db.refresh === "none" ? [] : [{ run_id: "7", status: "RUNNING", started_at: "2026-12-24T01:00:00", ended_at: null, as_of_day: "2026-12-24T00:00:00" }];
    return [{ v: "1", schema_name: "AWRCAP" }];
  };
  const exec = async () => { if (db.refresh === "running") throw new Error("ORA-00054: resource busy"); };
  const session = { query, exec, rollback: async () => {}, one: async (sql: string) => (await query(sql))[0] ?? null, raw: { oracleServerVersionString: "19.27.0.0.0" } } as unknown as Session;
  const gateway = { use: (_id: string, _action: string, fn: (s: Session) => Promise<unknown>) => fn(session) } as unknown as OracleGateway;
  return { id, db, store, seen, bus, poller: new Poller(store, gateway, bus, dispatcher) };
}

test("a new connection starts at the present, later events are delivered once", async (t) => {
  const { id, db, store, seen, poller } = repository(t);
  await poller.look(id);
  assert.equal(store.alertCursor(id), "400001");
  Object.assign(db, { newest: "500001", rows: [EVENT], log: 2 });
  await poller.look(id);
  await poller.look(id);
  assert.equal(store.alertCursor(id), "500001");
  assert.deepEqual(seen.filter((e) => e.type === "alert").map((e) => e.title), ["ECOMPRD: ORDERS_DATA"]);
  assert.deepEqual(seen.filter((e) => e.type === "changed").map((e) => e.topics), [["targets"]]);
});

test("alerts are delivered while the change check fails, and the failure is told until it ends", async (t) => {
  const log = mock.method(console, "error", () => {});
  t.after(() => log.mock.restore());
  const { id, db, seen, poller } = repository(t);
  await poller.look(id);
  Object.assign(db, { newest: "500001", rows: [EVENT], broken: /cap_collect_log/ });
  await poller.look(id);
  await poller.look(id);
  assert.equal(seen.filter((e) => e.type === "alert").length, 1);
  assert.match((await poller.status(id)).watchError ?? "", /ORA-00937/);
  assert.equal(log.mock.callCount(), 1);
  db.broken = null;
  await poller.look(id);
  assert.equal((await poller.status(id)).watchError, null);
});

test("a refresh killed from outside is noticed, though its row stays as it was", async (t) => {
  const { id, db, seen, poller } = repository(t);
  db.refresh = "running";
  await poller.look(id);
  await poller.look(id);
  assert.equal(seen.length, 0);
  db.refresh = "killed";
  await poller.look(id);
  assert.deepEqual(seen.filter((e) => e.type === "changed").map((e) => e.topics), [["run"]]);
  assert.equal((await poller.status(id)).lastRun?.status, "STOPPED");
});

test("after a change nobody is told the status from before it", async (t) => {
  const { id, db, bus, poller } = repository(t);
  db.refresh = "running";
  assert.equal((await poller.status(id)).lastRun?.status, "RUNNING");
  db.refresh = "killed";
  assert.equal((await poller.status(id)).lastRun?.status, "RUNNING");
  bus.emit({ type: "changed", connectionId: id, topics: ["run"] });
  assert.equal((await poller.status(id)).lastRun?.status, "STOPPED");
});
