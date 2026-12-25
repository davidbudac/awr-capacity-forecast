import type { AlertEventType, AlertRuleInfo, DeliveryInfo, Severity } from "../../shared/domain.ts";
import { SEVERITIES } from "../../shared/domain.ts";
import type { Store, StoredChannel, Waiting } from "../store/store.ts";
import { channelTypes, Refused } from "./channels.ts";
import { alertTitle, type AlertItem, type Message } from "./message.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** The wait after each failed try; the last one repeats until the message is a day old. */
const RETRY_MS = [5 * SECOND, 30 * SECOND, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, 60 * MINUTE];
const GIVE_UP_MS = 24 * 60 * MINUTE;
const rank = (s: Severity) => SEVERITIES.indexOf(s);

/** Alerts a rule sends. An alert that eased or resolved is judged by what it was before. */
export function matchRule(rule: AlertRuleInfo, connectionId: string, item: AlertItem, acked: boolean): boolean {
  if (!rule.enabled || (rule.connectionId !== null && rule.connectionId !== connectionId)) return false;
  if (acked && !rule.includeAcked) return false;
  const loudest = Math.min(rank(item.severity), item.prevSeverity ? rank(item.prevSeverity) : Infinity);
  return loudest <= rank(rule.minSeverity)
    && rule.events.includes(item.event as AlertEventType)
    && (rule.kinds.length === 0 || rule.kinds.includes(item.kind))
    && (rule.targets.length === 0 || rule.targets.some((t) => t.toUpperCase() === item.target.toUpperCase()));
}

/**
 * Sends what is in the outbox. A message is written there before anything is sent and leaves it when its channel took
 * it, so a restart or a channel that is down for hours loses nothing and no other channel hears twice.
 */
export class Dispatcher {
  readonly #store: Store;
  readonly #publicUrl: string | null;
  readonly #retryMs: readonly number[];
  /** By channel: one message at a time each. */
  readonly #sending = new Map<string, Promise<void>>();
  #timer: NodeJS.Timeout | null = null;
  #open = false;
  #closed = false;
  constructor(store: Store, publicUrl: string | null, retryMs: readonly number[] = RETRY_MS) {
    this.#store = store;
    this.#publicUrl = publicUrl;
    this.#retryMs = retryMs;
  }

  start() {
    this.#open = true;
    this.flush();
  }
  /** Lets the messages that are on their way finish, so their outcome is known, but not for long. */
  async stop() {
    this.#open = false;
    if (this.#timer) clearTimeout(this.#timer);
    await Promise.race([Promise.all(this.#sending.values()), new Promise((r) => setTimeout(r, 3000).unref())]);
    this.#closed = true;
  }

  link(path: string): string | null {
    return this.#publicUrl ? `${this.#publicUrl}${path}` : null;
  }

  /** Every new alert event of one repository, through every rule that wants it. One message per rule and channel. */
  queueAlerts(connection: { id: string; name: string }, events: readonly { item: AlertItem; acked: boolean }[]) {
    for (const rule of this.#store.alertRules()) {
      const items = events.filter((e) => matchRule(rule, connection.id, e.item, e.acked)).map((e) => e.item);
      if (items.length) this.queue(rule.channelIds, { about: "alerts", title: alertTitle(items), link: this.link(`/alerts?connection=${connection.id}`), connectionId: connection.id, repository: connection.name, alerts: items }, "rule", rule.name);
    }
  }

  queue(channelIds: readonly string[], m: Message, source: DeliveryInfo["source"], sourceName: string) {
    for (const id of channelIds) if (this.#store.channel(id)?.enabled) this.#store.enqueue(id, m, source, sourceName);
  }

  /** Send everything that is due, one message at a time per channel, and wake up again for the rest. */
  flush() {
    if (this.#timer) clearTimeout(this.#timer);
    if (!this.#open) return;
    const now = Date.now();
    let next = Infinity;
    for (const w of this.#store.heads()) {
      if (this.#sending.has(w.channelId)) continue;
      const due = Date.parse(w.dueAt);
      if (due > now) next = Math.min(next, due);
      else {
        this.#sending.set(w.channelId, this.#deliver(w).finally(() => {
          this.#sending.delete(w.channelId);
          this.flush();
        }));
      }
    }
    if (next < Infinity) this.#timer = setTimeout(() => this.flush(), next - now);
  }

  /** One try, now, past the outbox. Returns what went wrong. */
  async test(channelId: string, m: Message, actor: string): Promise<string | null> {
    const c = this.#store.channel(channelId)!;
    const error = await this.#try(c, m).then(() => null, (e: Error) => e.message);
    this.#note(c, { source: "test", sourceName: actor, message: m }, error === null ? "delivered" : "failed", error);
    return error;
  }

  async #try(c: StoredChannel, m: Message): Promise<void> {
    await channelTypes.get(c.type)!.send(c.config, m);
  }

  #note(c: StoredChannel, w: Pick<Waiting, "source" | "sourceName" | "message">, outcome: DeliveryInfo["outcome"], error: string | null) {
    this.#store.noteChannel(c.id, error);
    this.#store.addDelivery({ channelId: c.id, channelName: c.name, source: w.source, sourceName: w.sourceName, outcome, summary: w.message.title, error });
  }

  async #deliver(w: Waiting): Promise<void> {
    const c = this.#store.channel(w.channelId);
    if (!c?.enabled) return this.#store.dequeue(w.id);
    try {
      await this.#try(c, w.message);
      if (this.#closed) return;
      this.#store.dequeue(w.id);
      this.#note(c, w, "delivered", null);
    } catch (e) {
      if (this.#closed) return;
      const reason = e instanceof Error ? e.message : String(e);
      const wait = this.#retryMs[Math.min(w.tries, this.#retryMs.length - 1)]!;
      const over = e instanceof Refused || Date.now() + wait - Date.parse(w.createdAt) > GIVE_UP_MS;
      if (over) this.#store.dequeue(w.id);
      else this.#store.postpone(w.id, new Date(Date.now() + wait));
      if (over || w.tries === 0) this.#note(c, w, over ? "failed" : "retrying", reason);
      else this.#store.noteChannel(c.id, reason);
    }
  }
}
