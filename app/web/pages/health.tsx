import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Play } from "lucide-react";
import { useMemo } from "react";
import { Link } from "wouter";
import { isDone, type ArtifactInfo } from "../../shared/domain.ts";
import { parseDoctor, type CheckItem, type CheckStatus } from "../lib/doctor.ts";
import { instant, instantAgo, plural } from "../lib/format.ts";
import { useRepo, useRun, useTasks } from "../lib/repo.tsx";
import { TaskProgress } from "../shell.tsx";
import { Button, Dot, Empty, Notice, SkeletonRows, Tag, type Tone } from "../ui/kit.tsx";
import { PageHead } from "../ui/table.tsx";

const TONE: Record<CheckStatus, Tone> = { PASS: "ok", WARN: "warn", FAIL: "crit", INFO: "off" };
/** Section titles are written for a terminal; these say what the section answers. */
const TITLE: Record<number, string> = { 1: "Schema", 4: "Privileges", 7: "Is there enough history", 8: "Installation", 9: "Configuration", 10: "Refresh, jobs and copies", 11: "Targets", 12: "Alert volume" };

const Items = ({ items }: { items: readonly CheckItem[] }) => (
  <ul className="checks">{items.map((c, i) => (
    <li key={i}><Dot tone={TONE[c.status]} /><span className="label">{c.label}</span><span className="grow soft">{c.detail}{c.notes.length > 0 && <span className="muted small" style={{ display: "block" }}>{c.notes.join(" ")}</span>}</span></li>
  ))}</ul>
);

/** A finished doctor run: what needs a look first, the rest folded. */
export function Doctor({ file }: { file: ArtifactInfo }) {
  const { data, error } = useQuery({ queryKey: ["artifact", file.id], staleTime: Infinity, queryFn: async () => {
    const r = await fetch(`/api/v1/artifacts/${file.id}`);
    if (!r.ok) throw new Error(`The server answered ${r.status}`);
    return r.text();
  } });
  const sections = useMemo(() => (data ? parseDoctor(data) : []), [data]);
  if (error) return <Notice tone="crit">{error.message}</Notice>;
  if (!data) return <section className="panel"><SkeletonRows /></section>;
  const all = sections.flatMap((s) => s.items);
  const n = (s: CheckStatus) => all.filter((i) => i.status === s).length;
  const quiet = (items: readonly CheckItem[]) => {
    const fine = items.filter((i) => i.status === "PASS").length;
    return [fine && `${fine} fine`, items.length > fine && plural(items.length - fine, "note")].filter(Boolean).join(", ");
  };
  const loud = (i: CheckItem) => i.status === "WARN" || i.status === "FAIL";
  return (
    <div className="stack loose">
      <div className="row wrap"><Tag tone={n("FAIL") ? "crit" : undefined}>{n("FAIL")} failed</Tag><Tag tone={n("WARN") ? "warn" : undefined}>{n("WARN")} to look at</Tag><Tag tone="ok">{n("PASS")} fine</Tag><Tag>{plural(n("INFO"), "note")}</Tag></div>
      <section className="panel sections">
        {sections.filter((s) => s.items.length > 0).map((s) => {
          const bad = s.items.filter(loud);
          const rest = s.items.filter((i) => !loud(i));
          return (
            <div key={s.title} className="section">
              <h3>{TITLE[s.no ?? 0] ?? s.title}</h3>
              <div className="stack">
                {bad.length > 0 && <Items items={bad} />}
                {rest.length > 0 && <details><summary>{quiet(rest)}</summary><Items items={rest} /></details>}
                {s.text.length > 0 && <details open={bad.length > 0}><summary>Details</summary><pre className="log">{s.text.join("\n")}</pre></details>}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}

export function Health() {
  const { status } = useRepo();
  const runs = useTasks({ kind: "health.doctor", limit: 10 });
  const run = useRun();
  const busy = runs.data?.find((t) => !isDone(t.state));
  const last = runs.data?.find((t) => t.state === "ok");
  const failed = runs.data?.[0]?.state === "failed" ? runs.data[0] : null;
  const button = <Button kind={last ? undefined : "primary"} icon={<Play />} busy={run.isPending || busy !== undefined} onClick={() => run.mutate({ kind: "health.doctor" })}>Check now</Button>;
  return (
    <div className="page">
      <PageHead title="Health" lead="Privileges, configuration, history, jobs, targets and alert noise, checked by the suite's own doctor script."
        actions={<>{last?.artifacts[0] && <Link className="btn" href={`/tasks/${last.id}`}><ExternalLink />Open the run</Link>}{last && button}</>} />
      {status && status.invalidObjects > 0 && <Notice tone="crit">{plural(status.invalidObjects, "object")} of the suite in this schema {status.invalidObjects === 1 ? "is" : "are"} invalid. Installing again rebuilds them.</Notice>}
      {failed && <Notice tone="crit" action={<Link className="link" href={`/tasks/${failed.id}`}>Open</Link>}>The last check failed: {failed.error}</Notice>}
      {busy && <section className="panel"><div className="body stack"><span className="strong">Checking</span><TaskProgress task={busy} /></div></section>}
      {runs.isPending ? <section className="panel"><SkeletonRows /></section> : last?.artifacts[0] ? <><p className="muted" title={instant(last.endedAt)}>Checked {instantAgo(last.endedAt)}</p><Doctor file={last.artifacts[0]} /></> : !busy && <section className="panel"><Empty title="Never checked" actions={button}>It takes a minute or two and changes nothing.</Empty></section>}
    </div>
  );
}
