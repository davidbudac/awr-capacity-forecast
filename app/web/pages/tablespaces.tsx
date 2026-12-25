import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link, Redirect, useRoute } from "wouter";
import { RunwayMark, RunwayScale } from "../charts/runway.tsx";
import { FitPop } from "../board/limit-pop.tsx";
import { Vessel, type TankTone } from "../board/tank.tsx";
import { bytes, DASH, day, gib, num, pct, perDay, plural, value } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { fillDay, trusted, useRepo, useRows, type Row } from "../lib/repo.tsx";
import { quality, RELIABILITY, seriesPath } from "../lib/words.ts";
import { Button, cx, Empty, Meter, Notice, Panel, SearchBox, Segmented, SkeletonRows, Status, Tag, Tip, type Tone } from "../ui/kit.tsx";
import { DataTable, ExportMenu, Named, PageHead, Tabs, type Col } from "../ui/table.tsx";
import { DiskDialog } from "./setup-forms.tsx";

type Tbs = Row<"fit">;
const fillTone = (p: number | null): Tone => (p === null ? "plain" : p >= 95 ? "crit" : p >= 85 ? "warn" : "plain");
export const Fill = ({ pct: p }: { pct: number | null }) => p === null ? <span className="muted">no limit</span> : <span className="fill"><Meter value={p} tone={fillTone(p)} /><span className={cx("num", p >= 95 && "t-crit", p >= 85 && p < 95 && "t-warn")}>{pct(p)}</span></span>;
export const Quality = ({ q }: { q: string }) => <Tip text={quality(q).means}><span><Status tone={quality(q).tone}>{quality(q).name}</Status></span></Tip>;

const risky = (f: Tbs) => (trusted(f) && f.days_to_full !== null && f.days_to_full <= 90) || (f.pct ?? 0) >= 85;

/** How soon a tablespace needs a look, as its tank shows it. */
function urgency(f: Tbs, near: { warn: number; crit: number }): { tone: TankTone; rank: number } {
  const days = trusted(f) ? f.days_to_full : null;
  const crit = (days !== null && days <= 30) || (f.pct ?? 0) >= near.crit;
  const warn = (days !== null && days <= 90) || (f.pct ?? 0) >= near.warn;
  return { tone: crit ? "crit" : warn ? "warn" : "", rank: (crit ? 0 : warn ? 1e6 : 2e6) + Math.min(days ?? 5e5, 5e5) - (f.pct ?? 0) / 100 };
}
const NOT_DATED: Record<string, string> = { FLAT: "steady", CYCLIC: "comes and goes", LOW_CONFIDENCE: "no clear trend", INSUFFICIENT_HISTORY: "too new" };
function outlook(f: Tbs, tone: TankTone): string {
  const d = trusted(f) ? fillDay(f) : null;
  if (tone !== "" && (d === null || f.days_to_full! > 90)) return "nearly full";
  return d ? (f.days_to_full! < 1 ? "full now" : f.days_to_full! <= 365 ? `full ${day(d)}` : "over a year") : (NOT_DATED[f.quality] ?? "");
}

const MOST_TANKS = 40;

