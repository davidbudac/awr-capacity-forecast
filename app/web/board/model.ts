import type { AlertRuleInfo, ChannelInfo, JobInfo, RepositoryStatus, ScheduleInfo, TaskInfo } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { ago, duration, plural } from "../lib/format.ts";
import { describe, fromCalendar } from "../lib/when.ts";

/** A stretch of pipe: at rest, moving data, broken, or shut by a switch. */
export type Flow = "idle" | "live" | "fault" | "off";
export type StageId = "collect" | "train" | "refresh" | "report" | "alerts";

export interface Source {
  name: string;
  dbid: number;
  enabled: boolean;
  flow: Flow;
  note: string;
  error: string | null;
  /** On this computer's clock, like every time in the picture. */
  newest: number | null;
  lastOk: number | null;
  gaps: number;
  host: string | null;
}
export interface Stage {
  id: StageId;
  title: string;
  flow: Flow;
  /** What stands in the circle: how old its result is, how far it is, or how many alerts are open. */
  face: string;
  tone: "" | "warn" | "crit";
  note: string;
  /** How far a run is, 0..1. */
  progress: number | null;
  /** What can be stopped. */
  task: TaskInfo | null;
  job: string | null;
  queued: boolean;
}
export interface Driver {
  job: JobInfo;
  title: string;
  name: string;
  about: string;
  note: string;
  running: boolean;
  next: number | null;
}
export interface Outlet {
  channel: ChannelInfo;
  flow: Flow;
  note: string;
}
export interface Board {
  sources: Source[];
  stages: Record<StageId, Stage>;
  collect: Driver | null;
  nightly: Driver | null;
  schedules: { all: ScheduleInfo[]; on: number; next: ScheduleInfo | null; note: string };
  outlets: Outlet[];
  title: string;
  lead: string;
  /** Something moves, so times on the board count seconds. */
  live: boolean;
}

export interface BoardInput {
  now: number;
  /** The database's wall clock on this computer's clock. */
  at(dbTime: string): number;
  status: RepositoryStatus;
  targets: readonly Rows["targets"][];
  log: readonly Rows["collect_log"][];
  models: readonly Rows["models"][];
  alerts: readonly Rows["alerts"][];
  runs: readonly Rows["runs"][];
  jobs: readonly JobInfo[];
  /** Queued and running, of this repository. */
  tasks: readonly TaskInfo[];
  lastReport: TaskInfo | null;
  schedules: readonly ScheduleInfo[];
  channels: readonly ChannelInfo[];
  rules: readonly AlertRuleInfo[];
}

const HOUR = 3600_000;
export const NIGHTLY = "CAP_NIGHTLY_JOB";
export const COLLECT = "CAP_COLLECT_JOB";

