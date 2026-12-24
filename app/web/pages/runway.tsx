import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { RunwayMark, RunwayScale } from "../charts/runway.tsx";
import { ago, bytes, day, dbDate, gib, inDays, instantAgo, pct, plural } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { fillDay, trusted, useDbNow, useRepo, useRows, useRun, useSeriesFull, useTaskKinds, useTasks, type Row } from "../lib/repo.tsx";
import { atLimit, kindRank, seriesPath } from "../lib/words.ts";
import { Button, cx, Dot, Empty, Panel, severityTone, SkeletonRows, Status, type Tone } from "../ui/kit.tsx";

type Fit = Row<"fit">;
interface Deadline {
  key: string;
  name: string;
  where: string;
  path: string;
  days: number;
  worst: number | null;
  best: number | null;
  lastDay: string;
  pct: number | null;
  todo: string;
  verb: string;
}

function fromFit(f: Fit, full: number): Deadline {
  const need = f.need_gib_90 ?? 0;
  const by = f.add_by_day ? ` by ${day(f.add_by_day)}` : "";
  return {
    key: `${f.kind}|${f.dbid}|${f.con_dbid}|${f.series}`, name: seriesName(f.kind, f.series), where: f.con_name === "CDB$ROOT" ? f.db_name : `${f.db_name}, ${f.con_name}`, path: seriesPath(f),
    days: f.days_to_full!, worst: f.days_to_full_lo, best: f.days_to_full_hi, lastDay: f.last_day!, pct: f.pct,
    todo: f.kind === "TBSPC" ? (need > 0 ? `Add ${gib(Math.ceil(need))}${by}` : "Nothing for 90 days") : f.pct === null ? "" : f.kind === "CPU" ? `At ${pct(f.pct)} of saturation now` : `At ${pct(f.pct)} now, ${full}% counts as full`, verb: atLimit(f.kind, full),
  };
}
function fromDisk(d: Row<"disks">, name: string): Deadline {
  return {
    key: `DISK|${d.dbid}`, name: `Disk ${d.disk_name}`, where: name, path: "/tablespaces/disks", days: d.disk_dtf!, worst: d.disk_dtf_worst, best: null, lastDay: d.newest_day!, pct: null,
    todo: `${gib(d.disk_free_gb)} free, ${plural(d.n_growing ?? 0, "tablespace")} growing`, verb: "runs out of space",
  };
}

function Headline({ list, alerts }: { list: Deadline[]; alerts: Row<"alerts">[] }) {
  const first = list[0];
  const soon = list.filter((d) => d.days <= 90).length;
  const crit = alerts.filter((a) => a.severity === "CRIT").length;
  if (!first || first.days > 365) {
    return <div className="headline"><h1>Nothing reaches its limit within a year</h1><p className="lead">{crit ? `${plural(crit, "critical alert")} open for other reasons.` : "No critical alert is open."}</p></div>;
  }
  const when = new Date(dbDate(first.lastDay).getTime() + Math.floor(first.days) * 86_400_000);
  const rest = soon - 1;
  return (
    <div className="headline">
      <h1>{first.name} {first.days < 1 ? "is at its limit now" : `${first.verb} on ${day(when)}`}</h1>
      <p className="lead">
        {first.where}, {inDays(first.days)}. {first.todo.startsWith("Add") ? `${first.todo} to stay clear for 90 days. ` : ""}
        {rest > 0 ? `${plural(rest, "more limit")} within 90 days.` : "Nothing else within 90 days."}
      </p>
    </div>
  );
}

const SHOWN = 10;

