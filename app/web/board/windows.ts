/** The conditions an alert panel has a window for, and what one window shows. */
import type { Rows } from "../../shared/rows.ts";

export type State = Rows["alert_states"];
export const isAcked = (a: State) => a.acked_at !== null && a.state !== "RESOLVED";

/** The windows of the panel, left to right: what stops a database first, what is only worth a look last. */
export const WINDOWS = [
  { id: "data", name: "No new data", kinds: ["DATA_STALE"] },
  { id: "fills", name: "Tablespace fills", kinds: ["TBSPC_FULL"] },
  { id: "near", name: "Nearly full", kinds: ["TBSPC_NEARFULL"] },
  { id: "disk", name: "Shared disk fills", kinds: ["DISK_FULL"] },
  { id: "family", name: "Family too big", kinds: ["TBSPC_FAMILY"] },
  { id: "limit", name: "Limit near", kinds: ["SERIES_LIMIT", "SERIES_NEARLIMIT"] },
  { id: "cpu", name: "CPU runs out", kinds: ["CPU_SAT", "DBCPU_SAT", "CPU_HOT", "DBCPU_HOT", "CPU_SHIFT"] },
  { id: "growth", name: "Odd growth", kinds: ["TBSPC_ANOM"] },
  { id: "load", name: "Odd load", kinds: ["SERIES_ANOM", "CPU_ANOM", "DBCPU_ANOM"] },
  { id: "model", name: "Model is old", kinds: ["MODEL_HEALTH"] },
] as const;
export type WindowId = (typeof WINDOWS)[number]["id"];
export interface Lit { dbid: number; window: WindowId | null }

export const windowOf = (kind: string): WindowId | null => WINDOWS.find((w) => (w.kinds as readonly string[]).includes(kind))?.id ?? null;
export const inWindow = (a: State, lit: Lit | null) => lit === null || (a.dbid === lit.dbid && (lit.window === null || windowOf(a.kind) === lit.window));

export const RANK: Record<string, number> = { CRIT: 0, WARN: 1, INFO: 2 };
const TONE = ["crit", "warn", "info"] as const;

/** What one window shows: the worst of what is open behind it, or an outline when all of it is acknowledged. */
export function windowState(all: readonly State[]): { tone: (typeof TONE)[number] | "off"; count: number; acked: boolean } {
  const open = all.filter((a) => !isAcked(a));
  const shown = open.length > 0 ? open : all;
  return { tone: shown.length === 0 ? "off" : TONE[Math.min(...shown.map((a) => RANK[a.cur_severity] ?? 2))]!, count: shown.length, acked: open.length === 0 && all.length > 0 };
}
