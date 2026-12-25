import { useState, type CSSProperties, type ReactElement } from "react";
import { Link } from "wouter";
import { DiskPop, FitPop } from "../board/limit-pop.tsx";
import { along, flagLevels, HORIZONS, type Horizon } from "../charts/lines.ts";
import { useWidth } from "../charts/size.ts";
import { ago, day, dbDate, gib, inDays, plural } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { fillDay, trusted, useDbNow, useRepo, useRows, useSeriesFull, type Row } from "../lib/repo.tsx";
import { alertKind, alertOn, atLimit, kindRank, seriesPath } from "../lib/words.ts";
import { cx, Dot, Empty, Panel, Segmented, severityTone, Skeleton, SkeletonRows } from "../ui/kit.tsx";

type Fit = Row<"fit">;
/** One limit ahead: a series, or the disk a database shares, that runs out on a day worth believing. */
interface Deadline {
  key: string;
  name: string;
  dbid: number;
  /** The container, or null for something the whole database shares. */
  con: string | null;
  database: string;
  path: string;
  days: number;
  worst: number;
  lastDay: string;
  verb: string;
  of: { fit: Fit } | { disk: Row<"disks"> };
}
const zoneOf = (days: number) => (days <= 30 ? "crit" : days <= 90 ? "warn" : "");
const dayOf = (d: Pick<Deadline, "lastDay">, days: number) => new Date(dbDate(d.lastDay).getTime() + Math.floor(days) * 86_400_000);

function useDeadlines() {
  const full = useSeriesFull();
  const fit = useRows("fit");
  const disks = useRows("disks");
  const containers = useRows("containers");
  const nameOf = new Map(containers.rows.map((c) => [c.dbid, c.target_name]));
  const list: Deadline[] = [
    ...fit.rows.filter((f) => trusted(f) && f.days_to_full !== null && fillDay(f)).map((f): Deadline => ({
      key: `${f.kind}|${f.dbid}|${f.con_dbid}|${f.series}`, name: seriesName(f.kind, f.series), dbid: f.dbid, con: f.con_name, database: nameOf.get(f.dbid) ?? f.db_name, path: seriesPath(f),
      days: f.days_to_full!, worst: Math.min(f.days_to_full_lo ?? f.days_to_full!, f.days_to_full!), lastDay: f.last_day!, verb: atLimit(f.kind, full), of: { fit: f },
    })),
    ...disks.rows.filter((d) => d.disk_dtf !== null && d.newest_day && (d.n_growing_ok ?? 0) > 0).map((d): Deadline => ({
      key: `DISK|${d.dbid}`, name: `Disk ${d.disk_name}`, dbid: d.dbid, con: null, database: nameOf.get(d.dbid) ?? "", path: "/tablespaces/disks",
      days: d.disk_dtf!, worst: Math.min(d.disk_dtf_worst ?? d.disk_dtf!, d.disk_dtf!), lastDay: d.newest_day!, verb: "runs out of space", of: { disk: d },
    })),
  ].sort((a, b) => a.days - b.days);
  return { list, loading: fit.loading || disks.loading };
}

function Headline({ list, alerts }: { list: Deadline[]; alerts: Row<"alerts">[] }) {
  const first = list[0];
  const crit = alerts.filter((a) => a.severity === "CRIT").length;
  if (!first || first.days > 365) return <div className="grow"><h1>Nothing reaches its limit within a year</h1><p className="lead">{crit ? `${plural(crit, "critical alert")} open for other reasons.` : "No critical alert is open."}</p></div>;
  const rest = list.filter((d) => d.days <= 90).length - 1;
  return (
    <div className="grow">
      <h1>{first.name} {first.days < 1 ? "is at its limit now" : `${first.verb} on ${day(dayOf(first, first.days))}`}</h1>
      <p className="lead">{first.database}, {inDays(first.days)}. {rest > 0 ? `${plural(rest, "more limit")} within 90 days.` : "Nothing else within 90 days."}</p>
    </div>
  );
}

