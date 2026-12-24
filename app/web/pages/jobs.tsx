import { CalendarClock, ChevronRight, CirclePlay, CircleStop, Play } from "lucide-react";
import { Fragment, useState } from "react";
import { Link, Redirect, useLocation, useRoute } from "wouter";
import { isDone, type JobInfo, type JobRun, type TaskInfo } from "../../shared/domain.ts";
import { api, query, useAction, useApi } from "../lib/api.ts";
import { ago, dbDate, dbDateTime, duration, instant, instantAgo } from "../lib/format.ts";
import { useDbNow, useRepo, useRun, useTasks } from "../lib/repo.tsx";
import { describe, fromCalendar, toCalendar, type When } from "../lib/when.ts";
import { TaskProgress, useElapsed } from "../shell.tsx";
import { Button, Empty, FormDialog, Notice, Panel, Segmented, SkeletonRows, Status, Switch, type Tone } from "../ui/kit.tsx";
import { DataTable, PageHead, Tabs } from "../ui/table.tsx";
import { WhenField } from "../ui/when.tsx";

const JOB: Record<string, { name: string; about: string }> = {
  CAP_NIGHTLY_JOB: { name: "Nightly run", about: "Purges what is past its retention, trains the models, refreshes, writes the reports" },
  CAP_COLLECT_JOB: { name: "Collect", about: "Copies each target's new AWR snapshots" },
};
const jobName = (j: string) => JOB[j]?.name ?? j;

export const TASK_STATE: Record<TaskInfo["state"], { name: string; tone: Tone }> = {
  queued: { name: "Waiting", tone: "off" }, running: { name: "Running", tone: "run" }, ok: { name: "Done", tone: "ok" }, failed: { name: "Failed", tone: "crit" }, cancelled: { name: "Stopped", tone: "off" },
};

