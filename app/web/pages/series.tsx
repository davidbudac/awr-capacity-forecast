import { ArrowLeft, ChartSpline, FileSearch, SlidersHorizontal, Table2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import { SeriesChart, type Flagged, type Projection } from "../charts/series.tsx";
import { bytes, DASH, DAY_MS, day, dbDate, gib, inDays, num, pct, perDay, plural, value } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { fillDay, trusted, useRepo, useRows, useRun, useSeriesFull, useTaskKinds, type Row } from "../lib/repo.tsx";
import { alertKind, atLimit, LIMIT_SOURCE, quality, RELIABILITY, restart } from "../lib/words.ts";
import { Button, cx, Dot, Empty, Notice, Panel, Segmented, severityTone, Skeleton, Status, Tip } from "../ui/kit.tsx";
import { DataTable, ExportMenu, PageHead } from "../ui/table.tsx";
import { RunDialog, type ParamValues } from "../ui/run.tsx";
import { OverrideDialog } from "./setup-forms.tsx";

const BACK: Record<string, [string, string]> = { TBSPC: ["/tablespaces", "Tablespaces"], CPU: ["/workload", "Workload"], SERIES: ["/workload", "Workload"] };

export function Facts({ items }: { items: readonly (readonly [string, ReactNode, string?] | false | null)[] }) {
  return <dl className="facts">{items.filter((x) => !!x).map(([k, v, help]) => <div key={k}><dt>{help ? <Tip text={help}><span className="hint">{k}</span></Tip> : k}</dt><dd>{v}</dd></div>)}</dl>;
}

function Sentence({ f, full }: { f: Row<"fit">; full: number }): ReactNode {
  const u = f.unit;
  const said = atLimit(f.kind, full);
  const verb = said[0]!.toUpperCase() + said.slice(1);
  if (f.is_current !== 1) return <>No values since {day(f.last_day)}. It was dropped, or its database stopped sending snapshots.</>;
  if (f.limit_below_used) return <>It already holds more than its limit of {value(f.limit_value, u)}.</>;
  const when = fillDay(f);
  if (trusted(f) && when && f.days_to_full! <= 3650) {
    const worst = f.days_to_full_lo !== null && f.days_to_full! - f.days_to_full_lo >= 1 ? new Date(dbDate(f.last_day!).getTime() + Math.floor(f.days_to_full_lo) * DAY_MS) : null;
    return <>{verb} on <strong className={cx("strong", f.days_to_full! <= 30 ? "t-crit" : f.days_to_full! <= 90 && "t-warn")}>{day(when)}</strong>, {inDays(f.days_to_full!)}{worst ? `, in the worst case on ${day(worst)}` : ""}.</>;
  }
  if (f.quality === "FLAT") return <>It does not grow{f.restart_reason === "STOP" ? `. Growth stopped on ${day(f.restart_day)}` : ""}.</>;
  if (f.quality === "CYCLIC") return <>It fills and is purged about every {num(f.cycle_days)} days. Its peaks reach {pct(f.cycle_peak_pct)} of the limit.</>;
  if (f.limit_value === null) return <>There is no limit to reach.</>;
  return trusted(f) ? <>It does not reach its limit within ten years.</> : <>{quality(f.quality).means}</>;
}

const RANGES = [["30", "30 days"], ["90", "90 days"], ["all", "All"]] as const;

export function SeriesPage() {
  const p = useParams<{ kind: string; dbid: string; con: string; series: string }>();
  const kind = (p.kind ?? "").toUpperCase();
  const series = decodeURIComponent(p.series ?? "");
  const key = { dbid: Number(p.dbid), con_dbid: Number(p.con), kind, series };
  const own = { allDatabases: true };
  const { canWrite, may } = useRepo();
  const [, go] = useLocation();
  const full = useSeriesFull();
  const fits = useRows("fit", key, own);
  const history = useRows("series_points", key, own);
  const ahead = useRows("forecast_points", key, own);
  const track = useRows("track", { dbid: key.dbid, con_dbid: key.con_dbid, kind, series }, own);
  const alerts = useRows("alerts", { dbid: key.dbid, con_dbid: key.con_dbid }, own);
  const isTbs = kind === "TBSPC";
  const at = { dbid: key.dbid, con_dbid: key.con_dbid, tablespace_name: series };
  const segments = useRows("segments", at, { ...own, enabled: isTbs });
  const overrides = useRows("overrides", {}, { ...own, enabled: isTbs });
  const shared = useRows("tablespace_shared", at, { ...own, enabled: isTbs });
  const models = useRows("models", { dbid: key.dbid, con_dbid: key.con_dbid, series_key: series, purpose: "FORECAST" }, { ...own, enabled: kind !== "SERIES" });
  const anomalies = useRows("anomalies", key, own);
  const [range, setRange] = useState<"30" | "90" | "all">("all");
  const [asTable, setAsTable] = useState(false);
  const [withModel, setWithModel] = useState(false);
  const [dialog, setDialog] = useState<"override" | "train" | null>(null);
  const kinds = useTaskKinds();
  const run = useRun((t) => go(`/tasks/${t.id}`));
  const f = fits.rows[0];
  const back = BACK[kind] ?? ["/", "Runway"];
  const backLink = <Link href={back[0]} className="back"><ArrowLeft />{back[1]}</Link>;

  const lines = useMemo(() => {
    if (!f?.last_day) return null;
    const start = dbDate(f.last_day);
    const of = (method: string): Projection[] => ahead.rows.filter((r) => r.method === method && r.value !== null && r.horizon_days > 0).sort((a, b) => a.horizon_days - b.horizon_days).map((r) => ({ t: dbDate(r.ts), v: r.value!, lo: r.lo, hi: r.hi }));
    const regr = of("REGR");
    const at30 = regr[0];
    const h = at30 ? (at30.t.getTime() - start.getTime()) / DAY_MS : 0;
    // The line starts where the fit stands today: for a smoothed series that is not the last value.
    const anchor = at30 && f.slope_per_day !== null ? at30.v - f.slope_per_day * h : f.value;
    // The suite stores the band from the first horizon on. It is nearly straight, so the two first points carry it back to today.
    const at60 = regr[1];
    const back = (a: number | null | undefined, b: number | null | undefined) => (at60 && a != null && b != null ? a - ((b - a) * (at30!.t.getTime() - start.getTime())) / (at60.t.getTime() - at30!.t.getTime()) : null);
    return { regr: regr.length && anchor !== null ? [{ t: start, v: anchor, lo: back(at30?.lo, at60?.lo), hi: back(at30?.hi, at60?.hi) }, ...regr] : [], esm: of("ESM") };
  }, [f, ahead.rows]);

  if (fits.loading || history.loading) return <div className="page"><header className="page-head"><div>{backLink}<h1>{seriesName(kind, series)}</h1><Skeleton h={18} w={380} style={{ marginBlockStart: 10 }} /></div></header><section className="panel"><div className="body"><Skeleton h={380} /></div></section></div>;
  if (!f) return <div className="page">{backLink}<Empty title={`${series} has no forecast`}>It is not part of the last refresh. It may be excluded, dropped, or belong to another repository.</Empty></div>;

  const lastDay = f.last_day ? dbDate(f.last_day) : null;
  const cut = range === "all" || !lastDay ? null : lastDay.getTime() - Number(range) * DAY_MS;
  const rows = history.rows.filter((r) => cut === null || dbDate(r.ts).getTime() >= cut);
  const horizon = range === "all" ? 180 : range === "90" ? 90 : 30;
  const until = lastDay ? lastDay.getTime() + horizon * DAY_MS : 0;
  const keep = (list: Projection[]) => list.filter((q) => q.t.getTime() <= until);
  const message = new Map<string, string[]>();
  for (const a of anomalies.rows) message.set(a.ts.slice(0, 10), [...(message.get(a.ts.slice(0, 10)) ?? []), a.message]);
  const flags: Flagged[] = rows.filter((r) => r.anomaly === 1 && r.value !== null).map((r) => ({ t: dbDate(r.ts), v: r.value!, tone: "warn", text: [...new Set(message.get(r.ts.slice(0, 10)) ?? [])][0] ?? (r.anomaly_flag === "LOW" ? "Unusually low" : "Unusually high") }));
  const hitDay = trusted(f) ? fillDay(f) : null;
  const sinceDay = f.restart_day ? dbDate(f.restart_day) : null;
  const mine = alerts.rows.filter((a) => a.series_key === series || (kind === "CPU" && a.series_key.startsWith(series)));
  const over = overrides.rows.find((o) => o.tablespace_name === series && (o.dbid === 0 || o.dbid === key.dbid) && (o.con_dbid === 0 || o.con_dbid === key.con_dbid));
  const model = models.rows[0];
  const t = track.rows[0];
  const s = shared.rows[0];
  const drill = kinds.find((k) => k.kind === (isTbs ? "drill.tablespace" : "drill.cpu"));
  const train = kinds.find((k) => k.kind === (isTbs ? "model.train_tablespace" : "model.train_cpu"));
  const place: ParamValues = isTbs ? { tablespace: series, container: String(key.con_dbid) } : { metric: series, container: String(key.con_dbid) };
  return (
    <div className="page">
      <PageHead back={backLink} title={seriesName(kind, series)} lead={<><span className="soft">{f.db_name}, {f.con_name}.</span> <Sentence f={f} full={full} /></>}
        actions={<>
          {isTbs && canWrite && <Button icon={<SlidersHorizontal />} onClick={() => setDialog("override")}>{over ? "Edit limits" : "Set limits"}</Button>}
          {kind !== "SERIES" && drill && <Button icon={<FileSearch />} busy={run.isPending} onClick={() => run.mutate({ kind: drill.kind, params: place })}>Drill down</Button>}
          {kind !== "SERIES" && train && may(train.role) && canWrite && <Button icon={<ChartSpline />} onClick={() => setDialog("train")}>Train model</Button>}
          <ExportMenu sets={[["series_points", "History"], ["forecast_points", "Forecast"]]} filters={key} />
        </>} />

      <section className="panel">
        <div className="head">
          <div className="row wrap">
            <Segmented label="Time shown" value={range} onChange={setRange} options={RANGES} />
            {lines && lines.esm.length > 0 && <Segmented label="Methods" value={withModel ? "both" : "regr"} onChange={(v) => setWithModel(v === "both")} options={[["regr", "Regression"], ["both", "With model"]]} />}
          </div>
          <Button kind="quiet" small icon={<Table2 />} aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? "Chart" : "Table"}</Button>
        </div>
        {asTable ? (
          <DataTable rows={[...rows].reverse()} page={60} rowKey={(r) => r.ts} cols={[
            { id: "day", head: "Day", cell: (r) => day(r.ts, "always"), sort: (r) => r.ts },
            { id: "v", head: seriesName(kind, series), num: true, cell: (r) => value(r.value, f.unit), sort: (r) => r.value, first: "desc" },
            { id: "l", head: "Limit", num: true, cell: (r) => value(r.limit_value, f.unit) },
            { id: "p", head: "Of the limit", num: true, cell: (r) => pct(r.pct, 1), sort: (r) => r.pct, first: "desc" },
            { id: "a", head: "Flag", cell: (r) => (r.anomaly === 1 ? <Status tone="warn">{r.anomaly_flag === "LOW" ? "Low" : "High"}</Status> : r.gap === 1 ? <span className="muted">gap</span> : "") },
          ]} />
        ) : (
          <div className="body">
            <SeriesChart height={400} name={isTbs ? "Used" : seriesName(kind, series)} unit={f.unit} points={rows.map((r) => ({ t: dbDate(r.ts), v: r.gap === 1 ? null : r.value }))} limit={rows.map((r) => ({ t: dbDate(r.ts), v: r.limit_value }))} limitName={kind === "CPU" ? "Saturation" : "Limit"}
              forecast={lines && f.is_current === 1 && f.quality !== "CYCLIC" ? keep(lines.regr) : []} model={lines && withModel ? keep(lines.esm) : []} flags={flags}
              hit={hitDay && f.limit_value !== null ? { t: hitDay, v: kind === "SERIES" ? (f.limit_value * full) / 100 : f.limit_value, label: day(hitDay) } : null} full={kind === "SERIES" && full < 100 && f.limit_value !== null ? { v: (f.limit_value * full) / 100, label: `Counts as full at ${full}%` } : null} since={sinceDay && rows[0] && sinceDay > dbDate(rows[0].ts) ? { t: sinceDay, label: `Fit starts: ${restart(f) ?? ""}` } : null} />
          </div>
        )}
      </section>

      <div className="cols">
        <div className="stack loose">
          {isTbs && <Panel title="What is filling it" flush about={segments.rows[0]?.window_from ? `Growth from ${day(segments.rows[0].window_from)} to ${day(segments.rows[0].window_to)}` : undefined}>
            {segments.rows.length === 0 ? <Empty title="AWR names no growing segment">It keeps segment statistics for the busiest segments only.</Empty> : (
              <ul className="ranked">{segments.rows.slice(0, 8).map((g) => <li key={`${g.owner}.${g.object_name}.${g.subobject_name}`}>
                <div className="spread"><span className="name mono truncate">{g.owner}.{g.object_name}{g.subobject_name ? `.${g.subobject_name}` : ""}</span><span className="num nowrap">+{bytes(g.grown_bytes)}</span></div>
                <div className="bar"><i style={{ inlineSize: `${Math.max(1, g.share_pct ?? 0)}%` }} /></div>
                <span className="muted tiny">{(g.object_type ?? "").toLowerCase()}, {pct(g.share_pct)} of the growth AWR could name</span>
              </li>)}</ul>
            )}
          </Panel>}
          {anomalies.rows.length > 0 && <Panel title="Flagged days" flush><DataTable rows={anomalies.rows} page={8} rowKey={(a) => `${a.ts}${a.baseline_mode}${a.anomaly_kind}`} cols={[
            { id: "day", head: "Day", className: "nowrap", cell: (a) => day(a.ts, "always") },
            { id: "what", head: "What happened", cell: (a) => a.message },
          ]} /></Panel>}
          {mine.length > 0 && <Panel title="Open alerts" flush><ul className="feed">{mine.map((a) => <li key={a.state_key}><Link href={`/alerts?key=${encodeURIComponent(a.state_key)}`}><Dot tone={severityTone(a.severity)} /><span className="grow">{a.message}<span className="muted small" style={{ display: "block" }}>{alertKind(a.kind)}, open since {day(a.first_seen)}</span></span></Link></li>)}</ul></Panel>}
        </div>
        <div className="stack loose">
          <Panel title="The fit">
            <Facts items={[
              ["Now", <>{value(f.value, f.unit)}{f.pct !== null && <span className="muted">, {pct(f.pct, 1)} of {kind === "CPU" ? "saturation" : "the limit"}</span>}</>],
              ["Limit", f.limit_value === null ? "none" : <>{value(f.limit_value, f.unit)}{f.limit_source && <span className="muted">, {LIMIT_SOURCE[f.limit_source] ?? f.limit_source.toLowerCase()}</span>}</>],
              ["Growth a day", f.quality === "FLAT" ? "none" : perDay(f.slope_per_day, f.unit)],
              f.accel !== null && f.quality !== "FLAT" && ["Lately", f.accel >= 1.5 ? <span className="t-warn">{num(f.accel)} times as fast</span> : f.accel <= 0.67 ? `${num(f.accel)} times as fast` : "at the same rate", "The last weeks against the whole window"],
              ["Forecast", <Status key="q" tone={quality(f.quality).tone}>{quality(f.quality).name}</Status>, quality(f.quality).means],
              ["Built on", `${plural(f.train_n ?? 0, "day")}${restart(f) ? `, since ${restart(f)}` : ""}`],
              f.r2 !== null && f.quality !== "FLAT" && ["Straightness", `R² ${f.r2.toFixed(2)}`, "1 is a perfectly straight line"],
              isTbs && f.quality !== "FLAT" && ["Add for 90 days", (f.need_gib_90 ?? 0) > 0 ? `${gib(Math.ceil(f.need_gib_90!))}${f.add_by_day ? ` by ${day(f.add_by_day)}` : ""}` : "nothing", "Worst case, so the date holds with 95% confidence"],
              isTbs && f.quality !== "FLAT" && ["Add for 180 days", (f.need_gib_180 ?? 0) > 0 ? gib(Math.ceil(f.need_gib_180!)) : "nothing"],
            ]} />
          </Panel>
          {s?.stopped_by === "DISK" && s.dtf_shared !== null && <Notice tone="warn">The disk ends first. With every tablespace of this database growing on it, this one stops {inDays(s.dtf_shared)} at {gib(s.limit_shared_gb)}. <Link className="link" href="/tablespaces/disks">Shared disk</Link></Notice>}
          {kind !== "SERIES" && <Panel title="Model">
            {!model ? <p className="soft">No model is trained for this series. The regression above does the forecasting.</p> : <Facts items={[
              ["State", <Status key="s" tone={model.status === "OK" ? "ok" : "crit"}>{model.status === "OK" ? "Trained" : "Failed"}</Status>],
              ["Trained", day(model.trained_at)], ["Data until", day(model.trained_through)],
              ["Type", (model.model_type ?? DASH).replace("EXSM_", "").toLowerCase()],
              model.mape_holt !== null && ["Error, no season", pct(model.mape_holt, 1), "Holdout error of the model without a weekly season"],
              model.mape_addw !== null && ["Error, weekly", pct(model.mape_addw, 1), "Holdout error of the model with a weekly season"],
              model.last_error !== null && ["Last error", <span key="e" className="t-crit">{model.last_error}</span>],
            ]} />}
          </Panel>}
          {t && <Panel title="Track record">
            <p className="soft" style={{ marginBlockEnd: 12 }}><Status tone={RELIABILITY[t.reliability]?.tone ?? "off"}>{RELIABILITY[t.reliability]?.name ?? t.reliability}</Status></p>
            <p className="soft small">{t.reliability === "UNKNOWN" ? RELIABILITY.UNKNOWN!.means : t.summary}</p>
          </Panel>}
        </div>
      </div>
      {dialog === "override" && <OverrideDialog override={over} seed={at} onClose={() => setDialog(null)} />}
      {dialog === "train" && train && <RunDialog kind={train} initial={isTbs ? place : undefined} onClose={() => setDialog(null)} />}
    </div>
  );
}
