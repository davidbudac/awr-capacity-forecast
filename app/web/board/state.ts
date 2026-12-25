import { useMemo } from "react";
import type { AlertRuleInfo, ChannelInfo, JobInfo, JobRun, ScheduleInfo, TaskInfo } from "../../shared/domain.ts";
import { api, query, Unread, useAction, useApi } from "../lib/api.ts";
import { dbDate } from "../lib/format.ts";
import { useNow, useRepo, useRows, useTasks } from "../lib/repo.tsx";
import { jobName } from "../lib/words.ts";
import { settled } from "./ink.ts";
import { boardOf, type Board, type Stage } from "./model.ts";

const NONE: never[] = [];

export const useJobs = () => {
  const { connection, status } = useRepo();
  return useApi<JobInfo[]>(["c", connection?.id, "jobs"], connection && status?.installed ? `/connections/${connection.id}/jobs` : null, { refetchInterval: (q) => (q.state.data?.some((j) => j.running) ? 10_000 : 60_000) });
};
export const useJobRuns = (jobs: readonly JobInfo[] | undefined, limit = 200) => {
  const { connection } = useRepo();
  return useApi<JobRun[]>(["c", connection?.id, "job-runs", jobs?.map((j) => j.runCount).join()], jobs ? `/connections/${connection!.id}/job-runs${query({ limit })}` : null);
};
export const useSchedules = () => {
  const { connection } = useRepo();
  const { data = NONE as ScheduleInfo[] } = useApi<ScheduleInfo[]>(["schedules"], "/schedules");
  return data.filter((s) => s.connectionId === connection?.id);
};
export const useChannels = () => useApi<ChannelInfo[]>(["channels"], "/channels", { refetchInterval: 60_000 }).data ?? (NONE as ChannelInfo[]);

export const useRuns = (optional = false) => {
  const { status } = useRepo();
  const { rows } = useRows("runs", {}, { allDatabases: true, optional });
  return useMemo(() => settled(rows, status?.lastRun), [rows, status?.lastRun]);
};

/** Everything the board draws, as of now. Null until the parts that would change its shape have arrived. */
export function useBoard(): { board: Board; now: number; tasks: TaskInfo[] } | null {
  const { status, ahead, connection } = useRepo();
  const all = { allDatabases: true } as const;
  const targets = useRows("targets", {}, all);
  const log = useRows("collect_log", {}, { ...all, limit: 400, enabled: status?.hasRepo === true });
  const models = useRows("models", {}, all);
  const alerts = useRows("alerts", {}, all);
  const runs = useRuns();
  const jobs = useJobs();
  const tasks = useTasks({ state: "queued,running", limit: 50 }).data ?? NONE;
  const lastReport = useTasks({ kind: "report.*", state: "ok", limit: 1 }).data?.[0] ?? null;
  const schedules = useSchedules();
  const channels = useChannels();
  const rules = useApi<AlertRuleInfo[]>(["alert-rules"], "/alert-rules").data ?? NONE;
  const moving = tasks.length > 0 || status?.lastRun?.status === "RUNNING" || Boolean(jobs.data?.some((j) => j.running));
  const now = useNow(moving ? 1000 : 10_000);
  if (jobs.error && !jobs.data) throw new Unread(jobs.error.message, ["c", connection?.id, "jobs"]);
  if (!status?.installed || ahead === null || targets.loading || jobs.isPending) return null;
  const board = boardOf({
    now, at: (s) => dbDate(s).getTime() + ahead, status, targets: targets.rows, log: log.rows, models: models.rows, alerts: alerts.rows, runs, jobs: jobs.data ?? NONE, tasks, lastReport, schedules, channels,
    rules: rules.filter((r) => r.connectionId === null || r.connectionId === connection?.id),
  });
  return { board, now, tasks };
}

type Verb = "enable" | "disable" | "run" | "stop";
const SAID: Record<Verb, string> = { enable: "is on", disable: "is off", run: "started", stop: "stopped" };

/** What can be switched, started and stopped from the board. `now` answers with a switch's new position while the change is on its way. */
export function useControls() {
  const { connection } = useRepo();
  const at = `/connections/${connection?.id}`;
  const own = ["c", connection?.id];
  const target = useAction((v: { name: string; enabled: boolean }) => api("PATCH", `${at}/targets/${v.name}`, { enabled: v.enabled }), { settle: true, refresh: [[...own, "data", "targets"], [...own, "status"]], done: (_, v) => `${v.name} ${v.enabled ? "is collected again" : "is paused"}` });
  const job = useAction((v: { job: string; verb: Verb }) => api("POST", `${at}/jobs/${v.job}/${v.verb}`), { settle: true, refresh: [[...own, "jobs"], [...own, "job-runs"], [...own, "status"]], done: (_, v) => `${jobName(v.job)} ${SAID[v.verb]}` });
  const channel = useAction((v: { c: ChannelInfo; enabled: boolean }) => api("PUT", `/channels/${v.c.id}`, { name: v.c.name, enabled: v.enabled, config: v.c.config }), { settle: true, refresh: [["channels"], ["deliveries"]], done: (_, v) => `${v.c.name} is ${v.enabled ? "open" : "shut"}` });
  const test = useAction((c: ChannelInfo) => api("POST", `/channels/${c.id}/test`), { refresh: [["channels"], ["deliveries"]], done: (_, c) => `${c.name} took the test message` });
  const schedule = useAction((v: { s: ScheduleInfo; enabled: boolean }) => { const { name, cron, timezone, connectionId, kind, params, channelIds, keep } = v.s; return api("PUT", `/schedules/${v.s.id}`, { name, enabled: v.enabled, cron, timezone, connectionId, kind, params, channelIds, keep }); }, { settle: true, refresh: [["schedules"]], done: (_, v) => `${v.s.name} is ${v.enabled ? "on" : "off"}` });
  const start = useAction((v: { kind: string; params?: Record<string, unknown> }) => api<TaskInfo>("POST", "/tasks", { connectionId: connection!.id, kind: v.kind, params: v.params ?? {} }), { refresh: [["tasks"]], done: (t) => `Started: ${t.title}` });
  const cancel = useAction((t: TaskInfo) => api("POST", `/tasks/${t.id}/cancel`), { settle: true, refresh: [["tasks"]], done: (_, t) => `Stopping: ${t.title}` });
  return {
    target, job, channel, test, schedule, start, cancel,
    stop: (s: Stage) => { if (s.task) cancel.mutate(s.task); else if (s.job) job.mutate({ job: s.job, verb: "stop" }); },
    stopping: cancel.isPending || (job.isPending && job.variables.verb === "stop"),
    now: {
      target: (name: string, is: boolean) => (target.isPending && target.variables.name === name ? target.variables.enabled : is),
      job: (name: string, is: boolean) => (job.isPending && job.variables.job === name && (job.variables.verb === "enable" || job.variables.verb === "disable") ? job.variables.verb === "enable" : is),
      channel: (id: string, is: boolean) => (channel.isPending && channel.variables.c.id === id ? channel.variables.enabled : is),
      schedule: (id: string, is: boolean) => (schedule.isPending && schedule.variables.s.id === id ? schedule.variables.enabled : is),
    },
  };
}
export type Controls = ReturnType<typeof useControls>;
