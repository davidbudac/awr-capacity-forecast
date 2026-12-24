import { ArrowLeft, Download, ExternalLink, FileText, RotateCcw, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { isDone, type ArtifactInfo, type TaskInfo, type TaskLogLine } from "../../shared/domain.ts";
import { api, onServerEvent, useAction, useApi } from "../lib/api.ts";
import { duration, fileSize, instant, instantFull } from "../lib/format.ts";
import { useRepo, useTaskKinds } from "../lib/repo.tsx";
import { TaskProgress, useElapsed } from "../shell.tsx";
import { Button, cx, Empty, IconButton, Notice, Panel, Skeleton, Status } from "../ui/kit.tsx";
import { PageHead } from "../ui/table.tsx";
import { RunDialog } from "../ui/run.tsx";
import { TASK_STATE } from "./jobs.tsx";
import { Doctor } from "./health.tsx";

const url = (a: ArtifactInfo, download = false) => `/api/v1/artifacts/${a.id}${download ? "?download=true" : ""}`;
const readable = (a: ArtifactInfo) => a.mime === "text/html" || a.mime === "text/plain";

/** The log as it is written: what is stored first, then what the event stream adds. */
function useLog(task: TaskInfo): TaskLogLine[] {
  const [lines, setLines] = useState<TaskLogLine[]>([]);
  const done = isDone(task.state);
  useEffect(() => {
    let live = true;
    const add = (more: TaskLogLine[]) => setLines((have) => { const last = have.at(-1)?.seq ?? -1; const fresh = more.filter((l) => l.seq > last); return fresh.length ? [...have, ...fresh] : have; });
    const off = onServerEvent((e) => { if (e.type === "task-log" && e.taskId === task.id) add(e.lines); });
    void api<TaskLogLine[]>("GET", `/tasks/${task.id}/log`).then((all) => { if (live) setLines((have) => [...all, ...have.filter((l) => l.seq > (all.at(-1)?.seq ?? -1))]); }).catch(() => undefined);
    return () => {
      live = false;
      off();
    };
    // Asked again when the task ends, for lines that came while the stream was away.
  }, [task.id, done]);
  return lines;
}

function Log({ lines, running }: { lines: TaskLogLine[]; running: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (ref.current && stick.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return <Empty title={running ? "Nothing printed yet" : "It printed nothing"} />;
  return <pre className="log tall" ref={ref} tabIndex={0} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>{lines.map((l) => `${l.text}\n`).join("")}</pre>;
}

function Viewer({ file, title }: { file: ArtifactInfo; title: string }) {
  return <iframe className="viewer" title={title} src={url(file)} sandbox="allow-scripts allow-popups allow-downloads allow-modals" data-text={file.mime === "text/plain" || undefined} />;
}

export function TaskPage() {
  const { id = "" } = useParams<{ id: string }>();
  const { data: task, error } = useApi<TaskInfo>(["task", id], `/tasks/${id}`, { refetchInterval: (q) => (q.state.data && isDone(q.state.data.state) ? false : 5000) });
  if (error) return <div className="page"><Empty title="This task is gone" actions={<Link className="btn" href="/jobs/tasks">All tasks</Link>}>{error.message}</Empty></div>;
  if (!task) return <div className="page"><Skeleton h={34} w={360} /><Skeleton h={420} /></div>;
  return <TaskView key={task.id} task={task} />;
}

function TaskView({ task }: { task: TaskInfo }) {
  const [, go] = useLocation();
  const { canWrite, session } = useRepo();
  const kinds = useTaskKinds();
  const kind = kinds.find((k) => k.kind === task.kind);
  const lines = useLog(task);
  const sec = useElapsed(task);
  const [again, setAgain] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const done = isDone(task.state);
  const pages = task.artifacts.filter(readable);
  const file = pages.find((a) => a.id === shown) ?? pages[0];
  const report = kind?.group === "report" || kind?.group === "drill";
  const cancel = useAction(() => api("POST", `/tasks/${task.id}/cancel`), { refresh: [["task", task.id], ["tasks"]] });
  const remove = useAction(() => api("DELETE", `/tasks/${task.id}`), { refresh: [["tasks"]], done: "Deleted", onSuccess: () => go(report ? "/reports" : "/jobs/tasks") });
  const mine = task.actor === session.user?.username;
  const back: [string, string] = report ? ["/reports", "Reports"] : kind?.group === "health" ? ["/health", "Health"] : ["/jobs/tasks", "Jobs"];
  return (
    <div className="page">
      <PageHead back={<Link href={back[0]} className="back"><ArrowLeft />{back[1]}</Link>} title={task.title}
        lead={<span className="row wrap loose"><Status tone={TASK_STATE[task.state].tone}>{TASK_STATE[task.state].name}</Status><span title={instantFull(task.startedAt)}>{instant(task.startedAt ?? task.createdAt)}{sec !== null && done ? `, took ${duration(sec)}` : ""}, by {task.trigger === "schedule" ? "a schedule" : task.actor}</span></span>}
        actions={<>
          {!done && (canWrite || mine) && <Button icon={<Square />} busy={cancel.isPending} onClick={() => cancel.mutate(undefined)}>Stop</Button>}
          {file && <a className="btn" href={url(file)} target="_blank" rel="noreferrer"><ExternalLink />Open alone</a>}
          {task.artifacts.length === 1 && <a className="btn" href={url(task.artifacts[0]!, true)}><Download />Download</a>}
          {done && kind && <Button icon={<RotateCcw />} onClick={() => setAgain(true)}>Run again</Button>}
          {done && canWrite && <IconButton label="Delete this run and its files" busy={remove.isPending} onClick={() => remove.mutate(undefined)}><Trash2 /></IconButton>}
        </>} />
      {task.error && <Notice tone="crit">{task.error}</Notice>}
      {!done && <section className="panel"><div className="body stack"><TaskProgress task={task} /><p className="soft">{kind?.summary}</p></div></section>}
      {task.artifacts.length > 1 && <div className="files">{task.artifacts.map((a) => (
        <div key={a.id} className={cx("file", a.id === file?.id && "on")}><FileText /><button className="grow truncate" disabled={!readable(a)} onClick={() => setShown(a.id)}>{a.name}</button><span className="muted small">{fileSize(a.bytes)}</span><a className="link" href={url(a, true)} aria-label={`Download ${a.name}`}><Download size={16} /></a></div>
      ))}</div>}
      {task.kind === "health.doctor" && file ? <Doctor file={file} /> : file && <Viewer file={file} title={task.title} />}
      {done && task.artifacts.length === 1 && !file && <Panel><div className="spread"><span className="row"><FileText size={18} />{task.artifacts[0]!.name}<span className="muted">{fileSize(task.artifacts[0]!.bytes)}</span></span><a className="btn primary" href={url(task.artifacts[0]!, true)}><Download />Download</a></div></Panel>}
      {(!file || !done || task.state === "failed") && <Panel title="Log" flush><Log lines={lines} running={!done} /></Panel>}
      {file && done && task.state !== "failed" && lines.length > 0 && <details className="more"><summary>Log</summary><Log lines={lines} running={false} /></details>}
      {again && kind && <RunDialog kind={kind} initial={task.params} onClose={() => setAgain(false)} />}
    </div>
  );
}