/** The tank farm: every tablespace a vessel as wide as its limit is large, those that need a look first. */
function Tanks({ rows, members, families }: { rows: Tbs[]; members: Row<"family_members">[]; families: Row<"families">[] }) {
  const { rows: containers } = useRows("containers");
  const { rows: config } = useRows("config");
  const [all, setAll] = useState<ReadonlySet<number>>(new Set());
  const knob = (name: string, or: number) => config.find((c) => c.cfg_name === name)?.cfg_value ?? or;
  const near = { warn: knob("nearfull_warn_pct", 90), crit: knob("nearfull_crit_pct", 97) };
  const largest = Math.max(1, ...rows.map((f) => f.limit_value ?? 0));
  const familyOf = new Map(members.map((m) => [`${m.dbid}|${m.con_dbid}|${m.tablespace_name}`, m]));
  const groups = [...Map.groupBy(rows, (f) => f.dbid)].map(([dbid, own]) => {
    const alone = own.filter((f) => !familyOf.has(`${f.dbid}|${f.con_dbid}|${f.series}`)).map((f) => ({ f, ...urgency(f, near) })).sort((a, b) => a.rank - b.rank);
    const kin = [...Map.groupBy(own.flatMap((f) => { const m = familyOf.get(`${f.dbid}|${f.con_dbid}|${f.series}`); return m ? [{ f, m }] : []; }), (x) => `${x.m.con_dbid}|${x.m.family_name}`)];
    return { dbid, name: containers.find((c) => c.dbid === dbid)?.target_name ?? own[0]!.db_name, alone, kin, rank: alone[0]?.rank ?? 9e9, used: own.reduce((a, f) => a + (f.value ?? 0), 0), soon: alone.filter((x) => x.tone !== "").length };
  }).sort((a, b) => a.rank - b.rank);
  const width = (f: Tbs) => Math.round(36 + 108 * Math.sqrt((f.limit_value ?? 0) / largest));
  return (
    <div className="board farm">
      {groups.map((g) => {
        const shown = all.has(g.dbid) ? g.alone : g.alone.slice(0, MOST_TANKS);
        return (
          <section key={g.dbid} aria-label={g.name}>
            <div className="top"><h2>{g.name}</h2><span>{bytes(g.used)} in {plural(g.alone.length + g.kin.reduce((a, [, l]) => a + l.length, 0), "tablespace")}{g.soon > 0 && <>, <b>{g.soon} need{g.soon === 1 ? "s" : ""} a look</b></>}</span></div>
            <div className="row-of-tanks">
              {shown.map(({ f, tone }) => {
                const growing = trusted(f) && (f.slope_per_day ?? 0) > 0 && f.limit_value;
                return (
                  <FitPop key={`${f.con_dbid}|${f.series}`} fit={f} database={g.name} trigger={
                    <button className={cx("tank", tone)} aria-label={`${f.series}, ${f.pct === null ? "no limit" : `${pct(f.pct)} full`}, ${outlook(f, tone)}`}>
                      <Vessel now={f.pct} then={growing ? ((f.value! + f.slope_per_day! * 90) / f.limit_value!) * 100 : null} tone={tone} width={width(f)} text={f.pct === null ? "" : pct(f.pct)} open={f.limit_value === null} />
                      <span className="name">{f.series}</span><span className="outlook">{outlook(f, tone)}</span>
                    </button>} />
                );
              })}
              {g.kin.map(([key, l]) => {
                const { m } = l[0]!;
                const tight = families.some((f) => f.dbid === m.dbid && f.con_dbid === m.con_dbid && f.family_name === m.family_name && f.fits === "N");
                return (
                  <Link key={key} className={cx("tank kin", tight && "warn")} href="/tablespaces/families" aria-label={`Family ${m.family_name}, ${plural(l.length, "member")}${tight ? ", the one filling now will not fit" : ""}`}>
                    <span className="vessels">{l.sort((a, b) => a.m.member_seq - b.m.member_seq).slice(-12).map((x) => <Vessel key={x.f.series} now={x.f.pct} width={24} live={x.m.state === "FILLING"} tone={x.m.state === "FILLING" && tight ? "warn" : urgency(x.f, near).tone} />)}</span>
                    <span className="name">{m.family_name}</span><span className="outlook">{tight ? "will not fit" : `family of ${l.length}`}</span>
                  </Link>
                );
              })}
            </div>
            {g.alone.length > MOST_TANKS && <button className="link small" onClick={() => setAll((s) => { const n = new Set(s); if (!n.delete(g.dbid)) n.add(g.dbid); return n; })}>{all.has(g.dbid) ? `Show the first ${MOST_TANKS}` : `Show all ${g.alone.length}`}</button>}
          </section>
        );
      })}
    </div>
  );
}

const VIEW = "awrcap.tablespaces";
const viewed = () => { try { return localStorage.getItem(VIEW) === "list" ? "list" as const : "tanks" as const; } catch { return "tanks" as const; } };

