import { bisector, extent } from "d3-array";
import { scaleLinear, scaleUtc } from "d3-scale";
import { area, curveMonotoneX, line } from "d3-shape";
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { DAY_MS, day, unitOf } from "../lib/format.ts";
import { cx } from "../ui/kit.tsx";
import { useWidth, valueAxis } from "./size.ts";

export interface Point { t: Date; v: number | null }
export interface Flagged { t: Date; v: number; tone: "crit" | "warn" | "info"; text: string }
export interface Projection { t: Date; v: number; lo: number | null; hi: number | null }
export interface SeriesChartProps {
  points: readonly Point[];
  unit: string;
  /** The regression's line, first point on the last measured day. */
  forecast?: readonly Projection[];
  /** The model's line, drawn beside the regression in its own colour. */
  model?: readonly Projection[];
  limit?: readonly Point[];
  limitName?: string;
  flags?: readonly Flagged[];
  /** The day the expected line meets the limit. */
  hit?: { t: Date; v: number; label: string } | null;
  /** A level under the limit that already counts as full. */
  full?: { v: number; label: string } | null;
  /** A day the fit window starts, when it is not the first day. */
  since?: { t: Date; label: string } | null;
  height?: number;
  /** What the measured line is called in the legend and the tooltip. */
  name: string;
  /** Extra rows for the tooltip of a day. */
  extra?: (t: Date) => ReactNode;
}

const byTime = bisector((p: { t: Date }) => p.t).center;
const TOP = 28;
const BOTTOM = 28;

