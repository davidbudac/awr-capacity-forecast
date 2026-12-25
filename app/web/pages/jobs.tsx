import { CalendarClock, ChevronLeft, ChevronRight, CirclePlay, CircleStop, Play } from "lucide-react";
import { useState } from "react";
import { Link, Redirect, useLocation, useRoute } from "wouter";
import { isDone, type JobInfo, type JobRun, type TaskInfo } from "../../shared/domain.ts";
import { api, query, useAction, useApi } from "../lib/api.ts";
import { jobAbout, jobName, TASK_STATE } from "../lib/words.ts";
import { ago, dbDate, dbDateTime, duration, instant, instantAgo } from "../lib/format.ts";
import { COLLECT, NIGHTLY } from "../board/model.ts";
import { useControls, useJobRuns, useJobs, type Controls } from "../board/state.ts";
import { jobInk, nightSteps } from "../board/ink.ts";
import { Tape, usePlans, type Lane } from "../board/tape.tsx";
import { useDbNow, useNow, useRepo, useRows, useRun, useTasks } from "../lib/repo.tsx";
import { describe, fromCalendar, toCalendar, type When } from "../lib/when.ts";
import { TaskProgress, useElapsed } from "../shell.tsx";
import { Button, cx, Empty, FormDialog, Notice, Segmented, SkeletonRows, Status, Switch, type Tone } from "../ui/kit.tsx";
import { DataTable, Tabs } from "../ui/table.tsx";
import { WhenField } from "../ui/when.tsx";



export function IntervalDialog({ job, onClose }: { job: JobInfo; onClose(): void }) {
  const { connection } = useRepo();
  const [when, setWhen] = useState<When>(() => fromCalendar(job.repeatInterval ?? "FREQ=DAILY;BYHOUR=1;BYMINUTE=0"));
  const interval = toCalendar(when);
  const next = useApi<string[]>(["interval", connection!.id, interval], interval.length > 3 ? `/connections/${connection!.id}/interval-preview${query({ interval, n: 3 })}` : null, { retry: false });
  const save = useAction(() => api("PUT", `/connections/${connection!.id}/jobs/${job.jobName}/interval`, { interval }), { quiet: true, refresh: [["c", connection!.id, "jobs"]], done: `${jobName(job.jobName)}: ${describe(when)}`, onSuccess: onClose });
  return (
    <FormDialog title={`When the ${jobName(job.jobName).toLowerCase()} runs`} about="On the repository database's clock" submit="Save" busy={save.isPending} error={save.error?.message} disabled={next.isError} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      <WhenField value={when} onChange={setWhen} text={toCalendar} syntax="DBMS_SCHEDULER calendar syntax, such as FREQ=HOURLY;INTERVAL=4;BYMINUTE=5"
        preview={next.error ? <Notice tone="crit">{next.error.message}</Notice> : <p className="muted small">Next: {next.data?.map((d) => dbDateTime(d)).join("; ") ?? "..."}</p>} />
    </FormDialog>
  );
}

const STEP: Record<string, string> = { PURGE: "Purge", RETRAIN: "Train", REFRESH: "Refresh", SPOOL: "Reports" };
interface JobStep { name: string; face: string; note?: string; tone: "" | "crit" | "off" }