function List() {
  const { scope } = useRepo();
  const fit = useRows("fit", { kind: "TBSPC" }, { limit: 20000 });
  const members = useRows("family_members", {}, { optional: true });
  const families = useRows("families", {}, { optional: true });
  const [text, setText] = useState("");
  const [show, setShow] = useState<"all" | "growing" | "risk">("all");
  const [view, setView] = useState(viewed);
  const pick = (v: "tanks" | "list") => { setView(v); try { localStorage.setItem(VIEW, v); } catch { /* the choice lasts for this visit */ } };
  const current = fit.rows.filter((f) => f.is_current === 1);
  const gone = fit.rows.length - current.length;
  const rows = current.filter((f) => (text === "" || `${f.series} ${f.db_name} ${f.con_name}`.toLowerCase().includes(text.toLowerCase())) && (show === "all" || (show === "growing" ? (f.slope_per_day ?? 0) > 0 && f.quality !== "FLAT" : risky(f))));
  const cols: Col<Tbs>[] = [
    { id: "name", head: "Tablespace", className: "name", sort: (f) => f.series, cell: (f) => <Named href={seriesPath(f)} name={f.series} where={scope === null ? `${f.db_name}, ${f.con_name}` : f.con_name} /> },
    { id: "used", head: "Used", sort: (f) => f.pct, first: "desc", cell: (f) => <Fill pct={f.pct} /> },
    { id: "size", head: "Size", num: true, className: "nowrap wide", sort: (f) => f.value, first: "desc", cell: (f) => <>{value(f.value, f.unit)}{f.limit_value !== null && <span className="muted"> of {value(f.limit_value, f.unit)}</span>}</> },
    { id: "slope", head: "Growth a day", num: true, className: "nowrap wide", sort: (f) => f.slope_per_day, first: "desc", cell: (f) => (f.quality === "FLAT" || f.slope_per_day === null ? <span className="muted">none</span> : perDay(f.slope_per_day, f.unit)) },
    { id: "runway", head: <RunwayScale />, className: "runway", cell: (f) => <RunwayMark days={trusted(f) ? f.days_to_full : null} worst={f.days_to_full_lo} best={f.days_to_full_hi} from={f.last_day} /> },
    { id: "full", head: "Full on", num: true, className: "nowrap", sort: (f) => (trusted(f) ? f.days_to_full : null), cell: (f) => {
      const d = trusted(f) ? fillDay(f) : null;
      return d && f.days_to_full! <= 3650 ? <span className={cx("strong", f.days_to_full! <= 30 ? "t-crit" : f.days_to_full! <= 90 && "t-warn")}>{day(d)}</span> : <span className="muted">{d ? "not in 10 years" : DASH}</span>;
    } },
    { id: "fit", head: "Forecast", className: "wide", sort: (f) => f.quality, cell: (f) => <Quality q={f.quality} /> },
  ];
  return (
    <>
      <div className="toolbar">
        <SearchBox value={text} onChange={setText} placeholder="Find a tablespace" width={260} />
        <Segmented label="Show" value={show} onChange={setShow} options={[["all", `All ${current.length}`], ["growing", "Growing"], ["risk", "Within 90 days or 85% full"]]} />
        <span className="grow" /><Segmented label="View" value={view} onChange={pick} options={[["tanks", "Tanks"], ["list", "List"]]} />
      </div>
      {view === "tanks" ? <div className="board-frame bleed">{!fit.loading && !members.loading && (rows.length === 0 ? <Empty title={text || show !== "all" ? "No tablespace matches" : "No tablespace yet"}>{text || show !== "all" ? "Change the search or show all." : "They appear after the first refresh."}</Empty> : <Tanks rows={rows} members={members.rows} families={families.rows} />)}</div> : <section className="panel">
        {fit.loading ? <SkeletonRows n={12} /> : (
          <DataTable rows={rows} cols={cols} rowKey={(f) => `${f.dbid}|${f.con_dbid}|${f.series}`} href={seriesPath} sorted={["full", "asc"]}
            foot={gone > 0 ? `${plural(gone, "dropped tablespace")} left out: no data in the last days` : undefined}
            empty={<Empty title={text || show !== "all" ? "No tablespace matches" : "No tablespace yet"}>{text || show !== "all" ? "Change the search or show all." : "They appear after the first refresh."}</Empty>} />
        )}
      </section>}
      {view === "tanks" && rows.length > 0 && <p className="runway-key flat"><span><i className="solid" />in use now</span><span><i className="hatch" />in use in 90 days</span><span>A wider tank has a larger limit.</span></p>}
    </>
  );
}

