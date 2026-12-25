import { CalendarClock, Download, FilePlus2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { isDone, type TaskInfo, type TaskKindInfo } from "../../shared/domain.ts";
import { duration, fileSize, instant, instantAgo } from "../lib/format.ts";
import { useRepo, useTaskKinds, useTasks } from "../lib/repo.tsx";
import { TaskProgress } from "../shell.tsx";
import { Button, Empty, Panel, Segmented, SkeletonRows, Status } from "../ui/kit.tsx";
import { DataTable, PageHead } from "../ui/table.tsx";
import { RunDialog } from "../ui/run.tsx";
import { TASK_STATE } from "../lib/words.ts";

/** What each report looks like on paper, drawn small. */
const SKETCH: Record<string, ReactNode> = {
  "report.html": <><rect x="10" y="12" width="40" height="4" className="a" /><path d="M10 52 24 47 38 48 52 39 66 34 80 26" className="l" /><path d="M80 26 104 16" className="f" /><path d="M10 14.5H110" transform="translate(0 6)" className="lim" /><rect x="10" y="62" width="46" height="24" className="b" /><rect x="64" y="62" width="46" height="24" className="b" /></>,
  "report.brief": <><rect x="10" y="12" width="70" height="6" className="a" /><rect x="10" y="24" width="50" height="3" className="t" />{[0, 1, 2, 3, 4].map((i) => <g key={i}><rect x="10" y={38 + i * 10} width="26" height="3" className="t" /><rect x={44} y={37 + i * 10} width={14 + i * 12} height="5" className={i === 0 ? "c" : i < 3 ? "w" : "b"} /></g>)}</>,
  "report.text": <>{[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => <g key={i}><rect x="10" y={12 + i * 8} width={i === 0 ? 60 : 24} height="2.5" className={i === 0 ? "a" : "t"} />{i > 1 && <><rect x="42" y={12 + i * 8} width="16" height="2.5" className="t" /><rect x="66" y={12 + i * 8} width="12" height="2.5" className="t" /><rect x="86" y={12 + i * 8} width={12 + ((i * 7) % 11)} height="2.5" className="t" /></>}</g>)}</>,
  "report.csv": <>{[0, 1, 2, 3, 4, 5].map((i) => <g key={i}>{[0, 1, 2, 3].map((j) => <rect key={j} x={10 + j * 25.5} y={12 + i * 13} width="23.5" height="11" className={i === 0 ? "h" : "b"} />)}</g>)}</>,
  "export.elastic": <>{[0, 1, 2, 3, 4, 5, 6].map((i) => <g key={i}><rect x="10" y={13 + i * 11} width="3" height="5" className="a" /><rect x="17" y={14 + i * 11} width={18 + ((i * 13) % 20)} height="3" className="t" /><rect x={41 + ((i * 13) % 20)} y={14 + i * 11} width={24 + ((i * 11) % 26)} height="3" className="t" /><rect x="107" y={13 + i * 11} width="3" height="5" className="a" /></g>)}</>,
};

function KindCard({ kind, last, onRun }: { kind: TaskKindInfo; last: TaskInfo | undefined; onRun(): void }) {
  const [, go] = useLocation();
  const { canWrite } = useRepo();
  return (
    <li className="kind">
      <button className="sketch" onClick={onRun} aria-label={`Write: ${kind.title}`}><svg viewBox="0 0 120 96" aria-hidden>{SKETCH[kind.kind]}</svg></button>
      <div className="stack" style={{ gap: 4 }}>
        <h3>{kind.title}</h3>
        <p className="soft small">{kind.summary}</p>
        <p className="muted small">{last ? <>Last <Link className="link" href={`/tasks/${last.id}`}>{instantAgo(last.endedAt)}</Link></> : "Not written yet"}</p>
      </div>
      <div className="row"><Button small icon={<FilePlus2 />} onClick={onRun}>Write</Button>{canWrite && kind.schedulable && <Button small kind="quiet" icon={<CalendarClock />} onClick={() => go(`/schedules?new=${kind.kind}`)}>Schedule</Button>}</div>
    </li>
  );
}

export function Reports() {
  const kinds = useTaskKinds();
  const { may, status } = useRepo();
  const [dialog, setDialog] = useState<string | null>(null);
  const [filter, setFilter] = useState<"report.*" | "drill.*" | "export.*">("report.*");
  const tasks = useTasks({ kind: filter, limit: 200 });
  const latest = useTasks({ kind: "report.*", state: "ok", limit: 60 }).data ?? [];
  const exports = useTasks({ kind: "export.*", state: "ok", limit: 1 }).data ?? [];
  const drills = kinds.filter((k) => k.group === "drill");
  const running = kinds.find((k) => k.kind === dialog);
  const noRefresh = status?.installed && status.snapshotRunId === null;
  return (
    <div className="page">
      <PageHead title="Reports" lead="The suite's own reports, the same bytes sqlplus would spool. Write one now, or let a schedule write and send it." />
      <ul className="kinds">
        {kinds.filter((k) => (k.group === "report" || k.group === "export") && may(k.role)).map((k) => <KindCard key={k.kind} kind={k} last={[...latest, ...exports].find((t) => t.kind === k.kind)} onRun={() => setDialog(k.kind)} />)}
      </ul>
      <Panel title="Drill-downs" flush about="One series, with every number its forecast rests on. They read the views as they are now, so one takes a minute or two.">
        <ul className="lines">{drills.map((k) => <li key={k.kind}><div className="grow"><span className="strong">{k.title}</span><p className="soft small">{k.summary}</p></div><Button small onClick={() => setDialog(k.kind)}>Choose and write</Button></li>)}</ul>
      </Panel>
      <section className="panel">
        <div className="head"><h2>Written here</h2><Segmented label="Kind" value={filter} onChange={setFilter} options={[["report.*", "Reports"], ["drill.*", "Drill-downs"], ["export.*", "Exports"]]} /></div>
        {tasks.isPending ? <SkeletonRows /> : (
          <DataTable rows={tasks.data ?? []} page={30} rowKey={(t) => t.id} href={(t) => `/tasks/${t.id}`} empty={<Empty title="Nothing yet" actions={filter === "report.*" && <Button kind="primary" onClick={() => setDialog("report.html")}>Write the first report</Button>}>{noRefresh ? "A refresh must have finished before a report can read it." : undefined}</Empty>} cols={[
            { id: "t", head: "Report", className: "name", cell: (t) => <Link href={`/tasks/${t.id}`} onClick={(e) => e.stopPropagation()}>{t.title}</Link> },
            { id: "s", head: "State", cell: (t) => (isDone(t.state) ? <Status tone={TASK_STATE[t.state].tone}>{TASK_STATE[t.state].name}</Status> : <TaskProgress task={t} />) },
            { id: "at", head: "Written", className: "nowrap", cell: (t) => <span title={instant(t.endedAt)}>{instantAgo(t.endedAt ?? t.createdAt)}</span> },
            { id: "by", head: "By", className: "soft nowrap", cell: (t) => (t.trigger === "schedule" ? "schedule" : t.actor) },
            { id: "took", head: "Took", num: true, className: "nowrap", cell: (t) => (t.startedAt && t.endedAt ? duration((Date.parse(t.endedAt) - Date.parse(t.startedAt)) / 1000) : "") },
            { id: "size", head: "Size", num: true, className: "nowrap", cell: (t) => (t.artifacts.length ? fileSize(t.artifacts.reduce((a, f) => a + f.bytes, 0)) : "") },
            { id: "dl", head: "", num: true, cell: (t) => t.artifacts.length === 1 && <a className="link" href={`/api/v1/artifacts/${t.artifacts[0]!.id}?download=true`} aria-label={`Download ${t.artifacts[0]!.name}`} onClick={(e) => e.stopPropagation()}><Download size={16} /></a> },
          ]} />
        )}
      </section>
      {running && <RunDialog kind={running} onClose={() => setDialog(null)} />}
    </div>
  );
}