/** History in ink, forecast in blue, the limit and everything above it in the end-zone red. */
export function SeriesChart({ points, unit, forecast = [], model = [], limit = [], limitName = "Limit", flags = [], hit, full, since, height = 360, name, extra }: SeriesChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<Date | null>(null);
  const clip = useId();
  const u = unitOf(unit);
  const measured = useMemo(() => points.filter((p): p is { t: Date; v: number } => p.v !== null), [points]);
  const days = useMemo(() => [...points.map((p) => p.t), ...forecast.map((p) => p.t), ...model.map((p) => p.t)], [points, forecast, model]);
  const last = measured.at(-1);
  const cap = limit.filter((p): p is { t: Date; v: number } => p.v !== null);
  const capNow = cap.at(-1)?.v ?? null;

  const [t0, t1] = extent(days);
  const top = Math.max(...measured.map((p) => p.v), ...forecast.map((p) => Math.min(p.hi ?? p.v, Math.max(p.v, 0) * 1.6 || p.v)), ...model.map((p) => p.v), 0);
  // A limit far above the line would flatten it: then the limit is said in words instead of drawn.
  const drawCap = capNow !== null && capNow <= top * 3.2;
  const yMax = Math.max(top, drawCap ? Math.max(...cap.map((p) => p.v)) * 1.04 : 0) || 1;
  const low = Math.min(...measured.map((p) => p.v));
  const yMin = low < 0 ? low : !drawCap && low > yMax * 0.6 ? low - (yMax - low) * 0.35 : 0;

  const { y, ticks } = valueAxis(yMin, yMax, [height - BOTTOM, TOP], unit, 5);
  const left = Math.max(...ticks.map((v) => u.tick(v).length)) * 7 + 14;
  const right = 12;
  const x = scaleUtc([t0 ?? new Date(), t1 ?? new Date()], [left, Math.max(left + 10, width - right)]);

  const path = line<Point>().defined((p) => p.v !== null).x((p) => x(p.t)).y((p) => y(p.v ?? 0));
  const band = area<Projection>().defined((p) => p.lo !== null && p.hi !== null).x((p) => x(p.t)).y0((p) => y(Math.max(yMin, p.lo ?? 0))).y1((p) => y(p.hi ?? 0)).curve(curveMonotoneX);
  const proj = line<Projection>().x((p) => x(p.t)).y((p) => y(p.v));
  // The limit holds until it changes, and goes on through the forecast.
  const capLine = cap.length ? [...cap, { t: t1!, v: capNow! }] : [];

  const seen = useMemo(() => {
    const all = [...measured.map((p) => ({ t: p.t, p: p as Point, f: undefined as Projection | undefined, m: undefined as Projection | undefined }))];
    const dayOf = new Map(all.map((d) => [d.t.getTime(), d]));
    const put = (list: readonly Projection[], k: "f" | "m") => list.forEach((q) => {
      if (last && q.t <= last.t) return;
      const have = dayOf.get(q.t.getTime());
      if (have) have[k] = q;
      else {
        const d = { t: q.t, p: { t: q.t, v: null } as Point, f: undefined as Projection | undefined, m: undefined as Projection | undefined, [k]: q };
        dayOf.set(q.t.getTime(), d);
        all.push(d);
      }
    });
    put(forecast, "f");
    put(model, "m");
    return all.sort((a, b) => a.t.getTime() - b.t.getTime());
  }, [measured, forecast, model, last]);
  const near = at && seen.length ? seen[byTime(seen, at)] : undefined;
  const flagged = near && flags.filter((f) => Math.abs(f.t.getTime() - near.t.getTime()) < DAY_MS / 2);

  // Days flagged in a row are one event: a stretch of the line, not a string of beads.
  const { runs, single } = useMemo(() => {
    const groups: Flagged[][] = [];
    for (const f of [...flags].sort((a, b) => a.t.getTime() - b.t.getTime())) {
      const open = groups.at(-1);
      if (open && f.t.getTime() - open.at(-1)!.t.getTime() < DAY_MS * 1.5) open.push(f);
      else groups.push([f]);
    }
    return { runs: groups.filter((g) => g.length > 2), single: groups.filter((g) => g.length <= 2).flat() };
  }, [flags]);

  const move = (e: PointerEvent<SVGSVGElement>) => setAt(x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left));
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.key === "Escape") setAt(null);
    if (!step || seen.length === 0) return;
    e.preventDefault();
    const i = near ? seen.indexOf(near) + step : seen.length - 1;
    setAt(seen[Math.min(seen.length - 1, Math.max(0, i))]!.t);
  };

  const xTicks = x.ticks(Math.max(2, Math.floor((width - left) / 110)));
  const capText = capNow === null ? "" : `${limitName} ${u.text(capNow)}`;
  const nearX = near ? x(near.t) : 0;
  const value = near?.p.v ?? near?.f?.v ?? near?.m?.v ?? null;
  return (
    <div className="chart" ref={ref}>
      <div className="chart-legend">
        <span><i className="ink" />{name}</span>
        {forecast.length > 0 && <span><i className="fc" />Forecast{forecast.some((p) => p.hi !== null) ? " and 95% band" : ""}</span>}
        {model.length > 0 && <span><i className="model" />Model</span>}
        {flags.length > 0 && <span><i className="flag" />Flagged day</span>}
        {capNow !== null && !drawCap && <span className="muted">{capText}, above this chart</span>}
      </div>
      <div className="plot" style={{ blockSize: height }}>
        {width > 0 && measured.length > 0 && (
          <svg width={width} height={height} tabIndex={0} role="img" aria-label={`${name}, ${measured.length} days, last value ${last ? u.text(last.v) : "unknown"}${capText ? `, ${capText}` : ""}. Use the arrow keys to read single days.`} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
            <clipPath id={clip}><rect x={left} y={0} width={Math.max(0, width - left - right + 4)} height={height - BOTTOM} /></clipPath>
            {ticks.map((v) => <g key={v} className="tick"><line x1={left} x2={width - right} y1={y(v)} y2={y(v)} /><text x={left - 10} y={y(v)} dy="0.32em" textAnchor="end">{u.tick(v)}</text></g>)}
            {xTicks.map((t) => <g key={t.getTime()} className="tick"><text x={x(t)} y={height - 8} textAnchor="middle">{day(t)}</text></g>)}
            <g clipPath={`url(#${clip})`}>
              {drawCap && <path className="over" d={area<{ t: Date; v: number }>().x((p) => x(p.t)).y0(0).y1((p) => y(p.v))(capLine) ?? ""} />}
              {since && <g className="since"><line x1={x(since.t)} x2={x(since.t)} y1={TOP - 4} y2={height - BOTTOM} /></g>}
              {last && forecast.length + model.length > 0 && <line className="today" x1={x(last.t)} x2={x(last.t)} y1={TOP - 4} y2={height - BOTTOM} />}
              {model.length > 0 && <path className="band-model" d={band(model as Projection[]) ?? ""} />}
              {forecast.length > 0 && <path className="band" d={band(forecast as Projection[]) ?? ""} />}
              {model.length > 0 && <path className="line-model" d={proj(model as Projection[]) ?? ""} />}
              {forecast.length > 0 && <path className="line-forecast" d={proj(forecast as Projection[]) ?? ""} />}
              {drawCap && <path className="cap" d={path(capLine) ?? ""} />}
              {drawCap && full && <line className="full" x1={left} x2={width - right} y1={y(full.v)} y2={y(full.v)} />}
              {runs.map((r) => <path key={r[0]!.t.getTime()} className="run" d={path(r as Point[]) ?? ""} />)}
              <path className="line-ink" d={path(points as Point[]) ?? ""} />
              {single.map((f) => <circle key={`${f.t.getTime()}${f.tone}`} className={cx("mark", f.tone)} cx={x(f.t)} cy={y(f.v)} r={4.5} />)}
            </g>
            {drawCap && <text className="cap-text" x={left + 6} y={y(capLine[0]!.v) - 7}>{capText}</text>}
            {drawCap && full && <text className="cap-text" x={left + 6} y={y(full.v) + 15}>{full.label}</text>}
            {since && <text className="note" x={x(since.t) + 6} y={height - BOTTOM - 8}>{since.label}</text>}
            {hit && drawCap && hit.t <= t1! && (() => {
              const hx = x(hit.t);
              const end = hx > width - 130;
              return <g className="hit"><rect x={hx - 1.5} y={y(hit.v) - 9} width={3} height={18} rx={1.5} /><text x={end ? hx - 8 : hx + 8} y={y(hit.v) + (full ? 26 : 17)} textAnchor={end ? "end" : "start"}>{hit.label}</text></g>;
            })()}
            {near && <g className="cross"><line x1={nearX} x2={nearX} y1={TOP - 4} y2={height - BOTTOM} />{value !== null && <circle className={near.p.v !== null ? "ink" : near.f ? "fc" : "model"} cx={nearX} cy={y(value)} r={4} />}</g>}
          </svg>
        )}
        {near && (
          <div className="chart-tip" style={nearX > width / 2 ? { insetInlineEnd: width - nearX + 12 } : { insetInlineStart: nearX + 12 }}>
            <div className="when">{day(near.t, "always")}</div>
            {near.p.v !== null && <div className="line"><i className="ink" /><span>{name}</span><b>{u.text(near.p.v)}</b></div>}
            {near.f && <div className="line"><i className="fc" /><span>Forecast</span><b>{u.text(near.f.v)}</b></div>}
            {near.f && near.f.lo !== null && near.f.hi !== null && <div className="line"><i /><span>95% band</span><b>{u.tick(Math.max(yMin, near.f.lo))} to {u.tick(near.f.hi)}</b></div>}
            {near.m && <div className="line"><i className="model" /><span>Model</span><b>{u.text(near.m.v)}</b></div>}
            {capNow !== null && value !== null && <div className="line"><i className="lim" /><span>Of the limit</span><b>{Math.round((value / capNow) * 100)}%</b></div>}
            {extra?.(near.t)}
            {flagged?.map((f) => <div key={f.text} className="flagged">{f.text}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** A series small enough for a table cell: the shape only, its last point marked. */
export function Sparkline({ points, limit, width = 132, height = 30, tone }: { points: readonly Point[]; limit?: number | null; width?: number; height?: number; tone?: "crit" | "warn" | undefined }) {
  const seen = points.filter((p): p is { t: Date; v: number } => p.v !== null);
  if (seen.length < 2) return <svg width={width} height={height} aria-hidden />;
  const [a, b] = extent(seen, (p) => p.t) as [Date, Date];
  const [lo, hi] = extent(seen, (p) => p.v) as [number, number];
  const capped = limit && limit <= hi * 1.5 ? limit : null;
  const span = Math.max(hi, capped ?? hi) - lo || Math.abs(hi) || 1;
  const x = scaleUtc([a, b], [1, width - 5]);
  const y = scaleLinear([lo - span * 0.08, Math.max(hi, capped ?? hi) + span * 0.08], [height - 2, 2]);
  const end = seen.at(-1)!;
  return (
    <svg className="spark" width={width} height={height} aria-hidden>
      {capped && <line className="cap" x1={0} x2={width} y1={y(capped)} y2={y(capped)} />}
      <path d={line<{ t: Date; v: number }>().x((p) => x(p.t)).y((p) => y(p.v))(seen) ?? ""} />
      <circle className={tone} cx={x(end.t)} cy={y(end.v)} r={2.5} />
    </svg>
  );
}
