import type { ReactNode } from "react";
import { Link } from "wouter";
import { cx } from "../ui/kit.tsx";

const SWEEP = 250;
const TOP = 115;
const R = 62;
const angle = (v: number) => -SWEEP / 2 + (Math.min(TOP, Math.max(0, v)) / TOP) * SWEEP;
const at = (deg: number, r: number) => { const a = ((deg - 90) * Math.PI) / 180; return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`; };
const arc = (from: number, to: number, r: number) => `M ${at(angle(from), r)} A ${r} ${r} 0 ${angle(to) - angle(from) > 180 ? 1 : 0} 1 ${at(angle(to), r)}`;
const TICKS = [0, 25, 50, 75, 100];

/** A pressure gauge: the needle is now, the pale one where it points in 90 days, red is past the limit. */
export function Dial({ now, then, red = 100, tone, face, name, place, note, href }: { now: number; then: number | null; red?: number; tone?: "warn" | "crit" | undefined; face: ReactNode; name: string; place: string; note: string; href: string }) {
  const moves = then !== null && Math.abs(angle(then) - angle(now)) > 3;
  return (
    <Link href={href} className={cx("dial", tone)} aria-label={`${name}, ${place}: ${Math.round(now)}% of its limit. ${note}`}>
      <svg viewBox="-80 -80 160 160" aria-hidden>
        <circle className="rim" r={74} />
        <path className="scale" d={arc(0, TOP, R)} />
        <path className="red" d={arc(red, TOP, R)} />
        {TICKS.map((t) => <path key={t} className="tick" d={`M ${at(angle(t), R - 5)} L ${at(angle(t), R + 4)}`} />)}
        {moves && <path className="sweep" d={arc(Math.min(now, then), Math.max(now, then), 47)} />}
        {moves && <path className="needle then" style={{ rotate: `${angle(then)}deg` }} d="M 0 -8 L 0 -50" />}
        <path className="needle" style={{ rotate: `${angle(now)}deg` }} d="M -3.4 10 L -1.2 -55 L 1.2 -55 L 3.4 10 Z" />
        <circle className="hub" r={6.5} />
        <text className="face" y={38}>{face}</text>
      </svg>
      <b>{name}</b><span className="truncate">{place}</span><em>{note}</em>
    </Link>
  );
}