/** Short enough to stand in a circle: "now", "12 m", "3 h", "5 d". */
export function shortAge(ms: number | null): string {
  if (ms === null) return "–";
  const min = Math.max(0, ms) / 60_000;
  return min < 1 ? "now" : min < 60 ? `${Math.floor(min)} m` : min < 48 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

/** "Hourly at :05", "Nightly at 01:00": the words on the plate that starts a stage. */
function plateTitle(interval: string | null, nightly: boolean): string {
  if (!interval) return "Once";
  const w = fromCalendar(interval);
  const two = (n: number) => String(n).padStart(2, "0");
  if (w.every === "hour") return `Hourly at :${two(w.minute)}`;
  if (w.every === "day" && nightly && (w.hour < 7 || w.hour > 20)) return `Nightly at ${two(w.hour)}:${two(w.minute)}`;
  return w.every === "custom" ? "On its own calendar" : describe(w);
}

const latest = (xs: (number | null)[]): number | null => xs.reduce<number | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);
const list = (words: readonly string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function boardOf(i: BoardInput): Board {
  const { now, at } = i;
  const time = (s: string | null | undefined) => (s ? at(s) : null);
  const age = (t: number | null) => (t === null ? null : Math.max(0, now - t));
  const running = i.tasks.filter((t) => t.state === "running");
  const waiting = (...kinds: string[]) => i.tasks.some((t) => t.state === "queued" && kinds.includes(t.kind));
  const task = (...kinds: string[]) => running.find((t) => kinds.includes(t.kind)) ?? null;
  const job = (name: string) => i.jobs.find((j) => j.jobName === name) ?? null;
  const nightly = job(NIGHTLY);
  const collector = job(COLLECT);
  const startOf = (j: JobInfo | null) => (j?.running ? (time(j.running.startedAt) ?? now - j.running.elapsedSec * 1000) : null);

  const refreshStart = i.status.lastRun?.status === "RUNNING" ? at(i.status.lastRun.startedAt) : null;
  const update = task("op.update");
  const nightStart = startOf(nightly);
  const nightRefreshed = nightStart !== null && i.status.lastRun !== null && at(i.status.lastRun.startedAt) >= nightStart - 2000;

  // ---- collect
  const collectTask = task("op.collect") ?? (update && refreshStart === null ? update : null);
  const collectStart = collectTask?.startedAt ? Date.parse(collectTask.startedAt) : startOf(collector);
  const only = collectTask?.kind === "op.collect" && typeof collectTask.params.target === "string" ? collectTask.params.target : null;
  const done = new Map<string, string>();
  if (collectStart !== null) for (const l of i.log) if (l.target_name && at(l.logged_at) >= collectStart - 2000 && !done.has(l.target_name)) done.set(l.target_name, l.status);

  const byName = new Map<string, Rows["targets"]>();
  for (const t of i.targets) if ((byName.get(t.target_name)?.newest_snap ?? "") <= (t.newest_snap ?? "")) byName.set(t.target_name, t);
  const sources = [...byName.values()].sort((a, b) => a.target_name.localeCompare(b.target_name)).map((t): Source => {
    const enabled = t.enabled === "Y";
    const newest = time(t.newest_snap);
    const failing = t.collect_state === "FAILING" || t.collect_state === "BEHIND";
    const moving = collectStart !== null && enabled && (only === null || only === t.target_name) && !done.has(t.target_name);
    const flow: Flow = !enabled ? "off" : moving ? "live" : failing || t.is_stale === "Y" || done.get(t.target_name) === "ERROR" ? "fault" : "idle";
    const old = age(newest);
    return {
      name: t.target_name, dbid: t.dbid, enabled, flow, newest, lastOk: time(t.last_ok_at), gaps: t.n_gaps ?? 0, host: t.host_name,
      error: enabled && failing ? t.last_error : null,
      note: !enabled ? "Paused" : moving ? "Copying now" : old === null ? "Not collected yet" : flow === "fault" ? (old < 2 * HOUR ? "No answer" : `No data for ${duration(old / 1000)}`) : `Data from ${ago(old)}`,
    };
  });
  const faulty = sources.filter((s) => s.flow === "fault");
  const lastCollect = latest(sources.map((s) => s.lastOk));
  const nSource = sources.filter((s) => s.enabled).length;
  const stage = (id: StageId, title: string, s: Partial<Stage> & Pick<Stage, "face" | "note">): Stage => ({ id, title, flow: "idle", tone: "", progress: null, task: null, job: null, queued: false, ...s });
  const overdue = (ms: number | null, hours: number) => (ms !== null && ms > hours * HOUR ? "warn" as const : "");
  const pace = (start: number | null, expected: number | null | undefined) => {
    if (start === null) return { progress: null, note: "Running" };
    const sec = Math.max(0, (now - start) / 1000);
    return expected ? { progress: Math.min(0.96, sec / expected), note: expected < 120 ? `${Math.round(sec)} of about ${Math.round(expected)} s` : `${Math.floor(sec / 60)} of about ${Math.round(expected / 60)} min` } : { progress: null, note: `For ${duration(sec)}` };
  };

  const collecting = collectStart !== null;
  const collect = stage("collect", "Collect", {
    flow: collecting ? "live" : "idle", face: shortAge(age(lastCollect)), tone: overdue(age(lastCollect), 36),
    note: collecting ? (only ? `Copying ${only}` : `${done.size} of ${nSource} done`) : lastCollect === null ? "Never" : ago(age(lastCollect)),
    task: collectTask, job: collectTask || !collecting ? null : COLLECT, queued: waiting("op.collect", "op.update"),
  });

  // ---- train
  const trainTask = running.find((t) => t.kind.startsWith("model.") && t.kind !== "model.drop_all") ?? null;
  const nightTrains = nightStart !== null && !nightRefreshed;
  const trained = latest(i.models.map((m) => time(m.trained_at)));
  const bad = i.models.filter((m) => m.status === "FAILED").length;
  const training = trainTask !== null || nightTrains;
  const trainPace = trainTask ? pace(trainTask.startedAt ? Date.parse(trainTask.startedAt) : null, trainTask.expectedSec) : { progress: null, note: "In the nightly run" };
  const train = stage("train", "Train", {
    flow: training ? "live" : "idle", face: training && trainPace.progress !== null ? `${Math.round(trainPace.progress * 100)}%` : training ? "now" : shortAge(age(trained)), tone: bad ? "warn" : overdue(age(trained), 7 * 24),
    note: training ? trainPace.note : i.models.length === 0 ? "No model yet" : bad ? `${bad} of ${plural(i.models.length, "model")} failed` : plural(i.models.length, "model"),
    progress: trainPace.progress, task: trainTask, job: !trainTask && nightTrains ? NIGHTLY : null, queued: i.tasks.some((t) => t.state === "queued" && t.kind.startsWith("model.")),
  });

  // ---- refresh
  const refreshTask = task("op.refresh") ?? (update && refreshStart !== null ? update : null);
  const refreshing = refreshTask !== null || refreshStart !== null;
  const took = i.runs.filter((r) => r.status === "OK" && r.duration_sec).slice(0, 5).map((r) => r.duration_sec!).sort((a, b) => a - b);
  const refreshPace = pace(refreshStart ?? (refreshTask?.startedAt ? Date.parse(refreshTask.startedAt) : null), took[Math.floor(took.length / 2)] ?? refreshTask?.expectedSec);
  const refreshed = time(i.status.lastOkRun?.endedAt ?? i.status.lastOkRun?.startedAt);
  const broke = !refreshing && i.status.lastRun?.status === "FAILED";
  const cut = !refreshing && i.status.lastRun?.status === "STOPPED";
  const fits = i.runs.find((r) => r.status === "OK")?.n_fit;
  const refresh = stage("refresh", "Refresh", {
    flow: refreshing ? "live" : "idle", face: refreshing ? (refreshPace.progress === null ? "now" : `${Math.round(refreshPace.progress * 100)}%`) : shortAge(age(refreshed)), tone: broke ? "crit" : overdue(age(refreshed), 36),
    note: refreshing ? refreshPace.note : broke ? "The last run failed" : cut ? "The last run was stopped" : fits ? `${fits} forecasts` : refreshed === null ? "Never" : "Forecasts are current",
    progress: refreshing ? refreshPace.progress : null, task: refreshTask, job: !refreshTask && refreshing && nightStart !== null ? NIGHTLY : null, queued: waiting("op.refresh", "op.update"),
  });

  // ---- report and alerts
  const reportTask = running.find((t) => /^(report|drill|export)\./.test(t.kind)) ?? null;
  const reported = i.lastReport?.endedAt ? Date.parse(i.lastReport.endedAt) : null;
  const reportPace = pace(reportTask?.startedAt ? Date.parse(reportTask.startedAt) : null, reportTask?.expectedSec);
  const report = stage("report", "Reports", {
    flow: reportTask ? "live" : "idle", face: reportTask ? "now" : shortAge(age(reported)), note: reportTask ? reportTask.title : (i.lastReport?.title ?? "None written yet"),
    progress: reportTask ? reportPace.progress : null, task: reportTask, queued: i.tasks.some((t) => t.state === "queued" && /^(report|drill|export)\./.test(t.kind)),
  });
  const crit = i.alerts.filter((a) => a.severity === "CRIT").length;
  const warn = i.alerts.filter((a) => a.severity === "WARN").length;
  const alerts = stage("alerts", "Alerts", {
    face: String(crit + warn), tone: crit ? "crit" : warn ? "warn" : "", note: crit ? `${crit} critical` : warn ? plural(warn, "warning") : "Nothing open",
  });

  // ---- what starts it by itself
  const driver = (j: JobInfo | null, name: string, about: string, night: boolean): Driver | null => {
    if (!j) return null;
    const next = time(j.nextRunAt);
    return {
      job: j, name, about, title: plateTitle(j.repeatInterval, night), running: j.running !== null, next: j.enabled ? next : null,
      note: j.running ? `Running for ${duration((now - startOf(j)!) / 1000)}` : !j.enabled ? "Switched off" : next === null ? "Waiting" : next <= now ? "Due now" : `In ${duration((next - now) / 1000)}`,
    };
  };
  const collectDriver = driver(collector, "Collect", "Copies every database's new AWR snapshots", false);
  const nightlyDriver = driver(nightly, "Nightly run", "Purges old history, trains the models, then refreshes", true);
  const on = i.schedules.filter((s) => s.enabled && s.nextRunAt);
  const next = [...on].sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))[0] ?? null;

  // ---- where it goes
  const named = new Set([...i.schedules.filter((s) => s.enabled).flatMap((s) => s.channelIds), ...i.rules.filter((r) => r.enabled).flatMap((r) => r.channelIds)]);
  const outlets = i.channels.map((c): Outlet => {
    const last = c.lastOkAt ? ago(now - Date.parse(c.lastOkAt)) : null;
    return !c.enabled ? { channel: c, flow: "off", note: "Shut" }
      : c.lastError ? { channel: c, flow: "fault", note: c.waiting ? `${c.waiting} waiting, not accepted` : "Not accepted" }
      : c.waiting ? { channel: c, flow: "live", note: `Sending ${c.waiting}` }
      : { channel: c, flow: "idle", note: last ? `Last ${last}` : named.has(c.id) ? "Nothing sent yet" : "Nothing sends here" };
  });

  // ---- in one sentence
  const verbs = [collecting && "collecting", training && "training models", refreshing && "refreshing", reportTask && (reportTask.kind.startsWith("export") ? "exporting" : "writing a report")].filter((v): v is string => Boolean(v));
  const deaf = outlets.filter((o) => o.flow === "fault");
  const silent = faulty.length === 1 ? `${faulty[0]!.name} ${faulty[0]!.newest === null ? "has never answered" : `has sent nothing for ${duration(age(faulty[0]!.newest)! / 1000)}`}` : faulty.length ? `${plural(faulty.length, "database")} do not answer` : "";
  const trouble = silent || (broke ? "The last refresh failed" : deaf.length ? `${deaf[0]!.channel.name} does not take messages` : bad ? `${plural(bad, "model")} failed to train` : "");
  const autos = [collectDriver, nightlyDriver].filter((d) => d !== null);
  const allOff = autos.length > 0 && autos.every((d) => !d.job.enabled);
  const act = verbs.length ? upper(list(verbs)) : "";
  const title = act && trouble ? `${act}. ${trouble}` : act || trouble || (allOff ? "Nothing runs by itself" : sources.length === 0 ? "No database is measured yet" : "All quiet");
  const first = [...autos.filter((d) => d.next !== null).map((d) => ({ name: d.name === "Collect" ? "a collect" : "the nightly run", at: d.next! })), ...(next ? [{ name: next.name, at: Date.parse(next.nextRunAt!) }] : [])].sort((a, b) => a.at - b.at)[0];
  const lead = [
    sources.length === 0 ? "" : nSource - faulty.length === sources.length ? `${sources.length === 1 ? "The one database collects" : `All ${sources.length} databases collect`}.` : `${nSource - faulty.filter((f) => f.enabled).length} of ${plural(sources.length, "database")} ${sources.length === 1 ? "collects" : "collect"}.`,
    allOff ? `Both jobs are switched off${first ? `. Next is ${first.name}, in ${duration((first.at - now) / 1000)}` : ", so nothing new arrives unless you start it"}.` : first ? `Next is ${first.name}, in ${duration(Math.max(0, first.at - now) / 1000)}.` : "",
  ].filter(Boolean).join(" ");

  return {
    sources, stages: { collect, train, refresh, report, alerts }, collect: collectDriver, nightly: nightlyDriver, outlets, title, lead,
    schedules: { all: [...i.schedules], on: on.length, next, note: next ? `Next in ${duration((Date.parse(next.nextRunAt!) - now) / 1000)}` : i.schedules.length ? "None is on" : "None yet" },
    live: verbs.length > 0 || i.tasks.length > 0 || deaf.length > 0,
  };
}
