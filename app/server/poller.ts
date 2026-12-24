import type { AlertEventType, ChangeTopic, RepositoryStatus, Severity } from "../shared/domain.ts";
import type { EventBus } from "./events.ts";
import type { AlertItem } from "./notify/message.ts";
import type { Dispatcher } from "./notify/dispatcher.ts";
import type { OracleGateway, Session } from "./oracle/gateway.ts";
import { IN_SUITE_JOBS, probeStatus, unreachable } from "./oracle/repository.ts";
import type { Store } from "./store/store.ts";

/** One value per topic: when it moved since the last look, pages showing that topic reload. All cheap table reads. */
const FINGERPRINTS: Partial<Record<ChangeTopic, string>> = {
  run: "SELECT MAX(run_id) || ':' || MAX(status) KEEP (DENSE_RANK LAST ORDER BY run_id) AS v FROM cap_run",
  alerts: "SELECT COUNT(*) || ':' || SUM(CASE state WHEN 'OPEN' THEN 1 END) || ':' || TO_CHAR(MAX(acked_at), 'YYYYMMDDHH24MISS') || ':' || COUNT(ack_until) || ':' || MAX(last_run_id) AS v FROM cap_alert_state",
  jobs: `SELECT LISTAGG(job_name || enabled || state || run_count, ',') WITHIN GROUP (ORDER BY job_name) AS v FROM all_scheduler_jobs
         WHERE owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AND job_name ${IN_SUITE_JOBS}`,
  models: "SELECT COUNT(*) || ':' || TO_CHAR(MAX(trained_at), 'YYYYMMDDHH24MISS') || ':' || TO_CHAR(MAX(failed_at), 'YYYYMMDDHH24MISS') AS v FROM cap_ml_model",
};
const REPO_FINGERPRINT = "SELECT MAX(log_id) || ':' || (SELECT LISTAGG(target_name || enabled, ',') WITHIN GROUP (ORDER BY target_name) FROM cap_target) AS v FROM cap_collect_log";
const EVENT_BATCH = 500;

export class Poller {
  readonly #store: Store;
  readonly #db: OracleGateway;
  readonly #bus: EventBus;
  readonly #dispatcher: Dispatcher;
  readonly #everyMs: number;
  readonly #seen = new Map<string, Map<string, string>>();
  readonly #status = new Map<string, { at: number; status: RepositoryStatus }>();
  readonly #busy = new Set<string>();
  /** Moves when a connection's settings change, so an answer that was on its way from the old address is dropped. */
  readonly #epoch = new Map<string, number>();
  #timer: NodeJS.Timeout | null = null;

  constructor(store: Store, db: OracleGateway, bus: EventBus, dispatcher: Dispatcher, everyMs = 20_000) {
    this.#store = store;
    this.#db = db;
    this.#bus = bus;
    this.#dispatcher = dispatcher;
    this.#everyMs = everyMs;
  }

  start() {
    this.#timer = setInterval(() => this.tick(), this.#everyMs);
    this.tick();
  }
  stop() {
    if (this.#timer) clearInterval(this.#timer);
  }
  tick() {
    for (const c of this.#store.connections()) if (c.hasPassword) void this.look(c.id);
  }

  /** What is known about a repository, probed when older than `maxAgeMs`. Never throws: unreachable is an answer. */
  async status(id: string, maxAgeMs = 15_000): Promise<RepositoryStatus> {
    const have = this.#status.get(id);
    if (have && Date.now() - have.at < maxAgeMs) return have.status;
    const epoch = this.#epoch.get(id);
    const status = await this.#db.use(id, "status", probeStatus, { timeoutMs: 20_000 }).catch((e: Error) => unreachable(e.message));
    if (this.#epoch.get(id) === epoch) this.#status.set(id, { at: Date.now(), status });
    return status;
  }
  lastStatus = (id: string): RepositoryStatus | null => this.#status.get(id)?.status ?? null;
  forget(id: string) {
    this.#epoch.set(id, (this.#epoch.get(id) ?? 0) + 1);
    this.#status.delete(id);
    this.#seen.delete(id);
  }

  async look(id: string): Promise<void> {
    if (this.#busy.has(id)) return;
    this.#busy.add(id);
    const epoch = this.#epoch.get(id);
    try {
      const status = await this.status(id, 0);
      if (!status.reachable || !status.installed) return;
      const fresh = await this.#db.use(id, "poll", async (s) => {
        await this.#compare(id, s, status.hasRepo);
        return this.#newEvents(id, s);
      }, { timeoutMs: 30_000 });
      const connection = this.#store.connection(id);
      if (!connection || this.#epoch.get(id) !== epoch) return;
      this.#store.db.transaction(() => {
        this.#dispatcher.queueAlerts(connection, fresh.events);
        this.#store.setAlertCursor(id, fresh.upTo);
      });
      this.#dispatcher.flush();
      for (const { item: e, acked } of fresh.events) {
        if (!acked) this.#bus.emit({ type: "alert", connectionId: id, severity: e.severity, event: e.event, title: `${e.target}: ${e.series}`, message: e.message, stateKey: e.stateKey });
      }
    } catch {
      this.#status.delete(id);
    } finally {
      this.#busy.delete(id);
    }
  }

  async #compare(id: string, s: Session, hasRepo: boolean) {
    const before = this.#seen.get(id);
    const now = new Map<string, string>();
    for (const [topic, sql] of Object.entries({ ...FINGERPRINTS, ...(hasRepo ? { targets: REPO_FINGERPRINT } : {}) })) now.set(topic, String((await s.one(sql))?.v ?? ""));
    this.#seen.set(id, now);
    if (!before) return;
    const topics = [...now].filter(([t, v]) => before.get(t) !== v).map(([t]) => t as ChangeTopic);
    if (topics.length) this.#bus.emit({ type: "changed", connectionId: id, topics });
  }

  /** Alert events after the stored position. A first look starts at the present. */
  async #newEvents(id: string, s: Session): Promise<{ events: { item: AlertItem; acked: boolean }[]; upTo: string }> {
    const cursor = this.#store.alertCursor(id);
    const max = String((await s.one("SELECT NVL(MAX(event_id), 0) AS event_id FROM cap_alert_event"))!.event_id);
    // A position above the newest event: the results were reset, start over from here.
    if (cursor === null || BigInt(max) <= BigInt(cursor)) return { events: [], upTo: max };
    const rows = await s.query(
      `SELECT * FROM (SELECT e.*, NVL((SELECT MAX(c.target_name) FROM capv_target c WHERE c.dbid = e.dbid), e.db_pdb) AS target
                      FROM capr_alert_events e WHERE e.event_id > TO_NUMBER(:after) AND e.event_id <= TO_NUMBER(:upto) ORDER BY e.event_id) WHERE ROWNUM <= :lim`,
      { after: cursor, upto: max, lim: EVENT_BATCH });
    const events = rows.map((r) => ({
      acked: r.acked === "Y",
      item: {
        eventId: String(r.event_id), event: r.event as AlertEventType, severity: r.severity as Severity, prevSeverity: (r.prev_severity as Severity) ?? null, target: String(r.target),
        database: String(r.db_pdb), kind: String(r.kind), series: String(r.series_key), stateKey: String(r.state_key), message: String(r.message ?? ""), at: String(r.at_time),
      } satisfies AlertItem,
    }));
    return { events, upTo: rows.length === EVENT_BATCH ? events.at(-1)!.item.eventId : max };
  }
}
