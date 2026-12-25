/** Where everything on the board sits, in pixels, from its width and how much there is to show. */
export interface Point { x: number; y: number }
export interface Plan {
  w: number;
  h: number;
  trunk: number;
  source: { x: number; w: number; h: number; ys: number[] };
  valve: number;
  collect: { x: number; top: number; bottom: number };
  train: number;
  refresh: number;
  report: Point;
  alerts: Point;
  deliver: { x: number; top: number; bottom: number };
  outletValve: number;
  outlet: { x: number; w: number; h: number; ys: number[] };
  /** The two borders between zones, and where the pipe behind the second one splits. */
  borders: [number, number];
  split: number;
  /** The plates of what starts a stage by itself: their left edges, and where the nightly one's wire leaves it. */
  driver: { top: number; h: number; w: number; valve: number; collect: number; nightly: number; schedules: number };
}

export const TILE = 28;
/** Room for more databases than this would push the rest of the board off the screen. */
export const MOST_SOURCES = 12;
export const MOST_OUTLETS = 5;
/** Narrower than this the stages no longer stand side by side. */
export const WIDE_ENOUGH = 1000;

const clamp = (lo: number, v: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));
const spread = (n: number, mid: number, pitch: number) => Array.from({ length: n }, (_, i) => Math.round(mid + (i - (n - 1) / 2) * pitch));

export function planOf(w: number, sources: number, outlets: number): Plan {
  const n = Math.max(1, sources);
  const m = Math.max(1, outlets);
  const pitch = n <= 4 ? 76 : n <= 6 ? 64 : n <= 9 ? 54 : 48;
  const reach = ((n - 1) * pitch) / 2;
  const trunk = Math.max(318, 206 + reach);
  const sourceW = clamp(178, w * 0.17, 250);
  const outletW = clamp(160, w * 0.15, 230);
  const edge = 32;
  const valve = edge + sourceW + 42;
  const collect = valve + 62;
  const outletX = w - edge - outletW;
  const outletValve = outletX - 38;
  const deliver = outletValve - 52;
  const span = deliver - collect;
  const train = Math.round(collect + span * 0.225);
  const refresh = Math.round(collect + span * 0.465);
  const border = Math.round(collect + span * 0.605);
  const driverW = span < 500 ? 148 : 164;
  const outletPitch = m <= 3 ? 76 : 62;
  const outletYs = spread(m, trunk, outletPitch);
  return {
    w, trunk, valve, outletValve,
    h: Math.round(trunk + Math.max(reach + 124, 212)),
    source: { x: edge, w: sourceW, h: pitch < 52 ? 40 : 52, ys: spread(n, trunk, pitch) },
    collect: { x: collect, top: trunk - reach - 27, bottom: trunk + reach + 27 },
    train, refresh, split: Math.round(collect + span * 0.665),
    report: { x: Math.round(collect + span * 0.8), y: trunk - 90 }, alerts: { x: Math.round(collect + span * 0.8), y: trunk + 90 },
    deliver: { x: deliver, top: Math.min(outletYs[0]!, trunk - 90) - 27, bottom: Math.max(outletYs.at(-1)!, trunk + 90) + 27 },
    outlet: { x: outletX, w: outletW, h: outletPitch < 70 ? 48 : 52, ys: outletYs },
    borders: [valve, border],
    driver: { top: 52, h: 54, w: driverW, valve: 136, collect: valve + 20, nightly: Math.max(valve + 20 + driverW + 12, Math.round((train + refresh - driverW) / 2)), schedules: Math.max(border + 20, Math.round(collect + span * 0.8 - driverW / 2)) },
  };
}

/** A pipe from one height to another with round elbows, turning at `x`. */
export function elbow(a: Point, b: Point, x: number, r = 22): string {
  if (Math.abs(a.y - b.y) < 1) return `M${a.x} ${a.y}H${b.x}`;
  const s = Math.sign(b.y - a.y);
  const q = Math.min(r, Math.abs(b.y - a.y) / 2);
  return `M${a.x} ${a.y}H${x - q}Q${x} ${a.y} ${x} ${a.y + s * q}V${b.y - s * q}Q${x} ${b.y} ${x + q} ${b.y}H${b.x}`;
}
