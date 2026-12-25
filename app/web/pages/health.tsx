import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Play } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { isDone, type ArtifactInfo } from "../../shared/domain.ts";
import { parseDoctor, type CheckItem, type CheckSection, type CheckStatus } from "../lib/doctor.ts";
import { instant, instantAgo, plural } from "../lib/format.ts";
import { useRepo, useRun, useTasks } from "../lib/repo.tsx";
import { TaskProgress } from "../shell.tsx";
import { Button, cx, Dot, Empty, Notice, SkeletonRows, type Tone } from "../ui/kit.tsx";
import { PageHead } from "../ui/table.tsx";

const TONE: Record<CheckStatus, Tone> = { PASS: "ok", WARN: "warn", FAIL: "crit", INFO: "off" };
/** Section titles are written for a terminal; these say what the section answers. */
const TITLE: Record<number, string> = { 1: "Schema", 4: "Privileges", 7: "Is there enough history", 8: "Installation", 9: "Configuration", 10: "Refresh, jobs and copies", 11: "Targets", 12: "Alert volume" };

const Items = ({ items }: { items: readonly CheckItem[] }) => (
  <ul className="checks">{items.map((c, i) => (
    <li key={i}><Dot tone={TONE[c.status]} /><span className="label">{c.label}</span><span className="grow soft">{c.detail}{c.notes.length > 0 && <span className="muted small" style={{ display: "block" }}>{c.notes.join(" ")}</span>}</span></li>
  ))}</ul>
);

const loud = (i: CheckItem) => i.status === "WARN" || i.status === "FAIL";
const nameOf = (s: CheckSection) => TITLE[s.no ?? 0] ?? s.title;

function useDoctor(file: ArtifactInfo | undefined) {
  const { data, error } = useQuery({ enabled: file !== undefined, queryKey: ["artifact", file?.id], staleTime: Infinity, queryFn: async () => {
    const r = await fetch(`/api/v1/artifacts/${file!.id}`);
    if (!r.ok) throw new Error(`The server answered ${r.status}`);
    return r.text();
  } });
  const sections = useMemo(() => (data ? parseDoctor(data).filter((x) => x.items.length > 0) : []), [data]);
  const all = sections.flatMap((x) => x.items);
  return { sections, error, loading: !data, failed: all.filter((i) => i.status === "FAIL").length, look: all.filter((i) => i.status === "WARN").length, fine: all.filter((i) => i.status === "PASS").length };
}

/** A finished doctor run: one lamp per check, lit where it needs a look. A section opens below. */
export function Doctor({ file }: { file: ArtifactInfo }) {
  const { sections, error, loading } = useDoctor(file);
  const [pick, setPick] = useState<string | null>(null);
  if (error) return <Notice tone="crit">{error.message}</Notice>;
  if (loading) return <section className="panel"><SkeletonRows /></section>;
  const shown = sections.filter((s) => (pick === null ? s.items.some(loud) : s.title === pick));
  return (
    <>
      <div className="board-frame bleed"><div className="board lamps" role="group" aria-label="Checks by section">{sections.map((s) => {
        const [bad, look, fine] = (["FAIL", "WARN", "PASS"] as const).map((x) => s.items.filter((i) => i.status === x).length) as [number, number, number];
        return (
          <button key={s.title} type="button" className={cx("lamp-card", bad ? "crit" : look ? "warn" : "")} aria-pressed={pick === s.title} onClick={() => setPick(pick === s.title ? null : s.title)}>
            <b>{nameOf(s)}</b>
            <span className="bulbs" aria-hidden>{s.items.filter((i) => i.status !== "INFO").map((i, n) => <i key={n} className={TONE[i.status]} title={i.label} />)}</span>
            <span className="says">{[bad && `${bad} failed`, look && `${look} to look at`, fine && `${fine} fine`].filter(Boolean).join(", ") || plural(s.items.length, "note")}</span>
          </button>
        );
      })}</div></div>
      {shown.length > 0 && <section className="panel sections">{shown.map((s) => {
        const first = pick === null ? s.items.filter(loud) : s.items;
        const rest = s.items.length - first.length;
        return (
          <div key={s.title} className="section">
            <h3>{nameOf(s)}</h3>
            <div className="stack">
              <Items items={first} />
              {rest > 0 && <button type="button" className="link small" onClick={() => setPick(s.title)}>{plural(rest, "more check")} of this section</button>}
              {s.text.length > 0 && (pick !== null || first.length > 0) && <details open><summary>Details</summary><pre className="log">{s.text.join("\n")}</pre></details>}
            </div>
          </div>
        );
      })}</section>}
    </>
  );
}

export function Health() {
  const { status } = useRepo();
  const runs = useTasks({ kind: "health.doctor", limit: 10 });
  const run = useRun();
  const busy = runs.data?.find((t) => !isDone(t.state));
  const last = runs.data?.find((t) => t.state === "ok");
  const failed = runs.data?.[0]?.state === "failed" ? runs.data[0] : null;
  const found = useDoctor(last?.artifacts[0]);
  const title = found.loading ? "Health" : found.failed ? `${plural(found.failed, "check")} failed` : found.look ? `Nothing failed, ${found.look} to look at` : `All ${found.fine} checks pass`;
  const button = <Button kind={last ? undefined : "primary"} icon={<Play />} busy={run.isPending || busy !== undefined} onClick={() => run.mutate({ kind: "health.doctor" })}>Check now</Button>;
  return (
    <div className="page">
      <PageHead title={title} lead={<>Privileges, configuration, history, jobs, targets and alert noise, checked by the suite's own doctor script.{last && <span title={instant(last.endedAt)}> Last run {instantAgo(last.endedAt)}.</span>}</>}
        actions={<>{last?.artifacts[0] && <Link className="btn" href={`/tasks/${last.id}`}><ExternalLink />Open the run</Link>}{last && button}</>} />
      {status && status.invalidObjects > 0 && <Notice tone="crit">{plural(status.invalidObjects, "object")} of the suite in this schema {status.invalidObjects === 1 ? "is" : "are"} invalid. Installing again rebuilds them.</Notice>}
      {failed && <Notice tone="crit" action={<Link className="link" href={`/tasks/${failed.id}`}>Open</Link>}>The last check failed: {failed.error}</Notice>}
      {busy && <section className="panel"><div className="body stack"><span className="strong">Checking</span><TaskProgress task={busy} /></div></section>}
      {runs.isPending ? <section className="panel"><SkeletonRows /></section> : last?.artifacts[0] ? <Doctor file={last.artifacts[0]} /> : !busy && <section className="panel"><Empty title="Never checked" actions={button}>It takes a minute or two and changes nothing.</Empty></section>}
    </div>
  );
}