const STOPS: Record<string, string> = { LIMIT: "its own limit", DISK: "the disk" };

/** The disk as one lying tank: what the files hold, what growth takes within 90 days, what is left. */
function DiskBar({ d }: { d: Row<"disks"> }) {
  const free = d.disk_free_gb!;
  const whole = d.alloc_gb! + free;
  const soon = Math.min(free, Math.max(0, ((d.grow_mb ?? 0) * 90) / 1024));
  const w = (v: number) => `${(v / whole) * 100}%`;
  const tone = d.sev === "CRIT" ? "crit" : d.sev === "WARN" ? "warn" : "";
  return (
    <div className="disk">
      <div className={cx("disk-bar", tone)} role="img" aria-label={`${gib(d.alloc_gb)} allocated, ${gib(free)} free, ${gib(soon)} of it taken within 90 days`}><i className="now" style={{ inlineSize: w(d.alloc_gb!) }} /><i className="then" style={{ inlineSize: w(soon) }} /></div>
      <p className="disk-key"><span style={{ flexBasis: w(d.alloc_gb!) }}><b>{gib(d.alloc_gb)}</b> allocated</span><span><b>{gib(free)}</b> free{soon >= free ? ", all taken within 90 days" : soon > 0 ? `, ${gib(soon)} taken within 90 days` : ""}</span></p>
    </div>
  );
}

function Disks() {
  const { canWrite } = useRepo();
  const disks = useRows("disks");
  const shared = useRows("tablespace_shared");
  const names = useRows("containers");
  const [edit, setEdit] = useState<Row<"disks"> | null>(null);
  if (disks.loading || shared.loading) return <section className="panel"><SkeletonRows /></section>;
  if (disks.rows.length === 0) return <section className="panel"><Empty title="No database yet" /></section>;
  const nameOf = (d: number) => names.rows.find((c) => c.dbid === d)?.target_name ?? "";
  const cols: Col<Row<"tablespace_shared">>[] = [
    { id: "name", head: "Tablespace", className: "name", sort: (t) => t.tablespace_name, cell: (t) => t.tablespace_name },
    { id: "grow", head: "Growth a day", num: true, sort: (t) => t.grow_mb, first: "desc", cell: (t) => (t.grow_mb ? gib(t.grow_mb / 1024) : <span className="muted">none</span>) },
    { id: "inside", head: "Free in its files", num: true, sort: (t) => (t.alloc_gb ?? 0) - (t.cur_gb ?? 0), first: "desc", cell: (t) => gib(Math.max(0, (t.alloc_gb ?? 0) - (t.cur_gb ?? 0))) },
    { id: "runway", head: <RunwayScale />, className: "runway", cell: (t) => <RunwayMark days={t.dtf_shared} worst={t.dtf_shared_worst} from={disks.rows.find((d) => d.dbid === t.dbid)?.newest_day ?? null} /> },
    { id: "stops", head: "Stopped by", sort: (t) => t.dtf_shared, cell: (t) => <span className={cx(t.stopped_by === "DISK" ? "" : "muted")}>{t.dtf_shared === null ? "nothing in sight" : (STOPS[t.stopped_by ?? ""] ?? String(t.stopped_by).toLowerCase())}</span> },
    { id: "room", head: "Can reach", num: true, sort: (t) => t.limit_shared_gb, first: "desc", cell: (t) => gib(t.limit_shared_gb) },
  ];
  return (
    <>
      {disks.rows.map((d) => {
        const own = shared.rows.filter((t) => t.dbid === d.dbid && t.is_current === "Y" && (t.grow_mb ?? 0) > 0);
        const when = d.disk_full_day;
        return (
          <Panel key={d.dbid} flush title={nameOf(d.dbid)} about={d.disk_free_gb === null ? "No tablespace is held back by the disk, so its free space is not known" : `${gib(d.disk_free_gb)} free, ${d.disk_source === "OVERRIDE" ? "set here" : "read from the tablespaces' live ceilings"}${d.disk_as_of ? ` on ${day(d.disk_as_of)}` : ""}`}
            actions={<>
              {when && (d.disk_dtf ?? 999) <= 365 ? <Tag tone={d.sev === "CRIT" ? "crit" : d.sev === "WARN" ? "warn" : undefined}>Full on {day(when)}</Tag> : null}
              {canWrite && <Button small icon={<SlidersHorizontal />} onClick={() => setEdit(d)}>Set free space</Button>}
            </>}
            foot={`${gib(d.alloc_gb)} allocated in ${plural(d.n_tbspc ?? 0, "tablespace")}. ${d.n_growing} of them grow, together ${bytes((d.grow_mb ?? 0) * 2 ** 20)} a day.`}>
            {d.disk_free_gb !== null && (d.alloc_gb ?? 0) > 0 && <DiskBar d={d} />}
            {own.length === 0 ? <Empty title="Nothing grows here" /> : <DataTable rows={own} cols={cols} rowKey={(t) => `${t.con_dbid}|${t.tablespace_name}`} href={(t) => seriesPath({ kind: "TBSPC", dbid: t.dbid, con_dbid: t.con_dbid, series: t.tablespace_name })} sorted={["stops", "asc"]} page={12} />}
          </Panel>
        );
      })}
      {edit && <DiskDialog dbid={edit.dbid} database={nameOf(edit.dbid)} onClose={() => setEdit(null)} />}
    </>
  );
}