/** What a job did last time, step by step: the nightly run's own steps, or the databases a collect copied. */
function useSteps(job: JobInfo, last: JobRun | undefined): JobStep[] {
  const { ahead, status } = useRepo();
  const { rows: log } = useRows("collect_log", {}, { allDatabases: true, limit: 400, enabled: status?.hasRepo === true });
  const { rows: targets } = useRows("targets", {}, { allDatabases: true });
  if (job.jobName === NIGHTLY) {
    const done = last ? nightSteps(last, ahead ?? 0) : [];
    return Object.entries(STEP).map(([id, name]) => {
      const s = done.find((d) => d.step === id);
      return { name, face: s ? shortSpan((s.end - s.start) / 1000) : "", tone: !s ? "off" : s.ok ? "" : "crit", ...(s && !s.ok ? { note: "failed" } : {}) };
    });
  }
  if (job.jobName !== COLLECT) return [];
  return [...new Set(targets.map((t) => t.target_name))].sort().map((name) => {
    const t = targets.find((x) => x.target_name === name)!;
    const l = log.find((x) => x.target_name === name && (x.status === "OK" || x.status === "ERROR"));
    return t.enabled !== "Y" ? { name, face: "", tone: "off", note: "paused" } : l ? { name, face: l.status === "OK" ? shortSpan(l.elapsed_s ?? 0) : "!", tone: l.status === "OK" ? "" : "crit", ...(l.status === "OK" ? {} : { note: "no answer" }) } : { name, face: "", tone: "off" };
  });
}
const shortSpan = (sec: number) => (sec < 60 ? `${Math.round(sec)} s` : sec < 3600 ? `${Math.round(sec / 60)} m` : `${(sec / 3600).toFixed(1)} h`);
const MOST_STEPS = 8;

/** A job as a line of its own: the switch that lets it run, what it does in order, how long each step took. */
function JobLine({ job, last, c }: { job: JobInfo; last: JobRun | undefined; c: Controls }) {
  const { canWrite } = useRepo();
  const now = useDbNow();
  const [edit, setEdit] = useState(false);
  const steps = useSteps(job, last);
  const on = c.now.job(job.jobName, job.enabled);
  const next = job.nextRunAt && now ? dbDate(job.nextRunAt).getTime() - now.getTime() : null;
  const name = jobName(job.jobName);
  const busy = c.job.isPending && c.job.variables.job === job.jobName;
  const flow = job.running ? "live" : on ? "idle" : "off";
  return (
    <section className={cx("job-line", flow)} aria-label={name}>
      <div className="grow about"><h2>{name}</h2><p>{jobAbout(job.jobName) ?? job.comments}</p></div>
      {canWrite && <div className="row">
        <Button small icon={<CalendarClock />} onClick={() => setEdit(true)}>Change time</Button>
        {job.running ? <Button small icon={<CircleStop />} busy={busy && c.job.variables!.verb === "stop"} onClick={() => c.job.mutate({ job: job.jobName, verb: "stop" })}>Stop</Button> : <Button small icon={<Play />} busy={busy && c.job.variables!.verb === "run"} onClick={() => c.job.mutate({ job: job.jobName, verb: "run" })}>Run now</Button>}
      </div>}
      <div className="track">
        <div className={cx("plate still", flow === "live" && "live", flow === "off" && "off")}><b>{job.repeatInterval ? describe(fromCalendar(job.repeatInterval)) : "Once"}</b><span>{job.running ? `Running for ${duration(job.running.elapsedSec)}` : !on ? "Off" : next !== null && next > 0 ? `In ${duration(next / 1000)}` : "Due now"}</span></div>
        <Switch checked={on} disabled={!canWrite} label={`${name} on or off`} onChange={(v) => c.job.mutate({ job: job.jobName, verb: v ? "enable" : "disable" })} />
        {steps.slice(0, MOST_STEPS).map((s) => <div key={s.name} className={cx("step", s.tone)}><span className={cx("node", s.tone === "crit" && "crit", s.tone === "off" && "blank")}>{s.face}</span><b className="truncate">{s.name}</b>{s.note && <span>{s.note}</span>}</div>)}
        {steps.length > MOST_STEPS && <div className="step"><span className="node blank">+{steps.length - MOST_STEPS}</span><b>more</b></div>}
      </div>
      <p className="last">{last ? <><Status tone={RUN[last.status]?.tone ?? "crit"}>{RUN[last.status]?.said ?? "Last run failed"}</Status> {last.startedAt && now ? `${ago(now.getTime() - dbDate(last.startedAt).getTime())}, took ${duration(last.durationSec)}. The faces show how long each step took.` : ""}</> : job.running ? "Its first run." : job.jobName === COLLECT && steps.some((s) => s.face) ? "The job has not run yet. The faces show the last collect started by hand." : "It has not run yet."}</p>
      {edit && <IntervalDialog job={job} onClose={() => setEdit(false)} />}
    </section>
  );
}

