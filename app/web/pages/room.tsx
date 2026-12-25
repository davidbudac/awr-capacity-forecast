import { CircleStop, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import type { RepositoryStatus, TaskInfo } from "../../shared/domain.ts";
import { useWidth } from "../charts/size.ts";
import { BoardView } from "../board/board.tsx";
import type { Board } from "../board/model.ts";
import { useBoard, useControls, useJobRuns, useJobs, useRuns, useSchedules, type Controls } from "../board/state.ts";
import { RANGES, Tape, useStageLanes, type Lane } from "../board/tape.tsx";
import { duration, instant } from "../lib/format.ts";
import { useLog } from "../lib/log.ts";
import { useApi } from "../lib/api.ts";
import { useRepo, useRows, useTasks } from "../lib/repo.tsx";
import { TaskProgress } from "../shell.tsx";
import { Button, cx, Segmented, Skeleton } from "../ui/kit.tsx";

function RunCard({ task, c }: { task: TaskInfo; c: Controls }) {
  const { canWrite, session } = useRepo();
  const lines = useLog(task);
  const queued = task.state === "queued";
  return (
    <li className={cx("run-card", queued && "queued")}>
      <div className="spread"><h3 className="truncate"><Link href={`/tasks/${task.id}`}>{task.title}</Link></h3>{(canWrite || task.actor === session.user?.username) && <Button small icon={<CircleStop />} aria-label={`Stop ${task.title}`} busy={c.cancel.isPending && c.cancel.variables.id === task.id} onClick={() => c.cancel.mutate(task)}>Stop</Button>}</div>
      <TaskProgress task={task} />
      {lines.length > 0 && <div className="tail" aria-hidden>{lines.slice(-4).map((l) => `${l.text}\n`).join("")}</div>}
    </li>
  );
}

/** Beside the tape: what runs now, or what will. */
function Now({ board, tasks, lanes, now, c }: { board: Board; tasks: readonly TaskInfo[]; lanes: readonly Lane[]; now: number; c: Controls }) {
  const { canWrite } = useRepo();
  const next = lanes.flatMap((l) => l.plan).filter((p) => p.at > now).sort((a, b) => a.at - b.at).slice(0, 5);
  const drivers = [board.collect, board.nightly].filter((d) => d?.running);
  const off = [board.collect, board.nightly].filter((d) => d !== null && !d.job.enabled);
  /** Started from a shell, or by another control center: seen in the database, not to be stopped from here. */
  const foreign = Object.values(board.stages).filter((s) => s.flow === "live" && !s.task && !s.job);
  const running = tasks.length > 0 || drivers.length > 0 || foreign.length > 0;
  return (
    <aside className="now">
      <h2>{running ? "Running now" : "Up next"}</h2>
      {running ? <ul className="stack" style={{ gap: 12 }}>
        {drivers.map((d) => d && <li key={d.job.jobName} className="run-card"><div className="spread"><h3>{d.name}</h3>{canWrite && <Button small icon={<CircleStop />} aria-label={`Stop ${d.name}`} busy={c.job.isPending} onClick={() => c.job.mutate({ job: d.job.jobName, verb: "stop" })}>Stop</Button>}</div><span className="muted small">{d.note}, in the database</span></li>)}
        {foreign.map((s) => <li key={s.id} className="run-card"><h3>{s.title}</h3><span className="muted small">{s.note}. Started outside this control center.</span></li>)}
        {tasks.map((t) => <RunCard key={t.id} task={t} c={c} />)}
      </ul> : next.length > 0 ? <ul className="next">{next.map((p) => <li key={`${p.at}${p.text}`}><span className="in">{duration((p.at - now) / 1000)}</span><span className="truncate">{p.text}</span><span className="muted small nowrap">{instant(new Date(p.at).toISOString())}</span></li>)}</ul>
        : <div className="stack loose"><p className="soft">{off.length > 0 ? "Nothing is planned. With both jobs on, the repository collects every hour and refreshes every night." : "Nothing is planned."}</p>
          {off.length > 0 && canWrite && <div><Button busy={c.job.isPending} onClick={() => { for (const d of off) if (d) c.job.mutate({ job: d.job.jobName, verb: "enable" }); }}>{off.length === 1 ? "Turn the job on" : "Turn both on"}</Button></div>}</div>}
    </aside>
  );
}

function Timeline({ board, tasks, now, c }: { board: Board; tasks: readonly TaskInfo[]; now: number; c: Controls }) {
  const [range, setRange] = useState<keyof typeof RANGES>("day");
  const jobs = useJobs().data;
  const jobRuns = useJobRuns(jobs).data ?? [];
  const { status } = useRepo();
  const { rows: log } = useRows("collect_log", {}, { allDatabases: true, limit: 2000, enabled: status?.hasRepo === true });
  const runs = useRuns();
  const recent = useTasks({ limit: 200 }).data ?? [];
  const lanes = useStageLanes({ jobs: jobs ?? [], jobRuns, log, runs, tasks: recent, schedules: useSchedules() });
  const [ref, width] = useWidth<HTMLElement>();
  const part = width > 0 && width < 560 ? 0.5 : 1;
  const [back, on] = RANGES[range];
  return (
    <div className="room-low">
      <section className="tape" ref={ref}>
        <div className="top"><h2>What ran and what will</h2><Segmented label="Range" value={range} onChange={setRange} options={[["day", "Today"], ["week", "This week"]]} /></div>
        <Tape label="Runs over time" lanes={lanes} from={now - back * part} to={now + on * part} now={now} />
      </section>
      <Now board={board} tasks={tasks} lanes={lanes} now={now} c={c} />
    </div>
  );
}

function RepoButton({ id, name, on, onPick }: { id: string; name: string; on: boolean; onPick(): void }) {
  const { data } = useApi<RepositoryStatus>(["c", id, "status"], `/connections/${id}/status`, { refetchInterval: 60_000 });
  const flow = !data ? "off" : !data.reachable || !data.installed ? "fault" : data.lastRun?.status === "RUNNING" ? "live" : "idle";
  return <button type="button" aria-pressed={on} onClick={onPick} title={data?.error ?? undefined}><i className={cx("lamp", flow)} />{name}<span className="sr">{{ off: "", fault: "does not answer", live: "refreshing", idle: "answers" }[flow]}</span></button>;
}

export function Room() {
  const { connections, connection, select, status, canWrite } = useRepo();
  const state = useBoard();
  const c = useControls();
  useEffect(() => { document.title = state?.board.live ? `${state.board.title} | AWR Capacity` : "AWR Capacity"; return () => { document.title = "AWR Capacity"; }; }, [state?.board.live, state?.board.title]);
  const board = state?.board ?? null;
  const busy = board !== null && (board.stages.refresh.flow === "live" || board.stages.collect.flow === "live" || board.stages.refresh.queued);
  return (
    <div className="room">
      <header className="room-head">
        <div className="grow">{board ? <><h1>{board.title}</h1><p className="lead">{board.lead}</p></> : <><Skeleton h={40} w={420} /><Skeleton h={18} w={320} style={{ marginBlockStart: 12 }} /></>}</div>
        {canWrite && board && <Button kind="primary" icon={<RefreshCw />} disabled={busy} busy={c.start.isPending && /^op\.(update|refresh)$/.test(c.start.variables.kind)} onClick={() => c.start.mutate({ kind: status?.hasRepo ? "op.update" : "op.refresh" })}>{status?.hasRepo ? "Collect and refresh" : "Refresh"}</Button>}
        {connections.length > 1 && <div className="repos" role="group" aria-label="Repositories" style={{ flexBasis: "100%" }}>{connections.map((x) => <RepoButton key={x.id} id={x.id} name={x.name} on={x.id === connection?.id} onPick={() => select(x.id)} />)}</div>}
      </header>
      <BoardView board={board} now={state?.now ?? 0} />
      {state && <Timeline board={state.board} tasks={state.tasks} now={state.now} c={c} />}
    </div>
  );
}