const MEMBER: Record<string, string> = { DONE: "finished", FILLING: "filling now", EMPTY: "waiting" };

function Families() {
  const families = useRows("families");
  const members = useRows("family_members");
  if (families.loading || members.loading) return <section className="panel"><SkeletonRows /></section>;
  if (families.rows.length === 0) return <section className="panel"><Empty title="No family found" actions={<Link className="btn" href="/configuration/families">Add a rule</Link>}>Tablespaces whose names differ only by a month, quarter or year form a family by themselves. A rule can add others.</Empty></section>;
  return (
    <>
      {families.rows.map((f) => {
        const own = members.rows.filter((m) => m.dbid === f.dbid && m.con_dbid === f.con_dbid && m.family_name === f.family_name).sort((x, y) => x.member_seq - y.member_seq);
        const top = Math.max(...own.map((m) => Math.max(m.limit_gb ?? 0, m.used_gb ?? 0)), 0.001);
        return (
          <section key={`${f.dbid}|${f.con_dbid}|${f.family_name}`} className="family">
            <div className="top"><div><h2>{f.family_name}</h2><p className="muted small">{f.db_pdb.replace("/", ", ")}</p></div>{f.fits === "N" ? <Tag tone="warn">Will not fit</Tag> : f.fits === "Y" ? <Tag tone="ok">Fits</Tag> : null}</div>
            <p className="lead">{f.headline}</p>
            <div className="board farm"><div className="row-of-tanks">
              {own.slice(-18).map((m) => {
                const filling = m.state === "FILLING";
                const limit = m.limit_gb ?? top;
                return (
                  <Link key={m.tablespace_name} className={cx("tank", filling && f.fits === "N" && "warn")} href={seriesPath({ kind: "TBSPC", dbid: m.dbid, con_dbid: m.con_dbid, series: m.tablespace_name })} aria-label={`${m.tablespace_name}, ${MEMBER[m.state] ?? m.state}: ${gib(m.used_gb)} of ${gib(m.limit_gb)}`}>
                    <Vessel now={((m.used_gb ?? 0) / limit) * 100} then={filling ? ((f.expected_final_hi_gb ?? 0) / limit) * 100 : null} width={72} live={filling} tone={filling && f.fits === "N" ? "warn" : ""} text={m.state === "EMPTY" ? "" : gib(m.used_gb)} open={m.limit_gb === null} />
                    <span className="name">{m.tablespace_name}</span><span className="outlook">{filling ? `${gib(f.expected_final_gb)} expected` : (MEMBER[m.state] ?? m.state)}</span>
                  </Link>
                );
              })}
            </div></div>
          </section>
        );
      })}
    </>
  );
}