const RUN: Record<string, { name: string; said: string; tone: Tone }> = { SUCCEEDED: { name: "Done", said: "Last run went well", tone: "ok" }, STOPPED: { name: "Stopped", said: "Last run was stopped", tone: "off" } };
const DAY = 86_400_000;

/** Every run on one strip, and what the picked one printed under it. */
function Runs({ jobs, runs }: { jobs: readonly JobInfo[]; runs: JobRun[] }) {
  const { ahead, canWrite } = useRepo();
  const now = useNow(30_000);
  const plans = usePlans(jobs, [], 200);
  const [picked, setPicked] = useState<number | null>(null);
  const [range, setRange] = useState<"day" | "week" | "month">("week");
  if (runs.length === 0) return <section className="panel"><Empty title="No finished run yet">{canWrite ? "Turn a job on, or run it now." : "Each run is listed here with what it printed."}</Empty></section>;
  const [back, on] = { day: [DAY, DAY / 4], week: [7 * DAY, DAY], month: [30 * DAY, DAY] }[range] as [number, number];
  const lanes: Lane[] = jobs.map((j) => ({ id: j.jobName, name: jobName(j.jobName), plan: (plans.job.get(j.jobName) ?? []).map((at) => ({ at, text: jobName(j.jobName) })), past: runs.filter((r) => r.jobName === j.jobName).map((r) => jobInk(r, jobName(j.jobName), ahead ?? 0)).filter((i) => i !== null) }));
  const run = runs.find((r) => r.logId === picked) ?? runs.find((r) => r.status === "FAILED") ?? runs[0]!;
  const step = (d: number) => { const i = runs.indexOf(run) + d; if (runs[i]) setPicked(runs[i].logId); };
  return (
    <section className="tape">
      <div className="top"><h2>Runs</h2><Segmented label="Range" value={range} onChange={setRange} options={[["day", "A day"], ["week", "A week"], ["month", "A month"]]} /></div>
      <Tape label="Runs over time" lanes={lanes} from={now - back} to={now + on} now={now} onInk={(i) => setPicked(Number(i.key.replace("job ", "")))} />
      <section className="panel" aria-label="The picked run">
        <div className="head"><div><h2>{jobName(run.jobName)}, {dbDateTime(run.startedAt)}</h2><p className="muted small">Took {duration(run.durationSec)}</p></div>
          <div className="row"><Status tone={RUN[run.status]?.tone ?? "crit"}>{RUN[run.status]?.name ?? "Failed"}</Status><Button small icon={<ChevronLeft />} aria-label="The run before" disabled={runs.indexOf(run) === runs.length - 1} onClick={() => step(1)} /><Button small icon={<ChevronRight />} aria-label="The run after" disabled={runs.indexOf(run) === 0} onClick={() => step(-1)} /></div></div>
        <pre className="log">{[run.error, run.output].filter(Boolean).join("\n\n") || "It printed nothing."}</pre>
      </section>
    </section>
  );
}