const DeadlinePop = ({ d, trigger }: { d: Deadline; trigger: ReactElement }) => ("fit" in d.of ? <FitPop fit={d.of.fit} database={d.database} trigger={trigger} /> : <DiskPop disk={d.of.disk} database={d.database} trigger={trigger} />);

interface Line { key: string; name: string; dbid: number; stops: Deadline[]; quiet: string | null }

/** The same resource measured three ways is one limit on the picture: its soonest day. */
function soonestOf(stops: Deadline[]): Deadline[] {
  const seen = new Set<string>();
  return stops.filter((s) => {
    if (!("fit" in s.of) || s.of.fit.kind !== "CPU") return true;
    const what = `${s.dbid}|${s.con}|${s.of.fit.series.startsWith("BUSY") ? "host" : "db"}`;
    return !seen.has(what) && seen.add(what);
  });
}

const LEVEL = 31;
const HEAD = 216;
const PLATE = 50;
/** National Park at 14 px runs about 8 px a character, the date after it 7. */
const flagWidth = (name: string, date: string) => Math.ceil(name.length * 8 + date.length * 7 + 32);

function RunwayLine({ line, left, width, narrow, horizon, most }: { line: Line; left: number; width: number; narrow: boolean; horizon: number; most: number }) {
  const { scope, setScope, connection } = useRepo();
  const inside = soonestOf(line.stops).filter((s) => s.days <= horizon);
  const named = inside.slice(0, most);
  const x = (days: number) => left + along(days, horizon) * width;
  const dated = named.map((s) => ({ s, key: s.key, x: x(s.days), width: flagWidth(s.name, day(dayOf(s, s.days))) }));
  const levels = narrow ? new Map<string, number>() : flagLevels(dated);
  const y = (narrow ? PLATE + 24 : Math.max(0, ...[...levels.values()].map((l) => l + 1)) * LEVEL + (levels.size ? 14 : 4) + PLATE / 2);
  const flagTop = (key: string) => y - PLATE / 2 - (levels.get(key)! + 1) * LEVEL + 4;
  const first = inside[0];
  const worst = Math.min(...inside.map((s) => s.worst), first?.days ?? horizon);
  const tone = first ? zoneOf(first.days) : "";
  const note = line.quiet ?? (first ? (first.days < 1 ? "At a limit now" : `Clear for ${plural(Math.floor(first.days), "day")}`) : `Clear for ${horizon <= 90 ? "90 days" : horizon <= 365 ? "a year" : "3 years"}`);
  const plate = <><b className="truncate">{line.name}</b><span className="truncate">{note}</span></>;
  const at = { insetInlineStart: 0, insetBlockStart: narrow ? 0 : y - PLATE / 2, inlineSize: narrow ? "100%" : HEAD - 26, blockSize: PLATE };
  const flag = (s: Deadline, style?: CSSProperties) => (
    <DeadlinePop key={`${connection?.id}|${s.key}`} d={s} trigger={<button className={cx("flag", zoneOf(s.days))} style={style}><b>{s.name}</b><span>{day(dayOf(s, s.days))}</span></button>} />
  );
  return (
    <li className="runway-line" style={narrow ? { paddingBlockStart: y + 18 } : { blockSize: y + PLATE / 2 + 18 }} aria-label={`${line.name}: ${note}`}>
      <svg aria-hidden width={left + width + 24} height={y + PLATE / 2}>
        <path className={cx("lane-pipe", tone)} d={narrow ? `M5 ${PLATE - 4}V${y}H${left}` : `M${HEAD - 30} ${y}H${left}`} />
        {first && <><path className="lane-pipe gone" d={`M${x(first.days)} ${y}H${left + width}`} /><path className="lane-pipe gone core" d={`M${x(first.days)} ${y}H${left + width}`} /></>}
        <path className={cx("lane-pipe", tone)} d={`M${left} ${y}H${x(first ? worst : horizon)}`} />
        {first && worst < first.days && <path className={cx("lane-pipe unsure", tone)} d={`M${x(worst)} ${y}H${x(first.days)}`} />}
        {!narrow && dated.map((f) => <path key={f.key} className={cx("mast", zoneOf(f.s.days))} d={`M${f.x} ${y}V${flagTop(f.key)}`} />)}
        {inside.slice(most).map((s) => <circle key={s.key} className="stop-dot" cx={x(s.days)} cy={y} r={4.5} />)}
        {[...named].reverse().map((s) => <circle key={s.key} className={cx("station", zoneOf(s.days))} cx={x(s.days)} cy={y} r={9} />)}
      </svg>
      {scope === null && line.key.startsWith("db") ? <button className={cx("plate", line.quiet && "fault")} style={at} title={`Show only ${line.name}`} onClick={() => { setScope(line.dbid); window.scrollTo(0, 0); }}>{plate}</button> : <div className={cx("plate still", line.quiet && "fault")} style={at}>{plate}</div>}
      {narrow ? named.length > 0 && <div className="flags">{named.map((s) => flag(s))}{inside.length > most && <span className="later">{inside.length - most} later</span>}</div>
        : dated.map((f) => flag(f.s, { insetBlockStart: flagTop(f.key), insetInlineStart: f.x - f.width, inlineSize: f.width }))}
      {!narrow && inside.length > most && <span className="later" style={{ insetBlockStart: y + 14, insetInlineEnd: 0 }}>{inside.length - most} later</span>}
    </li>
  );
}