function Track() {
  const track = useRows("track");
  const cols: Col<Row<"track">>[] = [
    { id: "name", head: "Series", className: "name", sort: (t) => seriesName(t.kind, t.series), cell: (t) => <Link href={seriesPath(t)}>{seriesName(t.kind, t.series)}</Link> },
    { id: "where", head: "Where", className: "soft nowrap", sort: (t) => t.db, cell: (t) => t.db.replace("/", ", ") },
    { id: "rel", head: "Track record", sort: (t) => t.reliability_rank, cell: (t) => <Tip text={RELIABILITY[t.reliability]?.means}><span><Status tone={RELIABILITY[t.reliability]?.tone ?? "off"}>{RELIABILITY[t.reliability]?.name ?? t.reliability}</Status></span></Tip> },
    { id: "n", head: "Forecasts judged", num: true, sort: (t) => t.n_forecasts, first: "desc", cell: (t) => num(t.n_forecasts ?? 0) },
    { id: "err", head: "Typical error", num: true, sort: (t) => t.abs_err_pct, first: "desc", cell: (t) => pct(t.abs_err_pct, 1) },
    { id: "bias", head: "Leans", num: true, sort: (t) => t.bias_pct, cell: (t) => (t.bias_pct === null ? DASH : t.bias_pct > 0 ? `${pct(t.bias_pct, 1)} high` : `${pct(-t.bias_pct, 1)} low`) },
    { id: "hit", head: "Inside the band", num: true, sort: (t) => t.band_hit_pct, cell: (t) => pct(t.band_hit_pct) },
  ];
  if (track.loading) return <section className="panel"><SkeletonRows /></section>;
  const judged = track.rows.filter((t) => t.reliability !== "UNKNOWN");
  const waiting = track.rows.length - judged.length;
  if (judged.length === 0) return <section className="panel"><Empty title="Nothing to compare yet">Every refresh stores its forecasts. A month later the values that came show how good they were.</Empty></section>;
  return (
    <>
      {waiting > 0 && <Notice>{waiting} series are still too young to judge.</Notice>}
      <section className="panel"><DataTable rows={judged} cols={cols} rowKey={(t) => `${t.kind}|${t.dbid}|${t.con_dbid}|${t.series}`} href={seriesPath} sorted={["rel", "asc"]} empty={<Empty title="No forecast stored yet">A refresh stores one.</Empty>} /></section>
    </>
  );
}

const TABS = { "": "Tablespaces", disks: "Shared disks", families: "Families", track: "Track record" } as const;
const LEAD: Record<keyof typeof TABS, string> = {
  "": "Each trend against its ceiling. A date appears once the trend can be trusted.",
  disks: "All tablespaces of a database draw on one disk. This plays their growth forward together until it is full.",
  families: "Tablespaces made one per month, quarter or year. The finished members tell how large the next one gets.",
  track: "What the stored forecasts said, and what happened.",
};

export function Tablespaces() {
  const [, params] = useRoute("/tablespaces/:tab?");
  const tab = (params?.tab ?? "") as keyof typeof TABS;
  if (!(tab in TABS)) return <Redirect to="/tablespaces" />;
  const View = { "": List, disks: Disks, families: Families, track: Track }[tab];
  const fit = useRows("fit", { kind: "TBSPC" }, { limit: 20000 });
  const soon = fit.rows.filter((f) => trusted(f) && f.days_to_full !== null && f.days_to_full <= 90).length;
  const title = tab !== "" || fit.loading ? "Tablespaces" : soon ? `${plural(soon, "tablespace")} fill${soon === 1 ? "s" : ""} within 90 days` : "No tablespace fills within 90 days";
  return (
    <div className="page">
      <PageHead title={title} lead={LEAD[tab]} actions={<ExportMenu sets={{ "": [["tablespaces", "Tablespaces"], ["tablespace_forecast", "Projections"]], disks: [["disks", "Disks"], ["tablespace_shared", "Tablespaces"]], families: [["families", "Families"], ["family_members", "Members"]], track: [["track", "Track record"], ["accuracy", "Every comparison"]] }[tab] as never} />} />
      <Tabs label="Tablespaces" at={tab} base="/tablespaces" tabs={Object.entries(TABS)} />
      <View />
    </div>
  );
}