function Deadlines({ list, loading }: { list: Deadline[]; loading: boolean }) {
  const [, go] = useLocation();
  const [all, setAll] = useState(false);
  if (loading) return <Panel flush><SkeletonRows n={8} /></Panel>;
  if (list.length === 0) return <Panel><Empty title="No date to show yet">A date needs a trusted trend that reaches a limit. Tablespaces shows every fit and what it still lacks.</Empty></Panel>;
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <section className="panel">
      <div className="scroll-x">
        <table className="table">
          <thead><tr><th>What</th><th className="wide">Where</th><th className="runway"><RunwayScale /></th><th className="num">Reaches limit</th><th className="wide">What it takes</th></tr></thead>
          <tbody>
            {shown.map((d) => {
              const when = new Date(dbDate(d.lastDay).getTime() + Math.floor(d.days) * 86_400_000);
              return (
                <tr key={d.key} className="go" tabIndex={0} onClick={() => go(d.path)} onKeyDown={(e) => { if (e.key === "Enter") go(d.path); }}>
                  <td className="name"><Link href={d.path} onClick={(e) => e.stopPropagation()}>{d.name}</Link><span className="where narrow">{d.where}</span></td>
                  <td className="soft nowrap wide">{d.where}</td>
                  <td className="runway"><RunwayMark days={d.days} worst={d.worst} best={d.best} from={d.lastDay} /></td>
                  <td className={cx("num nowrap strong", d.days <= 30 && "t-crit", d.days > 30 && d.days <= 90 && "t-warn")}>{day(when)}</td>
                  <td className="soft nowrap wide">{d.todo}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="foot spread">
        <span className="legend-line"><i className="lg-span" />worst case to expected day<i className="lg-at" />expected day</span>
        {list.length > SHOWN && <button className="link" onClick={() => setAll(!all)}>{all ? "Show the first 10" : `Show all ${list.length}`}</button>}
      </div>
    </section>
  );
}

function OpenAlerts({ alerts, loading }: { alerts: Row<"alerts">[]; loading: boolean }) {
  const loud = alerts.filter((a) => a.severity !== "INFO").sort((a, b) => a.severity.localeCompare(b.severity) || kindRank(a.kind) - kindRank(b.kind));
  return (
    <Panel title="Open alerts" flush actions={<Link className="link small" href="/alerts">All {alerts.length}</Link>}>
      {loading ? <SkeletonRows n={5} /> : loud.length === 0 ? <Empty title="No warning is open" /> : (
        <ul className="feed">
          {loud.slice(0, 7).map((a) => (
            <li key={a.state_key}><Link href={`/alerts?key=${encodeURIComponent(a.state_key)}`}><Dot tone={severityTone(a.severity)} /><span className="grow">{a.message}</span><span className="muted small nowrap">{(a.age_days ?? 0) < 1 ? "new" : `${Math.floor(a.age_days!)} d`}</span></Link></li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Step({ title, tone, when, detail, action }: { title: string; tone: Tone; when: string; detail: ReactNode; action?: ReactNode }) {
  return <li><Dot tone={tone} /><div className="grow"><div className="spread"><span className="strong">{title}</span><span className="muted small nowrap">{when}</span></div><div className="soft small">{detail}</div></div>{action}</li>;
}

/** The four steps data takes from AWR to a reader, in the order they depend on each other. */
export function Pipeline() {
  const { status, canWrite } = useRepo();
  const now = useDbNow();
  const { rows: targets } = useRows("targets");
  const { rows: models } = useRows("models");
  const reports = useTasks({ kind: "report.*", state: "ok", limit: 1 }).data ?? [];
  const live = useTasks({ state: "queued,running", limit: 20 }).data ?? [];
  const run = useRun();
  const kinds = useTaskKinds();
  const age = (s: string | null | undefined) => (s && now ? now.getTime() - dbDate(s).getTime() : null);
  const last = (list: (string | null)[]) => list.filter((x): x is string => x !== null).sort().at(-1) ?? null;
  const bad = targets.filter((t) => t.enabled === "Y" && t.collect_state !== "OK" && t.collect_state !== null);
  const failed = models.filter((m) => m.status === "FAILED").length;
  const collected = last(targets.map((t) => t.last_ok_at));
  const trained = last(models.map((m) => m.trained_at));
  const refreshed = status?.lastOkRun?.startedAt ?? null;
  const button = (kind: string, label: string) => {
    if (!canWrite || !kinds.some((k) => k.kind === kind)) return null;
    const busy = live.some((t) => t.kind === kind || (t.kind === "op.update" && kind !== "model.train_all"));
    return <Button small busy={busy} onClick={() => run.mutate({ kind })}>{label}</Button>;
  };
  const stale = (s: string | null, hours: number): Tone => (s === null ? "off" : (age(s) ?? 0) > hours * 3600_000 ? "warn" : "ok");
  return (
    <Panel title="Pipeline" flush>
      <ol className="pipeline">
        {status?.hasRepo && <Step title="Collect" tone={bad.length ? "crit" : stale(collected, 36)} when={ago(age(collected))} action={button("op.collect", "Collect")}
          detail={bad.length ? <Link className="link" href="/targets">{plural(bad.length, "target")} not collecting</Link> : `${plural(targets.length, "database")}, all copied`} />}
        <Step title="Train" tone={failed ? "warn" : stale(trained, 7 * 24)} when={ago(age(trained))} action={button("model.train_all", "Train")}
          detail={models.length === 0 ? "No model yet: forecasts use the regression" : failed ? <Link className="link" href="/models">{plural(failed, "model")} failed</Link> : plural(models.length, "model")} />
        <Step title="Refresh" tone={status?.lastRun?.status === "RUNNING" ? "run" : stale(refreshed, 36)} when={status?.lastRun?.status === "RUNNING" ? "running" : ago(age(refreshed))} action={button("op.refresh", "Refresh")}
          detail={status?.lastOkRun ? "What every page here shows" : "Nothing computed yet"} />
        <Step title="Report" tone={reports[0] ? "ok" : "off"} when={instantAgo(reports[0]?.endedAt)} detail={reports[0]?.title ?? "None written yet"} action={<Link className="btn small" href="/reports">Reports</Link>} />
      </ol>
    </Panel>
  );
}

function Databases() {
  const now = useDbNow();
  const { setScope, scope } = useRepo();
  const { rows: coverage } = useRows("coverage");
  const { rows: targets } = useRows("targets");
  const { rows: alerts } = useRows("alerts");
  const { rows: tablespaces } = useRows("tablespaces");
  const { rows: shared } = useRows("tablespace_shared");
  if (scope !== null || coverage.length < 2) return null;
  return (
    <Panel title="Databases" flush>
      <div className="scroll-x">
        <table className="table">
          <thead><tr><th>Database</th><th>Alerts</th><th className="num">Tablespaces</th><th className="num">Allocated</th><th>Trust in the forecasts</th><th className="num">History</th><th>Newest snapshot</th></tr></thead>
          <tbody>
            {coverage.filter((c) => c.retired !== "Y").map((c) => {
              const t = targets.find((x) => x.dbid === c.dbid);
              const own = alerts.filter((a) => a.dbid === c.dbid);
              const count = (s: string) => own.filter((a) => a.severity === s).length;
              const age = c.newest_snap && now ? Math.max(0, now.getTime() - dbDate(c.newest_snap).getTime()) : null;
              const n = c.n_series || 1;
              return (
                <tr key={c.dbid} className="go" tabIndex={0} onClick={() => { setScope(c.dbid); window.scrollTo(0, 0); }} onKeyDown={(e) => { if (e.key === "Enter") setScope(c.dbid); }}>
                  <td className="name">{t?.target_name ?? c.db_name}</td>
                  <td>{own.length === 0 ? <span className="muted">none</span> : <span className="row">{(["CRIT", "WARN", "INFO"] as const).filter(count).map((s) => <Status key={s} tone={severityTone(s)}>{count(s)}</Status>)}</span>}</td>
                  <td className="num">{tablespaces.filter((x) => x.dbid === c.dbid).length}</td>
                  <td className="num">{bytes(shared.filter((x) => x.dbid === c.dbid).reduce((a, x) => a + (x.alloc_gb ?? 0), 0) * 2 ** 30)}</td>
                  <td><span className="mix" role="img" aria-label={c.summary}><i className="good" style={{ flex: (c.n_ok ?? 0) / n }} /><i className="flat" style={{ flex: (c.n_flat ?? 0) / n }} /><i className="weak" style={{ flex: ((c.n_low_confidence ?? 0) + (c.n_cyclic ?? 0)) / n }} /><i className="thin" style={{ flex: (c.n_insufficient ?? 0) / n }} /></span><span className="muted small">{c.n_ok} of {c.n_series} trusted</span></td>
                  <td className="num">{plural(Math.round(c.history_days ?? 0), "day")}</td>
                  <td>{c.is_stale === "Y" ? <Status tone="crit"><span className="t-crit">{ago(age)}</span></Status> : <Status tone="ok">{ago(age)}</Status>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function Runway() {
  const full = useSeriesFull();
  const fit = useRows("fit");
  const disks = useRows("disks");
  const containers = useRows("containers");
  const alerts = useRows("alerts");
  const nameOf = new Map(containers.rows.map((c) => [c.dbid, c.target_name]));
  const list = [
    ...fit.rows.filter((f) => trusted(f) && f.days_to_full !== null && fillDay(f)).map((f) => fromFit(f, full)),
    ...disks.rows.filter((d) => d.disk_dtf !== null && d.newest_day && (d.n_growing_ok ?? 0) > 0).map((d) => fromDisk(d, nameOf.get(d.dbid) ?? "")),
  ].filter((d) => d.days <= 730).sort((a, b) => a.days - b.days);
  return (
    <div className="page">
      {fit.loading || alerts.loading ? <div className="stack"><SkeletonRows n={2} h={26} /></div> : <Headline list={list} alerts={alerts.rows} />}
      <Deadlines list={list} loading={fit.loading} />
      <div className="cols"><OpenAlerts alerts={alerts.rows} loading={alerts.loading} /><Pipeline /></div>
      <Databases />
    </div>
  );
}