function Chart({ list, horizon }: { list: Deadline[]; horizon: Horizon }) {
  const { scope } = useRepo();
  const now = useDbNow();
  const { rows: coverage } = useRows("coverage");
  const { rows: containers } = useRows("containers");
  const [ref, full] = useWidth<HTMLDivElement>();
  const narrow = full > 0 && full < 760;
  const left = narrow ? 16 : HEAD;
  const width = Math.max(0, full - left - 28);
  const { days, ticks } = HORIZONS[horizon];
  const databases = coverage.filter((c) => c.retired !== "Y");
  const whole = scope === null && databases.length > 1;
  const quietOf = (dbid: number) => {
    const c = databases.find((d) => d.dbid === dbid);
    return c?.is_stale === "Y" && c.newest_snap && now ? `No new data, ${ago(now.getTime() - dbDate(c.newest_snap).getTime())}` : null;
  };
  const lines: Line[] = (whole
    ? databases.map((c) => ({ key: `db${c.dbid}`, name: containers.find((x) => x.dbid === c.dbid)?.target_name ?? c.db_name, dbid: c.dbid, stops: list.filter((d) => d.dbid === c.dbid), quiet: quietOf(c.dbid) }))
    : [...containers.filter((c) => c.con_name !== "PDB$SEED").map((c) => ({ key: `c${c.dbid}|${c.con_dbid}`, name: c.con_name, dbid: c.dbid, stops: list.filter((d) => d.dbid === c.dbid && d.con === c.con_name), quiet: quietOf(c.dbid) })),
      ...databases.map((c) => ({ key: `s${c.dbid}`, name: "Shared disk", dbid: c.dbid, stops: list.filter((d) => d.dbid === c.dbid && d.con === null), quiet: null })).filter((l) => l.stops.length > 0)]
  ).sort((a, b) => (a.stops[0]?.days ?? Infinity) - (b.stops[0]?.days ?? Infinity) || a.name.localeCompare(b.name));
  const x = (d: number) => left + along(d, days) * width;
  const from = now?.getTime() ?? Date.now();
  const shown = ticks.filter(([d], i) => i === ticks.length - 1 || (x(ticks[i + 1]![0]) - x(d) > 62 && x(d) - x(0) > 50));
  return (
    <div className="runway-board board" ref={ref}>
      {width > 0 && <>
        <div className="zones" aria-hidden>
          {ticks.map(([d]) => <i key={d} className="tick" style={{ insetInlineStart: x(d) }} />)}<i className="tick now" style={{ insetInlineStart: x(0) }} />
          <i className="gauge" style={{ insetInlineStart: x(0), inlineSize: x(days) - x(0), backgroundImage: `linear-gradient(90deg, var(--crit) ${along(30, days) * 100}%, var(--warn) 0 ${along(90, days) * 100}%, var(--pipe-off) 0)` }} /></div>
        <div className="scale" aria-hidden><span style={{ insetInlineStart: x(0) }} data-edge="start"><b>Today</b></span>
          {shown.map(([d, name]) => <span key={d} style={{ insetInlineStart: x(d) }} data-edge={d === days ? "end" : undefined}><b>{name}</b>{!narrow && day(new Date(from + d * 86_400_000))}</span>)}</div>
        <ol>{lines.map((l) => <RunwayLine key={l.key} line={l} left={left} width={width} narrow={narrow} horizon={days} most={narrow ? 5 : lines.length > 8 ? 4 : horizon === "years" ? 6 : 9} />)}</ol>
      </>}
    </div>
  );
}

