import { useQueries } from "@tanstack/react-query";
import { useMemo, type MouseEvent, type ReactNode } from "react";
import { Link } from "wouter";
import type { JobInfo, JobRun, ScheduleInfo, TaskInfo } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { useWidth } from "../charts/size.ts";
import { api, query } from "../lib/api.ts";
import { dbDate, duration, instant } from "../lib/format.ts";
import { useRepo } from "../lib/repo.tsx";
import { cx, Tip } from "../ui/kit.tsx";
import { collects, jobInk, nightSteps, taskInk, type Ink } from "./ink.ts";
import { COLLECT, NIGHTLY } from "./model.ts";

export interface Lane {
  id: string;
  name: ReactNode;
  past: readonly Ink[];
  plan: readonly { at: number; text: string }[];
  /** What can be done to it, at the end of the lane. */
  after?: ReactNode;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Hours a rule stands for, so their names keep their distance at this width. */
function ticks(from: number, to: number, width: number): { at: number; text: string; day: boolean }[] {
  const perHour = width / ((to - from) / HOUR);
  const step = [1, 3, 6, 12].find((h) => h * perHour >= 52) ?? 24;
  const days = Math.max(1, Math.ceil(54 / (24 * perHour)));
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  const out = [];
  for (d.setHours(d.getHours() + 1); d.getTime() < to; d.setHours(d.getHours() + 1)) {
    const h = d.getHours();
    if (h % step === 0) out.push({ at: d.getTime(), day: h === 0, text: h === 0 && step === 24 && Math.round((d.getTime() - d.getTimezoneOffset() * 60_000) / DAY) % days !== 0 ? "" : h === 0 ? d.toLocaleDateString("en-GB", { weekday: "short", ...(step === 24 ? { day: "numeric" } : {}) }) : `${String(h).padStart(2, "0")}:00` });
  }
  return out;
}

/** What ran and what will, one lane each: ruled paper up to now, blank paper after it. */
export function Tape({ lanes, from, to, now, label, rich, onInk }: { lanes: readonly Lane[]; from: number; to: number; now: number; label: string; rich?: boolean; onInk?(i: Ink): void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const x = (t: number) => ((Math.min(to, Math.max(from, t)) - from) / (to - from)) * 100;
  const rules = width > 0 ? ticks(from, to, width) : [];
  const here = x(now);
  return (
    <div className={cx("tape-grid", rich && "rich")} role="group" aria-label={label}>
      <div className="lane-row head"><span className="axis-gap" /><div className="axis" ref={ref}>
        {rules.filter((r) => x(r.at) > 1.5 && x(r.at) < 97 && Math.abs(x(r.at) - here) * width > 4400).map((r) => <span key={r.at} style={{ insetInlineStart: `${x(r.at)}%` }}>{r.text}</span>)}
        {here > 0 && <span className="now" style={{ insetInlineStart: `${here}%` }}>now</span>}
      </div>{rich && <span className="axis-gap last" />}</div>
      {lanes.map((l) => <div key={l.id} className="lane-row">
        <span className="lane-name">{typeof l.name === "string" ? <span className="truncate">{l.name}</span> : l.name}</span>
        <div className="lane">
          <i className="paper" style={{ inlineSize: `${here}%` }} />
          {rules.map((r) => <i key={r.at} className={cx("rule", r.day && "day")} style={{ insetInlineStart: `${x(r.at)}%` }} />)}
          {here > 0 && <i className="now-line" style={{ insetInlineStart: `${here}%` }} />}
          {l.past.filter((p) => (p.end ?? now) >= from && p.start <= to).map((p) => (
            <Tip key={p.key} text={<>{p.text}<br />{instant(new Date(p.start).toISOString())}, {p.end === null ? `running for ${duration((now - p.start) / 1000)}` : `took ${duration((p.end - p.start) / 1000)}`}</>}>
              <Link href={p.href} {...(onInk ? { onClick: (e: MouseEvent) => { e.preventDefault(); onInk(p); } } : {})} className={cx("ink", p.tone)} aria-label={`${p.text}, ${instant(new Date(p.start).toISOString())}`} style={{ insetInlineStart: `${x(p.start)}%`, inlineSize: `${Math.max(0, x(p.end ?? now) - x(p.start))}%` }} />
            </Tip>
          ))}
          {l.plan.filter((p) => p.at > now && p.at <= to).map((p) => <Tip key={p.at} text={<>{p.text}<br />{instant(new Date(p.at).toISOString())}, in {duration((p.at - now) / 1000)}</>}><i className="plan" style={{ insetInlineStart: `${x(p.at)}%` }} /></Tip>)}
        </div>{rich && <span className="lane-after">{l.after}</span>}
      </div>)}
    </div>
  );
}

/** When the enabled jobs and schedules start next, on this computer's clock. */
export function usePlans(jobs: readonly JobInfo[], schedules: readonly ScheduleInfo[], n = 100): { job: Map<string, number[]>; schedule: Map<string, number[]> } {
  const { connection, ahead } = useRepo();
  const on = schedules.filter((s) => s.enabled);
  const active = jobs.filter((j) => j.enabled && j.repeatInterval);
  const crons = useQueries({ queries: on.map((s) => ({ queryKey: ["cron", s.cron, s.timezone, n], queryFn: () => api<string[]>("GET", `/schedule-preview${query({ cron: s.cron, timezone: s.timezone, n })}`), staleTime: 300_000 })) });
  const calendars = useQueries({ queries: active.map((j) => ({ queryKey: ["interval", connection?.id, j.repeatInterval, n], queryFn: () => api<string[]>("GET", `/connections/${connection!.id}/interval-preview${query({ interval: j.repeatInterval, n })}`), staleTime: 300_000 })) });
  return {
    schedule: new Map(on.map((s, i) => [s.id, (crons[i]?.data ?? []).map((d) => Date.parse(d))])),
    job: new Map(active.map((j, i) => [j.jobName, (calendars[i]?.data ?? []).map((d) => dbDate(d).getTime() + (ahead ?? 0))])),
  };
}

export const RANGES = { day: [18 * HOUR, 12 * HOUR], week: [5 * DAY, 3 * DAY] } as const;

/** The lanes of the control room: the board's stages, in the board's order. */
export function useStageLanes({ jobs, jobRuns, log, runs, tasks, schedules }: { jobs: readonly JobInfo[]; jobRuns: readonly JobRun[]; log: readonly Rows["collect_log"][]; runs: readonly Rows["runs"][]; tasks: readonly TaskInfo[]; schedules: readonly ScheduleInfo[] }) {
  const { ahead } = useRepo();
  const plans = usePlans(jobs, schedules);
  const past = useMemo(() => {
    const db = (s: string) => dbDate(s).getTime() + (ahead ?? 0);
    const job = (name: string, label: string): Ink[] => [
      ...jobRuns.filter((r) => r.jobName === name).map((r) => jobInk(r, label, ahead ?? 0)).filter((r) => r !== null),
      ...jobs.filter((j) => j.jobName === name && j.running).map((j): Ink => ({ key: `job ${name}`, start: j.running!.startedAt ? db(j.running!.startedAt) : Date.now() - j.running!.elapsedSec * 1000, end: null, tone: "live", text: label, href: "/jobs" })),
    ];
    const own = (match: (kind: string) => boolean) => tasks.filter((t) => t.state !== "queued" && match(t.kind)).map(taskInk);
    const over = (list: readonly Ink[], i: Ink) => list.some((o) => i.start < (o.end ?? Infinity) + 60_000 && (i.end ?? Infinity) > o.start - 60_000);
    const copied = collects(log, ahead ?? 0);
    const collecting = own((k) => k === "op.collect" || k === "op.update").filter((t) => t.end === null || !over(copied, t));
    const refreshes = runs.filter((r) => r.started_at).map((r): Ink => ({ key: `run ${r.run_id}`, start: db(r.started_at!), end: r.ended_at ? db(r.ended_at) : r.status === "RUNNING" ? null : db(r.started_at!), tone: r.status === "OK" ? "" : r.status === "RUNNING" ? "live" : "crit", text: r.status === "OK" ? `Refresh, ${r.n_alert ?? 0} alerts` : r.status === "RUNNING" ? "Refresh" : `Refresh failed. ${r.error_text ?? ""}`, href: "/jobs/tasks" }));
    return {
      nightly: job(NIGHTLY, "Nightly run"), collect: [...copied, ...collecting, ...job(COLLECT, "Collect").filter((j) => !over(copied, j))],
      train: [...own((k) => k.startsWith("model.")), ...jobRuns.filter((r) => r.jobName === NIGHTLY).flatMap((r) => nightSteps(r, ahead ?? 0).filter((s) => s.step === "RETRAIN").map((s): Ink => ({ key: `train ${r.logId}`, start: s.start, end: s.end, tone: s.ok ? "" : "crit", text: s.ok ? "Trained in the nightly run" : "Training failed in the nightly run", href: "/models" })))], refresh: [...refreshes, ...own((k) => k === "op.refresh").filter((t) => !over(refreshes, t))], report: own((k) => /^(report|drill|export)\./.test(k)),
    };
  }, [jobs, jobRuns, log, runs, tasks, ahead]);
  const planned = (match: (s: ScheduleInfo) => boolean) => schedules.filter(match).flatMap((s) => (plans.schedule.get(s.id) ?? []).map((at) => ({ at, text: s.name })));
  const jobPlan = (name: string, text: string) => (plans.job.get(name) ?? []).map((at) => ({ at, text }));
  const lanes: Lane[] = [
    { id: "nightly", name: "Nightly", past: past.nightly, plan: jobPlan(NIGHTLY, "Nightly run") },
    { id: "collect", name: "Collect", past: past.collect, plan: [...jobPlan(COLLECT, "Collect"), ...planned((s) => s.kind === "op.collect" || s.kind === "op.update")] },
    { id: "train", name: "Train", past: past.train, plan: planned((s) => s.kind.startsWith("model.")) },
    { id: "refresh", name: "Refresh", past: past.refresh, plan: planned((s) => s.kind === "op.refresh") },
    { id: "report", name: "Reports", past: past.report, plan: planned((s) => /^(report|drill|export)\./.test(s.kind)) },
  ];
  return lanes;
}