function IntervalDialog({ job, onClose }: { job: JobInfo; onClose(): void }) {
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

function JobRow({ job, last }: { job: JobInfo; last: JobRun | undefined }) {
  const { connection, canWrite } = useRepo();
  const now = useDbNow();
  const [edit, setEdit] = useState(false);
  const refresh = [["c", connection!.id, "jobs"], ["c", connection!.id, "job-runs"]];
  const act = useAction((verb: "enable" | "disable" | "run" | "stop") => api("POST", `/connections/${connection!.id}/jobs/${job.jobName}/${verb}`), {
    refresh, done: (_, verb) => `${jobName(job.jobName)} ${{ enable: "is on", disable: "is off", run: "started", stop: "stopped" }[verb]}`,
  });
  const next = job.nextRunAt && now ? dbDate(job.nextRunAt).getTime() - now.getTime() : null;
  return (
    <li className="job">
      <Switch checked={job.enabled} disabled={!canWrite || act.isPending} label={`${jobName(job.jobName)} on or off`} onChange={(v) => act.mutate(v ? "enable" : "disable")} />
      <div className="grow">
        <h3>{jobName(job.jobName)}</h3>
        <p className="soft small">{JOB[job.jobName]?.about ?? job.comments}</p>
      </div>
      <div className="cell">
        <span>{job.repeatInterval ? describe(fromCalendar(job.repeatInterval)) : "Once"}</span>
        <span className="muted small">{job.running ? <span className="t-ok">Running for {duration(job.running.elapsedSec)}</span> : !job.enabled ? "Off" : next !== null && next > 0 ? `Next in ${duration(next / 1000)}` : "Due now"}</span>
      </div>
      <div className="cell">
        {last ? <Status tone={last.status === "SUCCEEDED" ? "ok" : last.status === "STOPPED" ? "off" : "crit"}>{last.status === "SUCCEEDED" ? "Last run went well" : last.status === "STOPPED" ? "Last run was stopped" : "Last run failed"}</Status> : <span className="muted">{job.running ? "First run" : "Has not run"}</span>}
        <span className="muted small">{last ? `${last.startedAt && now ? ago(now.getTime() - dbDate(last.startedAt).getTime()) : ""}, took ${duration(last.durationSec)}` : ""}</span>
      </div>
      {canWrite && <div className="row">
        <Button small icon={<CalendarClock />} onClick={() => setEdit(true)}>Change time</Button>
        {job.running ? <Button small icon={<CircleStop />} busy={act.isPending} onClick={() => act.mutate("stop")}>Stop</Button> : <Button small icon={<Play />} busy={act.isPending} onClick={() => act.mutate("run")}>Run now</Button>}
      </div>}
      {edit && <IntervalDialog job={job} onClose={() => setEdit(false)} />}
    </li>
  );
}

function Runs({ runs, loading }: { runs: JobRun[]; loading: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const { canWrite } = useRepo();
  if (loading) return <SkeletonRows />;
  if (runs.length === 0) return <Empty title="No finished run yet">{canWrite ? "Turn a job on, or run it now." : "Each run is listed here with what it printed."}</Empty>;
  const longest = Math.max(...runs.map((r) => r.durationSec ?? 0), 1);
  return (
    <div className="scroll-x"><table className="table">
      <thead><tr><th>Job</th><th>Result</th><th>Started</th><th className="num">Took</th><th style={{ inlineSize: "24%" }} /><th /></tr></thead>
      <tbody>{runs.map((r) => {
        const more = Boolean(r.output || r.error);
        return (
          <Fragment key={r.logId}>
            <tr className={more ? "go" : undefined} onClick={() => more && setOpen(open === r.logId ? null : r.logId)}>
              <td className="name">{jobName(r.jobName)}</td>
              <td><Status tone={r.status === "SUCCEEDED" ? "ok" : r.status === "STOPPED" ? "off" : "crit"}>{r.status === "SUCCEEDED" ? "Done" : r.status === "STOPPED" ? "Stopped" : "Failed"}</Status></td>
              <td className="nowrap">{dbDateTime(r.startedAt)}</td><td className="num nowrap">{duration(r.durationSec)}</td>
              <td><div className="took"><i style={{ inlineSize: `${Math.max(1, ((r.durationSec ?? 0) / longest) * 100)}%` }} className={r.status === "SUCCEEDED" ? "" : "bad"} /></div></td>
              <td>{more && <button className="disclose" aria-expanded={open === r.logId} aria-label="Output"><ChevronRight size={16} /></button>}</td>
            </tr>
            {open === r.logId && <tr><td colSpan={6} className="output"><pre className="log">{[r.error, r.output].filter(Boolean).join("\n\n")}</pre></td></tr>}
          </Fragment>
        );
      })}</tbody>
    </table></div>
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
  const { connection, status, may } = useRepo();
  const [which, setWhich] = useState<"" | "op.*" | "model.*" | "report.*">("");
  const [, go] = useLocation();
  const jobs = useApi<JobInfo[]>(["c", connection?.id, "jobs"], connection && status?.installed ? `/connections/${connection.id}/jobs` : null, { refetchInterval: (q) => (q.state.data?.some((j) => j.running) ? 10_000 : 60_000) });
  const runs = useApi<JobRun[]>(["c", connection?.id, "job-runs", jobs.data?.map((j) => j.runCount).join()], jobs.data ? `/connections/${connection!.id}/job-runs${query({ limit: 100 })}` : null);
  const tasks = useTasks({ limit: 200, ...(which ? { kind: which } : {}) });
  const setup = useRun((t) => go(`/tasks/${t.id}`));
  if (tab !== "" && tab !== "tasks") return <Redirect to="/jobs" />;
  const off = jobs.data?.filter((j) => !j.enabled) ?? [];
  return (
    <div className="page">
      <PageHead title="Jobs" lead={tab ? "What this control center ran: reports, checks, refreshes, training." : "The jobs that keep the repository current. They run inside the database, whether or not this control center is up."} />
      <Tabs label="Jobs" at={tab} base="/jobs" tabs={[["", "In the database"], ["tasks", "From here"]]} />
      {tab === "tasks" ? <>
        <div className="toolbar"><Segmented label="Kind" value={which} onChange={setWhich} options={[["", "All"], ["op.*", "Operations"], ["model.*", "Models"], ["report.*", "Reports"]]} /></div>
        <section className="panel">{tasks.isPending ? <SkeletonRows /> : <TaskTable tasks={tasks.data ?? []} empty="Nothing has run from here yet" />}</section>
      </> : <>
        {jobs.error && <Notice tone="crit">{jobs.error.message}</Notice>}
        {jobs.isPending ? <section className="panel"><SkeletonRows n={3} h={36} /></section> : jobs.data?.length === 0 ? (
          <section className="panel"><Empty title="The scheduler jobs are not installed" actions={may("admin") && !connection?.readOnly && <Button kind="primary" icon={<CirclePlay />} busy={setup.isPending} onClick={() => setup.mutate({ kind: "setup.jobs" })}>Create the jobs</Button>}>An hourly collect and a nightly run that purges, trains and refreshes. They start switched off.</Empty></section>
        ) : jobs.data && <section className="panel"><ul className="jobs">{jobs.data.map((j) => <JobRow key={j.jobName} job={j} last={runs.data?.find((r) => r.jobName === j.jobName)} />)}</ul></section>}
        {off.length > 0 && jobs.data && off.length === jobs.data.length && <Notice tone="warn">{off.length === 1 ? "The job is" : "Both jobs are"} off, so nothing arrives and nothing is recomputed unless someone starts it.</Notice>}
        <Panel title="Runs" flush about={runs.data && runs.data.length > 1 ? `The last ${runs.data.length}, newest first` : undefined}><Runs runs={runs.data ?? []} loading={jobs.isPending || (jobs.isSuccess && runs.isPending)} /></Panel>
      </>}
    </div>
  );
}