/** What to buy or free, in the order of the day it has to be there. */
function SpaceToAdd({ list, loading }: { list: Deadline[]; loading: boolean }) {
  const [all, setAll] = useState(false);
  const need = list.flatMap((d) => ("fit" in d.of && d.of.fit.kind === "TBSPC" && (d.of.fit.need_gib_90 ?? 0) > 0 ? [{ d, gb: Math.ceil(d.of.fit.need_gib_90!), by: d.of.fit.add_by_day }] : [])).sort((a, b) => (a.by ?? "9").localeCompare(b.by ?? "9"));
  const total = need.reduce((a, n) => a + n.gb, 0);
  const most = Math.max(...need.map((n) => n.gb), 1);
  const shown = all ? need : need.slice(0, 8);
  return (
    <section className="needs">
      <div className="top"><h2>{total > 0 ? `Add ${gib(total)} to stay clear for 90 days` : "Space to add"}</h2>{need.length > 8 && <button className="link small" onClick={() => setAll(!all)}>{all ? "Show the first 8" : `Show all ${need.length}`}</button>}</div>
      {loading ? <SkeletonRows n={4} /> : need.length === 0 ? <p className="muted">No tablespace needs more space within 90 days.</p> : (
        <ol>{shown.map(({ d, gb, by }) => (
          <li key={d.key}><Link href={d.path}>
            <span className={cx("by", zoneOf(d.days))}>{by ? day(by) : "Soon"}</span>
            <span className="grow"><b>{d.name}</b><span className="soft small">{d.database}, {d.con}</span></span>
            <span className="amount"><i style={{ inlineSize: `${(gb / most) * 100}%` }} /><b>{gib(gb)}</b></span>
          </Link></li>))}</ol>
      )}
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
            <li key={a.state_key}><Link href={`/alerts?key=${encodeURIComponent(a.state_key)}`}><Dot tone={severityTone(a.severity)} /><span className="grow"><b className="strong">{alertKind(a.kind)}</b><span className="soft small block">{alertOn(a)}</span></span><span className="muted small nowrap">{(a.age_days ?? 0) < 1 ? "new" : `${Math.floor(a.age_days!)} d`}</span></Link></li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Runway() {
  const { list, loading } = useDeadlines();
  const alerts = useRows("alerts");
  const [horizon, setHorizon] = useState<Horizon>("year");
  return (
    <div className="room">
      <header className="room-head">
        {loading || alerts.loading ? <div className="grow stack"><Skeleton h={40} w="70%" /><Skeleton h={18} w="40%" /></div> : <Headline list={list} alerts={alerts.rows} />}
        <Segmented label="How far ahead" value={horizon} onChange={setHorizon} options={(Object.keys(HORIZONS) as Horizon[]).map((h) => [h, HORIZONS[h].name] as const)} />
      </header>
      <div className="board-frame low">{!loading && <Chart list={list} horizon={horizon} />}</div>
      <p className="runway-key"><span><i className="solid" />clear</span><span><i className="unsure" />at worst, something fills here</span><span><i className="gone" />past the first limit</span></p>
      <div className="room-low"><SpaceToAdd list={list} loading={loading} /><OpenAlerts alerts={alerts.rows} loading={alerts.loading} /></div>
    </div>
  );
}
