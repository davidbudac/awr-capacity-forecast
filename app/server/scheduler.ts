import { Cron } from "croner";
import { isDone, type ScheduleInfo, type TaskInfo } from "../shared/domain.ts";
import { AppError } from "./errors.ts";
import type { EventBus } from "./events.ts";
import type { Dispatcher } from "./notify/dispatcher.ts";
import type { Store, StoredSchedule } from "./store/store.ts";
import type { TaskRunner } from "./tasks/runner.ts";

/** Five-field cron, evaluated in the schedule's own time zone. Throws what is wrong with it. */
export function nextRuns(cron: string, timezone: string, n: number, from: Date = new Date()): Date[] {
  try {
    return new Cron(cron, { timezone, mode: "5-part", paused: true }).nextRuns(n, from);
  } catch (e) {
    throw new AppError(422, "bad_schedule", e instanceof Error ? e.message.replace(/^CronPattern: /, "") : String(e));
  }
}

/** Fires the app's schedules. The repository's own jobs keep running in DBMS_SCHEDULER whether or not this process does. */
export class Scheduler {
  readonly #store: Store;
  readonly #runner: TaskRunner;
  readonly #dispatcher: Dispatcher;
  readonly #crons = new Map<string, Cron>();
  constructor(store: Store, runner: TaskRunner, dispatcher: Dispatcher, bus: EventBus) {
    this.#store = store;
    this.#runner = runner;
    this.#dispatcher = dispatcher;
    // Not tied to the start of the task: a database job may end after a restart of this process.
    bus.subscribe((e) => {
      if (e.type === "task" && isDone(e.task.state) && e.task.scheduleId) void this.#after(e.task);
    });
  }

  /** Bring the timers in line with the stored schedules. */
  reload() {
    this.stop();
    for (const s of this.#store.schedules()) {
      if (s.enabled) this.#crons.set(s.id, new Cron(s.cron, { timezone: s.timezone, mode: "5-part" }, () => void this.fire(s.id)));
    }
  }

  stop() {
    for (const c of this.#crons.values()) c.stop();
    this.#crons.clear();
  }

  info(s: StoredSchedule): ScheduleInfo {
    const last = this.#store.tasks({ scheduleId: s.id, limit: 1 })[0];
    return {
      ...s, nextRunAt: this.#crons.get(s.id)?.nextRun()?.toISOString() ?? null,
      lastTask: last ? { id: last.id, state: last.state, endedAt: last.endedAt } : null,
    };
  }

  /** Run a schedule now: on its hour, or because someone asked. Returns the started task, null when it could not start. */
  fire(id: string, actor?: string): TaskInfo | null {
    const s = this.#store.schedule(id);
    if (!s) return null;
    try {
      return this.#runner.submit({ connectionId: s.connectionId, kind: s.kind, params: s.params, trigger: "schedule", scheduleId: s.id, actor: actor ?? `schedule ${s.name}` });
    } catch (e) {
      if (actor) throw e;
      const reason = e instanceof Error ? e.message : String(e);
      this.#store.addAudit(`schedule ${s.name}`, "schedule skipped", s.connectionId, reason);
      return null;
    }
  }

  async #after(t: TaskInfo): Promise<void> {
    const s = this.#store.schedule(t.scheduleId!);
    if (!s || t.state === "cancelled") return;
    const ok = t.state === "ok";
    const connection = this.#store.connection(s.connectionId);
    this.#dispatcher.queue(s.channelIds, {
      about: "report", ok, repository: connection?.name ?? "", title: ok ? s.name : `${s.name} failed`, link: this.#dispatcher.link(`/tasks/${t.id}`),
      detail: ok ? `${t.title} finished.` : `${t.title} failed: ${t.error ?? "no reason given"}`,
      files: this.#store.artifacts(t.id),
    }, "schedule", s.name);
    this.#dispatcher.flush();
    if (ok && s.keep !== null) {
      const old = this.#store.tasks({ scheduleId: s.id, states: ["ok"], limit: 1000 }).slice(s.keep);
      for (const o of old) await this.#runner.remove(o.id).catch(() => {});
    }
  }
}
