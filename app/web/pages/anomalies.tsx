import { useMemo, useState } from "react";
import { Link } from "wouter";
import { api, useAction } from "../lib/api.ts";
import { DAY_MS, day, dbDate, dbDateTime, num, plural } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { useRepo, useRows, type Row } from "../lib/repo.tsx";
import { alertKind, seriesPath } from "../lib/words.ts";
import { Button, cx, Dot, Empty, Panel, SearchBox, Segmented, severityTone, SkeletonRows, Status, Tip } from "../ui/kit.tsx";
import { DataTable, ExportMenu, PageHead } from "../ui/table.tsx";

type Anomaly = Row<"anomalies">;
const SPAN = 42;
const RANK = { CRIT: 0, WARN: 1, INFO: 2 } as Record<string, number>;
const MODE: Record<string, string> = { TRAILING: "the days before", SAME_DOW: "the same weekday", HOUR_OF_WEEK: "the same hour of the week", SHIFT: "the weeks before" };
const seriesOf = (a: Anomaly) => `${a.kind}|${a.dbid}|${a.con_dbid}|${a.series}`;
const dayOf = (a: Anomaly) => (a.obs_day ?? a.ts).slice(0, 10);

interface Lane { key: string; first: Anomaly; days: Map<string, Anomaly[]>; worst: number }

/** On a narrow screen the newest days are the ones to see first. */
const toEnd = (el: HTMLElement | null) => {
  if (el) el.scrollLeft = el.scrollWidth;
};

