/** Where the flags of a runway line go: pure numbers, so a test can hold them to "nothing overlaps". */
export interface Flag { key: string; x: number; width: number }

const GAP = 6;

/**
 * Flags on masts along one line, each hanging to the left of its mast. A flag has to fly above every mast it covers,
 * so the soonest limit sits lowest, right over the line it ends, and none ever crosses another. Returns levels, 0 lowest.
 */
export function flagLevels(flags: readonly Flag[]): Map<string, number> {
  const placed: (Flag & { level: number })[] = [];
  for (const f of [...flags].sort((a, b) => a.x - b.x)) {
    const under = placed.filter((p) => p.x > f.x - f.width - GAP);
    placed.push({ ...f, level: Math.max(-1, ...under.map((p) => p.level)) + 1 });
  }
  return new Map(placed.map((p) => [p.key, p.level]));
}

/** Days from now to 0..1. The square root gives the next month the room it deserves and still shows the far end. */
export const along = (days: number, horizon = 365) => Math.sqrt(Math.min(horizon, Math.max(0, days)) / horizon);

export const HORIZONS = {
  quarter: { name: "Three months", days: 90, ticks: [[7, "1 week"], [14, "2 weeks"], [30, "30 days"], [60, "60 days"], [90, "90 days"]] },
  year: { name: "A year", days: 365, ticks: [[7, "1 week"], [30, "30 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"]] },
  years: { name: "Three years", days: 1095, ticks: [[30, "30 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"], [730, "2 years"], [1095, "3 years"]] },
} as const;
export type Horizon = keyof typeof HORIZONS;
