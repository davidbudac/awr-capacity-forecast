import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link, Redirect, useRoute } from "wouter";
import { RunwayMark, RunwayScale } from "../charts/runway.tsx";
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

function List() {
  const { scope } = useRepo();
  const fit = useRows("fit", { kind: "TBSPC" }, { limit: 20000 });
  const [text, setText] = useState("");
  const [show, setShow] = useState<"all" | "growing" | "risk">("all");
  const current = fit.rows.filter((f) => f.is_current === 1);
  const gone = fit.rows.length - current.length;
  const risky = (f: Tbs) => (trusted(f) && f.days_to_full !== null && f.days_to_full <= 90) || (f.pct ?? 0) >= 85;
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
      </div>
      <section className="panel">
        {fit.loading ? <SkeletonRows n={12} /> : (
          <DataTable rows={rows} cols={cols} rowKey={(f) => `${f.dbid}|${f.con_dbid}|${f.series}`} href={seriesPath} sorted={["full", "asc"]}
            foot={gone > 0 ? `${plural(gone, "dropped tablespace")} left out: no data in the last days` : undefined}
            empty={<Empty title={text || show !== "all" ? "No tablespace matches" : "No tablespace yet"}>{text || show !== "all" ? "Change the search or show all." : "They appear after the first refresh."}</Empty>} />
        )}
      </section>
    </>
  );
}

const STOPS: Record<string, string> = { LIMIT: "its own limit", DISK: "the disk" };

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
            {own.length === 0 ? <Empty title="Nothing grows here" /> : <DataTable rows={own} cols={cols} rowKey={(t) => `${t.con_dbid}|${t.tablespace_name}`} href={(t) => seriesPath({ kind: "TBSPC", dbid: t.dbid, con_dbid: t.con_dbid, series: t.tablespace_name })} sorted={["stops", "asc"]} page={12} />}
          </Panel>
        );
      })}
      {edit && <DiskDialog dbid={edit.dbid} database={nameOf(edit.dbid)} onClose={() => setEdit(null)} />}
    </>
  );
}

const MEMBER: Record<string, { name: string; tone: Tone }> = { DONE: { name: "Finished", tone: "ok" }, FILLING: { name: "Filling now", tone: "run" }, EMPTY: { name: "Waiting", tone: "off" } };

function Families() {
  const families = useRows("families");
  const members = useRows("family_members");
  if (families.loading || members.loading) return <section className="panel"><SkeletonRows /></section>;
  if (families.rows.length === 0) return <section className="panel"><Empty title="No family found" actions={<Link className="btn" href="/configuration/families">Add a rule</Link>}>Tablespaces whose names differ only by a month, quarter or year form a family by themselves. A rule can add others.</Empty></section>;
  return (
    <>
      {families.rows.map((f) => {
        const own = members.rows.filter((m) => m.dbid === f.dbid && m.con_dbid === f.con_dbid && m.family_name === f.family_name);
        const top = Math.max(...own.map((m) => Math.max(m.final_gb ?? 0, m.used_gb ?? 0, m.state === "FILLING" ? (f.expected_final_hi_gb ?? 0) : 0, Math.min(m.limit_gb ?? 0, (f.next_member_hi_gb ?? 0) * 1.6))), 0.001);
        return (
          <Panel key={`${f.dbid}|${f.con_dbid}|${f.family_name}`} flush title={f.family_name} about={f.db_pdb.replace("/", ", ")} actions={f.fits === "N" ? <Tag tone="warn">Will not fit</Tag> : f.fits === "Y" ? <Tag tone="ok">Fits</Tag> : null} foot={f.headline}>
            <div className="scroll-x"><table className="table">
              <thead><tr><th>Member</th><th>State</th><th style={{ inlineSize: "42%" }}>Size against its limit</th><th className="num">Used</th><th className="num">Limit</th><th>Filled</th></tr></thead>
              <tbody>
                {own.map((m) => {
                  const w = (v: number | null) => `${Math.min(100, ((v ?? 0) / top) * 100)}%`;
                  const filling = m.state === "FILLING";
                  return (
                    <tr key={m.tablespace_name}>
                      <td className="name"><Link href={seriesPath({ kind: "TBSPC", dbid: m.dbid, con_dbid: m.con_dbid, series: m.tablespace_name })}>{m.tablespace_name}</Link></td>
                      <td><Status tone={MEMBER[m.state]?.tone ?? "off"}>{MEMBER[m.state]?.name ?? m.state}</Status></td>
                      <td><div className="member" role="img" aria-label={`${gib(m.used_gb)} used${filling ? `, ${gib(f.expected_final_gb)} expected` : ""}, limit ${gib(m.limit_gb)}`}>
                        {filling && <i className="hi" style={{ inlineSize: w(f.expected_final_hi_gb) }} />}{filling && <i className="exp" style={{ inlineSize: w(f.expected_final_gb) }} />}
                        <i className={cx("used", filling && "now")} style={{ inlineSize: w(m.used_gb) }} />{(m.limit_gb ?? 0) <= top && <i className="cap" style={{ insetInlineStart: w(m.limit_gb) }} />}
                      </div></td>
                      <td className="num nowrap">{gib(m.used_gb)}</td><td className="num nowrap soft">{gib(m.limit_gb)}</td>
                      <td className="soft nowrap">{m.fill_from ? `${day(m.fill_from)} to ${filling ? "now" : day(m.fill_to)}` : DASH}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          </Panel>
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
  return (
    <div className="page">
      <PageHead title="Tablespaces" lead={LEAD[tab]} actions={<ExportMenu sets={{ "": [["tablespaces", "Tablespaces"], ["tablespace_forecast", "Projections"]], disks: [["disks", "Disks"], ["tablespace_shared", "Tablespaces"]], families: [["families", "Families"], ["family_members", "Members"]], track: [["track", "Track record"], ["accuracy", "Every comparison"]] }[tab] as never} />} />
      <Tabs label="Tablespaces" at={tab} base="/tablespaces" tabs={Object.entries(TABS)} />
      <View />
    </div>
  );
}