function Strip({ rows, end, picked, onPick }: { rows: readonly Anomaly[]; end: Date; picked: string | null; onPick(k: string | null): void }) {
  const { scope } = useRepo();
  const [all, setAll] = useState(false);
  const days = Array.from({ length: SPAN }, (_, i) => new Date(end.getTime() - (SPAN - 1 - i) * DAY_MS).toISOString().slice(0, 10));
  const lanes = useMemo(() => {
    const m = new Map<string, Lane>();
    for (const a of rows) {
      const k = seriesOf(a);
      const lane = m.get(k) ?? { key: k, first: a, days: new Map<string, Anomaly[]>(), worst: 3 };
      const d = dayOf(a);
      lane.days.set(d, [...(lane.days.get(d) ?? []), a]);
      lane.worst = Math.min(lane.worst, RANK[a.sev ?? ""] ?? 3);
      m.set(k, lane);
    }
    return [...m.values()].sort((a, b) => a.worst - b.worst || b.days.size - a.days.size);
  }, [rows]);
  const shown = all ? lanes : lanes.slice(0, 14);
  return (
    <section className="panel">
      <div className="scroll-x" ref={toEnd}>
        <table className="strip">
          <thead><tr><th />{days.map((d, i) => <th key={d}>{i % 7 === 0 ? <span>{day(`${d}T00:00:00`)}</span> : null}</th>)}</tr></thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.key} data-on={picked === l.key || undefined}>
                <th scope="row"><button onClick={() => onPick(picked === l.key ? null : l.key)}><span className="strong truncate">{seriesName(l.first.kind, l.first.series)}</span><span className="muted tiny truncate">{scope === null ? `${l.first.db_name}, ${l.first.con_name}` : l.first.con_name}</span></button></th>
                {days.map((d) => {
                  const own = l.days.get(d);
                  if (!own) return <td key={d}><i /></td>;
                  const a = own.reduce((x, y) => ((RANK[x.sev ?? ""] ?? 3) <= (RANK[y.sev ?? ""] ?? 3) ? x : y));
                  return <td key={d}><Tip text={a.message}><Link href={seriesPath(l.first)} className={cx("hit", severityTone(a.sev), a.anomaly_flag === "LOW" && "low")} aria-label={a.message} /></Tip></td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="foot spread">
        <span className="legend-line"><i className="lg-hit crit" />critical<i className="lg-hit warn" />warning<i className="lg-hit info" />note<i className="lg-hit info low" />unusually low</span>
        {lanes.length > 14 && <button className="link" onClick={() => setAll(!all)}>{all ? "Show the first 14" : `Show all ${lanes.length} series`}</button>}
      </div>
    </section>
  );
}

/** Series that cry too often, with the two knobs that quiet them. */
function Noisy() {
  const { connection, canWrite } = useRepo();
  const volume = useRows("anomaly_volume", { noisy: "Y" });
  const cfg = useRows("config");
  const names = useRows("containers");
  const set = useAction((values: Record<string, number>) => api("PATCH", `/connections/${connection!.id}/config`, { values }), { refresh: [["c", connection?.id, "data", "config"]], done: "Saved. The next refresh judges with it." });
  if (volume.rows.length === 0) return null;
  const knob = (k: string | null) => cfg.rows.find((r) => r.cfg_name === k)?.cfg_value ?? null;
  const where = (v: Row<"anomaly_volume">) => names.rows.find((c) => c.dbid === v.dbid && c.con_dbid === v.con_dbid)?.db_pdb ?? "";
  return (
    <Panel title="Too noisy" flush about="These are flagged so often that nobody will read them any more. Raising a floor ignores deviations below it, for every series of that unit.">
      <ul className="noisy">
        {volume.rows.map((v) => {
          const floor = knob(v.floor_knob);
          const mode = knob(v.mode_knob);
          const raised = floor !== null && v.suggested_floor !== null && floor >= v.suggested_floor;
          const off = mode !== null && v.mode_bit !== null && (mode & v.mode_bit) === 0;
          return (
            <li key={`${v.dbid}${v.con_dbid}${v.alert_kind}${v.series}${v.baseline_mode}`}>
              <div className="grow"><span className="strong">{v.series}</span> <span className="muted">{where(v)}</span>
                <p className="soft small">Flagged on {v.flagged_days} of {v.scored_days} days against {MODE[v.baseline_mode] ?? v.baseline_mode.toLowerCase()}. The largest deviation was {num(v.max_dev)}, the floor is {num(floor ?? v.floor_value)}.</p></div>
              {raised || off ? <Status tone="ok">Quiet from the next refresh on</Status> : canWrite && <span className="row">
                {v.floor_knob && v.suggested_floor !== null && <Button small busy={set.isPending} onClick={() => set.mutate({ [v.floor_knob!]: v.suggested_floor! })}>Raise floor to {num(v.suggested_floor)}</Button>}
                {v.mode_knob && v.mode_bit !== null && mode !== null && <Tip text={`Stops alerts from this comparison for every ${alertKind(v.alert_kind ?? "").toLowerCase()} series`}><Button small kind="quiet" busy={set.isPending} onClick={() => set.mutate({ [v.mode_knob!]: mode - v.mode_bit! })}>Stop comparing with {MODE[v.baseline_mode] ?? v.baseline_mode}</Button></Tip>}
              </span>}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

export function Anomalies() {
  const { status, scope } = useRepo();
  const anomalies = useRows("anomalies", {}, { limit: 20000 });
  const [kind, setKind] = useState<"all" | "TBSPC" | "CPU" | "SERIES">("all");
  const [text, setText] = useState("");
  const [only, setOnly] = useState<string | null>(null);
  const end = status?.lastOkRun ? dbDate(status.lastOkRun.startedAt.slice(0, 10) + "T00:00:00") : null;
  const from = end ? new Date(end.getTime() - (SPAN - 1) * DAY_MS).toISOString().slice(0, 10) : "";
  const rows = anomalies.rows.filter((a) => dayOf(a) >= from && (kind === "all" || a.kind === kind) && (text === "" || `${a.series} ${seriesName(a.kind, a.series)} ${a.db}`.toLowerCase().includes(text.toLowerCase())));
  const list = only ? rows.filter((a) => seriesOf(a) === only) : rows;
  const odd = new Set(anomalies.rows.filter((a) => a.alerting === "Y").map(seriesOf)).size;
  return (
    <div className="page">
      <PageHead title={anomalies.loading || !end ? "Anomalies" : odd ? `${plural(odd, "series", "series")} stood out in two weeks` : "Nothing stood out in two weeks"} lead="Days and hours that differ from their own past. Amber raised an alert, blue did not." actions={<ExportMenu sets={[["anomalies", "Flagged days"], ["anomaly_volume", "How noisy each series is"]]} />} />
      <div className="toolbar">
        <SearchBox value={text} onChange={setText} placeholder="Find a series" width={260} />
        <Segmented label="Kind" value={kind} onChange={setKind} options={[["all", "All"], ["TBSPC", "Tablespace growth"], ["CPU", "CPU"], ["SERIES", "Workload"]]} />
      </div>
      {anomalies.loading || !end ? <section className="panel"><SkeletonRows n={10} /></section> : rows.length === 0 ? <section className="panel"><Empty title="Nothing stands out">{`No series left its usual range in the last ${SPAN} days.`}</Empty></section> : <>
        <Strip rows={rows} end={end} picked={only} onPick={setOnly} />
        <Noisy />
        <Panel flush title={only ? seriesName(list[0]!.kind, list[0]!.series) : "Every flag"} actions={only && <button className="link small" onClick={() => setOnly(null)}>Show all series</button>}>
          <DataTable rows={list} page={40} rowKey={(a) => `${seriesOf(a)}|${a.ts}|${a.baseline_mode}|${a.anomaly_kind}`} href={seriesPath} cols={[
            { id: "at", head: "When", className: "nowrap soft", sort: (a) => a.ts, first: "desc", cell: (a) => (a.grain === "HOUR" ? dbDateTime(a.ts) : day(a.ts)) },
            { id: "s", head: "Series", className: "name", sort: (a) => seriesName(a.kind, a.series), cell: (a) => <span className="row nowrap"><Dot tone={severityTone(a.sev)} />{seriesName(a.kind, a.series)}</span> },
            { id: "db", head: "Where", className: "soft nowrap", sort: (a) => a.db, cell: (a) => (scope === null ? `${a.db_name}, ${a.con_name}` : a.con_name) },
            { id: "msg", head: "What happened", cell: (a) => <span className="clamp">{a.message}</span> },
          ]} />
        </Panel>
      </>}
    </div>
  );
}