export function TaskTable({ tasks, empty }: { tasks: readonly TaskInfo[]; empty: string }) {
  return (
    <DataTable rows={tasks} page={50} rowKey={(t) => t.id} href={(t) => `/tasks/${t.id}`} empty={<Empty title={empty} />} cols={[
      { id: "title", head: "Task", className: "name", cell: (t) => <Link href={`/tasks/${t.id}`} onClick={(e) => e.stopPropagation()}>{t.title}</Link> },
      { id: "state", head: "Result", cell: (t) => (isDone(t.state) ? <Status tone={TASK_STATE[t.state].tone}>{TASK_STATE[t.state].name}</Status> : <TaskProgress task={t} />) },
      { id: "by", head: "Started by", className: "soft nowrap", cell: (t) => (t.trigger === "schedule" ? "schedule" : t.actor) },
      { id: "at", head: "Started", className: "nowrap", cell: (t) => <span title={instant(t.startedAt ?? t.createdAt)}>{instantAgo(t.startedAt ?? t.createdAt)}</span> },
      { id: "took", head: "Took", num: true, className: "nowrap", cell: (t) => <Took t={t} /> },
      { id: "files", head: "Files", num: true, cell: (t) => t.artifacts.length || "" },
    ]} />
  );
}
function Took({ t }: { t: TaskInfo }) {
  return <>{duration(useElapsed(t))}</>;
}

export function Jobs() {
  const [, params] = useRoute("/jobs/:tab?");
  const tab = params?.tab ?? "";
  const { connection, may } = useRepo();
  const [which, setWhich] = useState<"" | "op.*" | "model.*" | "report.*">("");
  const [, go] = useLocation();
  const jobs = useJobs();
  const runs = useJobRuns(jobs.data);
  const c = useControls();
  const tasks = useTasks({ limit: 200, ...(which ? { kind: which } : {}) });
  const setup = useRun((t) => go(`/tasks/${t.id}`));
  if (tab !== "" && tab !== "tasks") return <Redirect to="/jobs" />;
  const off = jobs.data?.filter((j) => !j.enabled) ?? [];
  const running = jobs.data?.find((j) => j.running);
  const title = tab || !jobs.data?.length ? "Jobs" : running ? `${jobName(running.jobName)} is running` : off.length === jobs.data.length ? "The jobs are off" : off.length ? `${jobName(off[0]!.jobName)} is off` : "Both jobs are on";
  const lead = tab ? "What this control center ran: reports, checks, refreshes, training." : off.length > 0 && off.length === jobs.data?.length ? "Nothing arrives and nothing is recomputed unless someone starts it." : "They keep the repository current from inside the database, whether or not this control center is up.";
  return (
    <div className="room">
      <header className="room-head"><div className="grow"><h1>{title}</h1><p className="lead">{lead}</p></div></header>
      <div className="page under"><Tabs label="Jobs" at={tab} base="/jobs" tabs={[["", "In the database"], ["tasks", "From here"]]} />
        {tab === "" && jobs.error && <Notice tone="crit">{jobs.error.message}</Notice>}
        {tab === "tasks" && <>
          <div className="toolbar"><Segmented label="Kind" value={which} onChange={setWhich} options={[["", "All"], ["op.*", "Operations"], ["model.*", "Models"], ["report.*", "Reports"]]} /></div>
          <section className="panel">{tasks.isPending ? <SkeletonRows /> : <TaskTable tasks={tasks.data ?? []} empty="Nothing has run from here yet" />}</section>
        </>}
        {tab === "" && jobs.data?.length === 0 && <section className="panel"><Empty title="The scheduler jobs are not installed" actions={may("admin") && !connection?.readOnly && <Button kind="primary" icon={<CirclePlay />} busy={setup.isPending} onClick={() => setup.mutate({ kind: "setup.jobs" })}>Create the jobs</Button>}>An hourly collect and a nightly run that purges, trains and refreshes. They start switched off.</Empty></section>}
      </div>
      {tab === "" && !(jobs.data?.length === 0) && <>
        <div className="board-frame low"><div className="board job-board">{jobs.data?.map((j) => <JobLine key={j.jobName} job={j} last={runs.data?.find((r) => r.jobName === j.jobName)} c={c} />)}</div></div>
        <div className="page under">{jobs.data && runs.data ? <Runs jobs={jobs.data} runs={runs.data} /> : <section className="panel"><SkeletonRows n={4} /></section>}</div>
      </>}
    </div>
  );
}
