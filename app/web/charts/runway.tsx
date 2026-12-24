import type { CSSProperties } from "react";
import { day } from "../lib/format.ts";

/**
 * Days from now to a position on the runway, 0..1. The square root gives the next month as much room as it
 * deserves and still shows a year: 30 days sit at 29%, 90 at 50%.
 */
export const HORIZON = 365;
export const along = (days: number) => Math.sqrt(Math.min(HORIZON, Math.max(0, days)) / HORIZON);
const TICKS = [[0, "today"], [30, "30 d"], [90, "90 d"], [180, "6 mo"], [365, "1 y"]] as const;

/** The caution and end zones as one background, so they line up through every row of a column. */
const zones: CSSProperties = {
  backgroundImage: `linear-gradient(to right, var(--zone-end) ${along(30) * 100}%, var(--zone-caution) ${along(30) * 100}% ${along(90) * 100}%, transparent ${along(90) * 100}%)`,
};

export function RunwayScale({ first = true }: { first?: boolean }) {
  return (
    <div className="runway-scale" aria-hidden>
      {TICKS.filter(([d]) => first || d > 0).map(([d, t]) => <span key={d} style={{ insetInlineStart: `${along(d) * 100}%` }} data-edge={d === 0 ? "start" : d === HORIZON ? "end" : undefined}>{t}</span>)}
    </div>
  );
}

const zoneOf = (d: number) => (d <= 30 ? "crit" : d <= 90 ? "warn" : "");

/** One series on the runway: the bar runs from the worst case to the expected day, the mark is the expected day. */
export function RunwayMark({ days, worst, best, from }: { days: number | null; worst?: number | null; best?: number | null; from: string | null }) {
  if (days === null) return <div className="runway-track" style={zones} role="img" aria-label="Does not reach its limit" />;
  const at = (d: number) => (from ? day(new Date(Date.parse(`${from}Z`) + Math.floor(d) * 86_400_000), "always") : `${Math.floor(d)} days`);
  const early = worst ?? days;
  const late = Math.min(best ?? days, HORIZON);
  const beyond = days > HORIZON;
  return (
    <div className="runway-track" style={zones} role="img" aria-label={`Reaches its limit on ${at(days)}${worst !== null && worst !== undefined ? `, worst case ${at(worst)}` : ""}`}>
      {early <= HORIZON && <span className={`span ${zoneOf(early)}`} style={{ insetInlineStart: `${along(early) * 100}%`, insetInlineEnd: `${(1 - along(days)) * 100}%` }} />}
      {late > days && !beyond && <span className="late" style={{ insetInlineStart: `${along(days) * 100}%`, insetInlineEnd: `${(1 - along(late)) * 100}%` }} />}
      <span className={`at ${zoneOf(days)}`} data-beyond={beyond || undefined} style={{ insetInlineStart: `${along(days) * 100}%` }} />
    </div>
  );
}
