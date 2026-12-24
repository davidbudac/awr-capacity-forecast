import { useMemo, useState } from "react";
import { RunwayMark, RunwayScale } from "../charts/runway.tsx";
import { Sparkline, type Point } from "../charts/series.tsx";
import { DASH, day, dbDate, perDay, value } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { fillDay, trusted, useRepo, useRows, type Row } from "../lib/repo.tsx";
import { seriesPath } from "../lib/words.ts";
import { cx, Empty, SearchBox, Segmented, SkeletonRows } from "../ui/kit.tsx";
import { DataTable, ExportMenu, Named, PageHead, type Col } from "../ui/table.tsx";
import { Fill, Quality } from "./tablespaces.tsx";

type Fit = Row<"fit">;
const COLS = ["dbid", "con_dbid", "kind", "series", "ts", "value", "gap"] as const;
const at = (r: { dbid: number; con_dbid: number; kind: string; series: string }) => `${r.kind}|${r.dbid}|${r.con_dbid}|${r.series}`;

/** What a reader looks for together. The first group that takes a series owns it. */
const GROUPS: { id: string; name: string; takes(f: Fit): boolean }[] = [
  { id: "cpu", name: "CPU", takes: (f) => f.kind === "CPU" },
  { id: "space", name: "Space outside tablespaces", takes: (f) => /^(TEMP|UNDO|ASM|FRA|DB_SIZE|REDO)/.test(f.series) },
  { id: "use", name: "Sessions, memory and I/O", takes: () => true },
];

export function Workload() {
  const { scope } = useRepo();
  const fit = useRows("fit");
  const cpu = useRows("series_points", { kind: "CPU" }, { columns: COLS });
  const other = useRows("series_points", { kind: "SERIES" }, { columns: COLS });
  const [text, setText] = useState("");
  const [group, setGroup] = useState<"all" | "cpu" | "use" | "space">("all");
  const lines = useMemo(() => {
    const m = new Map<string, Point[]>();
    for (const r of [...cpu.rows, ...other.rows]) {
      const k = at(r);
      const p = { t: dbDate(r.ts), v: r.gap === 1 ? null : r.value };
      const have = m.get(k);
      if (have) have.push(p);
      else m.set(k, [p]);
    }
    return m;
  }, [cpu.rows, other.rows]);
  const all = fit.rows.filter((f) => f.kind !== "TBSPC");
  const rows = all.filter((f) => text === "" || `${seriesName(f.kind, f.series)} ${f.series} ${f.db_name} ${f.con_name}`.toLowerCase().includes(text.toLowerCase()));
  const cols: Col<Fit>[] = [
    { id: "name", head: "Series", className: "name", sort: (f) => seriesName(f.kind, f.series), cell: (f) => <Named href={seriesPath(f)} name={seriesName(f.kind, f.series)} where={scope === null ? `${f.db_name}, ${f.con_name}` : f.con_name} /> },
    { id: "line", head: "History", className: "wide", cell: (f) => <Sparkline points={lines.get(at(f)) ?? []} limit={f.limit_value} tone={f.sev === "CRIT" ? "crit" : f.sev === "WARN" ? "warn" : undefined} /> },
    { id: "now", head: "Now", num: true, className: "nowrap wide", sort: (f) => f.pct ?? -1, first: "desc", cell: (f) => value(f.value, f.unit) },
    { id: "of", head: "Of its limit", sort: (f) => f.pct, first: "desc", cell: (f) => <Fill pct={f.pct} /> },
    { id: "slope", head: "Change a day", num: true, className: "nowrap wide", cell: (f) => (f.quality === "FLAT" ? <span className="muted">none</span> : perDay(f.slope_per_day, f.unit)) },
    { id: "runway", head: <RunwayScale />, className: "runway", cell: (f) => <RunwayMark days={trusted(f) ? f.days_to_full : null} worst={f.days_to_full_lo} best={f.days_to_full_hi} from={f.last_day} /> },
    { id: "full", head: "Limit on", num: true, className: "nowrap", sort: (f) => (trusted(f) ? f.days_to_full : null), cell: (f) => {
      const d = trusted(f) ? fillDay(f) : null;
      return d && f.days_to_full! <= 3650 ? <span className={cx("strong", f.days_to_full! <= 30 ? "t-crit" : f.days_to_full! <= 90 && "t-warn")}>{day(d)}</span> : <span className="muted">{DASH}</span>;
    } },
    { id: "fit", head: "Forecast", className: "wide", sort: (f) => f.quality, cell: (f) => <Quality q={f.quality} /> },
  ];
  const of = (f: Fit) => GROUPS.find((g) => g.takes(f))!.id;
  const shown = GROUPS.filter((g) => group === "all" || g.id === group).map((g) => ({ ...g, rows: rows.filter((f) => of(f) === g.id) })).filter((g) => g.rows.length > 0);
  return (
    <div className="page">
      <PageHead title="Workload" lead="CPU, sessions, memory, I/O and the space no tablespace accounts for, each against its limit where it has one." actions={<ExportMenu sets={[["fit", "Forecasts"], ["cpu", "CPU trends"], ["series", "Series"]]} />} />
      <div className="toolbar">
        <SearchBox value={text} onChange={setText} placeholder="Find a series" width={260} />
        <Segmented label="Group" value={group} onChange={setGroup} options={[["all", "All"], ["cpu", "CPU"], ["use", "Sessions, memory, I/O"], ["space", "Space"]]} />
      </div>
      {fit.loading ? <section className="panel"><SkeletonRows n={12} /></section> : shown.length === 0 ? <section className="panel"><Empty title={text ? "No series matches" : "No series yet"} /></section> : shown.map((g) => (
        <section key={g.id} className="panel"><div className="head"><h2>{g.name}</h2></div><DataTable rows={g.rows} cols={cols} rowKey={at} href={seriesPath} sorted={["full", "asc"]} page={24} /></section>
      ))}
    </div>
  );
}
