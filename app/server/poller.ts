import type { AlertEventType, ChangeTopic, RepositoryStatus, Severity } from "../shared/domain.ts";
import type { EventBus } from "./events.ts";
import { interruption, type AlertItem } from "./notify/message.ts";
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
const REPO_FINGERPRINT = `SELECT (SELECT MAX(log_id) FROM cap_collect_log) || ':'
         || (SELECT LISTAGG(target_name || enabled, ',') WITHIN GROUP (ORDER BY target_name) FROM cap_target) AS v FROM dual`;
const EVENT_BATCH = 500;
const FIRST_LOOK_MS = 2_000;

export class Poller {
  readonly #store: Store;
  readonly #db: OracleGateway;
  readonly #bus: EventBus;
  readonly #dispatcher: Dispatcher;
  readonly #everyMs: number;
  readonly #seen = new Map<string, Map<string, string>>();
  readonly #status = new Map<string, { at: number; status: RepositoryStatus }>();
  readonly #busy = new Set<string>();
  /** Why the last look failed, though the repository answered. */
  readonly #trouble = new Map<string, string>();
  /** Moves when a connection's settings change, so an answer that was on its way from the old address is dropped. */
  readonly #epoch = new Map<string, number>();
  #first: NodeJS.Timeout | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(store: Store, db: OracleGateway, bus: EventBus, dispatcher: Dispatcher, everyMs = 20_000) {
    this.#store = store;
    this.#db = db;
    this.#bus = bus;
    this.#dispatcher = dispatcher;
    this.#everyMs = everyMs;
    // Whoever hears of a change asks for the status next, and must not get the one from before it.
    bus.subscribe((e) => { if (e.type === "changed") this.#status.delete(e.connectionId); });
  }

  /** The first look waits a moment: the desktop shell joins the stream right after the start and must hear it. */
  start() {
    this.#first = setTimeout(() => this.tick(), FIRST_LOOK_MS);
    this.#timer = setInterval(() => this.tick(), this.#everyMs);
  }
  stop() {
    if (this.#first) clearTimeout(this.#first);
    if (this.#timer) clearInterval(this.#timer);
  }
  tick() {
    for (const c of this.#store.connections()) if (c.hasPassword) void this.look(c.id);
  }

  /** What is known about a repository, probed when older than `maxAgeMs`. Never throws: unreachable is an answer. */
  async status(id: string, maxAgeMs = 15_000): Promise<RepositoryStatus> {
    return { ...(await this.#probe(id, maxAgeMs)), watchError: this.#trouble.get(id) ?? null };
  }
  async #probe(id: string, maxAgeMs: number): Promise<RepositoryStatus> {
    const have = this.#status.get(id);
    if (have && Date.now() - have.at < maxAgeMs) return have.status;
    const epoch = this.#epoch.get(id);
    const status = await this.#db.use(id, "status", probeStatus, { timeoutMs: 20_000 }).catch((e: Error) => unreachable(e.message));
    if (this.#epoch.get(id) === epoch) this.#status.set(id, { at: Date.now(), status });
    return status;
  }
  forget(id: string) {
    this.#epoch.set(id, (this.#epoch.get(id) ?? 0) + 1);
    this.#status.delete(id);
    this.#seen.delete(id);
    this.#trouble.delete(id);
  }

  /** Delivers what is new and tells the open pages what changed. One failing does not stop the other. */
  async look(id: string): Promise<void> {
    if (this.#busy.has(id)) return;
    this.#busy.add(id);
    const epoch = this.#epoch.get(id);
    try {
      const status = await this.#probe(id, 0);
      if (!status.reachable || !status.installed) return;
      const results = await Promise.allSettled([this.#deliver(id, epoch), this.#db.use(id, "poll", (s) => this.#compare(id, s, status), { timeoutMs: 30_000 })]);
      if (this.#epoch.get(id) !== epoch) return;
      this.#report(id, [...new Set(results.flatMap((r) => (r.status === "rejected" ? [String((r.reason as Error).message)] : [])))].join(" "));
    } finally {
      this.#busy.delete(id);
    }
  }

  #report(id: string, trouble: string) {
    if (trouble === (this.#trouble.get(id) ?? "")) return;
    if (trouble) this.#trouble.set(id, trouble);
    else this.#trouble.delete(id);
    this.#bus.emit({ type: "changed", connectionId: id, topics: [] });
    if (trouble) console.error(`${this.#store.connection(id)?.name ?? id}: new alerts and changes are not noticed: ${trouble}`);
  }

  async #deliver(id: string, epoch: number | undefined) {
    const fresh = await this.#db.use(id, "alerts", (s) => this.#newEvents(id, s), { timeoutMs: 30_000 });
    const connection = this.#store.connection(id);
    if (!connection || this.#epoch.get(id) !== epoch) return;
    this.#store.db.transaction(() => {
      this.#dispatcher.queueAlerts(connection, fresh.events);
      this.#store.setAlertCursor(id, fresh.upTo);
    });
    this.#dispatcher.flush();
    const loud = interruption(fresh.events.filter((e) => !e.acked).map((e) => e.item));
    if (loud) this.#bus.emit({ type: "alert", connectionId: id, ...loud });
  }

  async #compare(id: string, s: Session, status: RepositoryStatus) {
    const before = this.#seen.get(id);
    const now = new Map<string, string>();
    for (const [topic, sql] of Object.entries({ ...FINGERPRINTS, ...(status.hasRepo ? { targets: REPO_FINGERPRINT } : {}) })) now.set(topic, String((await s.one(sql))?.v ?? ""));
    // A killed refresh leaves its row as it was: only the probe knows.
    now.set("run", `${now.get("run")}:${status.lastRun?.status}`);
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
