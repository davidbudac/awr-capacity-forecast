import { bisector } from "d3-array";
import { scaleUtc } from "d3-scale";
import { area } from "d3-shape";
import { useState } from "react";
import { day, unitOf } from "../lib/format.ts";
import { useWidth, valueAxis } from "./size.ts";

export interface Layer { name: string; color: string; values: readonly number[] }

/** Parts of a whole over time. Layers keep the order and colour they are given. */
export function StackChart({ days, layers, unit, height = 300, total = "Together" }: { days: readonly Date[]; layers: readonly Layer[]; unit: string; height?: number; total?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const u = unitOf(unit);
  const sums = days.map((_, i) => layers.reduce((a, l) => a + (l.values[i] ?? 0), 0));
  const { y, ticks } = valueAxis(0, Math.max(...sums, 0) || 1, [height - 28, 12], unit, 4);
  const left = Math.max(...ticks.map((v) => u.tick(v).length)) * 7 + 14;
  const x = scaleUtc([days[0] ?? new Date(), days.at(-1) ?? new Date()], [left, Math.max(left + 10, width - 12)]);
  let base = days.map(() => 0);
  const shapes = layers.map((l) => {
    const from = base;
    const to = from.map((b, i) => b + (l.values[i] ?? 0));
    base = to;
    return { ...l, d: area<Date>().x((d) => x(d)).y0((_, i) => y(from[i]!)).y1((_, i) => y(to[i]!))(days as Date[]) ?? "" };
  });
  const near = at === null ? null : Math.min(days.length - 1, Math.max(0, at));
  const nx = near === null ? 0 : x(days[near]!);
  return (
    <div className="chart" ref={ref}>
      <div className="chart-legend">{layers.map((l) => <span key={l.name}><i style={{ inlineSize: 10, blockSize: 10, borderRadius: 2, border: 0, background: l.color }} />{l.name}</span>)}</div>
      <div className="plot" style={{ blockSize: height }}>
        {width > 0 && days.length > 1 && (
          <svg width={width} height={height} role="img" tabIndex={0} aria-label={`${layers.map((l) => `${l.name} ${u.text(l.values.at(-1) ?? 0)}`).join(", ")}`} onPointerMove={(e) => setAt(bisector((d: Date) => d).center(days as Date[], x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left)))} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
            onKeyDown={(e) => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (s) { e.preventDefault(); setAt(Math.min(days.length - 1, Math.max(0, (near ?? days.length) + s))); } }}>
            {ticks.map((v) => <g key={v} className="tick"><line x1={left} x2={width - 12} y1={y(v)} y2={y(v)} /><text x={left - 10} y={y(v)} dy="0.32em" textAnchor="end">{u.tick(v)}</text></g>)}
            {x.ticks(Math.max(2, Math.floor((width - left) / 110))).map((t) => <text key={t.getTime()} x={x(t)} y={height - 8} textAnchor="middle">{day(t)}</text>)}
            {shapes.map((s) => <path key={s.name} d={s.d} fill={s.color} stroke="var(--surface)" strokeWidth={1.5} />)}
            {near !== null && <g className="cross"><line x1={nx} x2={nx} y1={8} y2={height - 28} /></g>}
          </svg>
        )}
        {near !== null && (
          <div className="chart-tip" style={nx > width / 2 ? { insetInlineEnd: width - nx + 12 } : { insetInlineStart: nx + 12 }}>
            <div className="when">{day(days[near]!, "always")}</div>
            {[...layers].reverse().map((l) => <div key={l.name} className="line"><i style={{ inlineSize: 10, blockSize: 10, borderRadius: 2, border: 0, background: l.color }} /><span>{l.name}</span><b>{u.text(l.values[near] ?? 0)}</b></div>)}
            <div className="line"><i /><span>{total}</span><b>{u.text(sums[near]!)}</b></div>
          </div>
        )}
      </div>
    </div>
  );
}
