import { timeFormat, utcFormat } from "d3-time-format";

export const DASH = "–";

/** Database wall-clock strings carry no zone: read them as UTC and print them as UTC, so the fields stay as they are. */
export const dbDate = (s: string) => new Date(`${s}Z`);
export const DAY_MS = 86_400_000;

// No-break spaces: a date never splits over two lines.
const dayMonth = utcFormat("%-d\u00a0%b");
const dayMonthYear = utcFormat("%-d\u00a0%b\u00a0%Y");
const clock = utcFormat("%H:%M");
const localClock = timeFormat("%H:%M");
const localDay = timeFormat("%-d %b");
const localDayYear = timeFormat("%-d %b %Y");
const localFull = timeFormat("%-d %b %Y, %H:%M:%S");

export function day(d: Date | string | null | undefined, withYear: "always" | "other" = "other"): string {
  if (!d) return DASH;
  const at = typeof d === "string" ? dbDate(d) : d;
  return withYear === "always" || at.getUTCFullYear() !== new Date().getUTCFullYear() ? dayMonthYear(at) : dayMonth(at);
}
export const dbDateTime = (s: string | null | undefined) => (s ? `${day(s)}, ${clock(dbDate(s))}` : DASH);
export const dbClock = (s: string | null | undefined) => (s ? clock(dbDate(s)) : DASH);

/** The app's own timestamps are instants: shown in the viewer's zone. */
export function instant(s: string | null | undefined): string {
  if (!s) return DASH;
  const d = new Date(s);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return localClock(d);
  return d.getFullYear() === now.getFullYear() ? `${localDay(d)}, ${localClock(d)}` : localDayYear(d);
}
export const instantFull = (s: string | null | undefined) => (s ? localFull(new Date(s)) : "");

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return DASH;
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return s < 600 && s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${min} min`;
  if (s >= 48 * 3600) return plural(Math.round(s / 86_400), "day");
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}

/** "just now", "12 min ago", "3 h ago", "4 days ago" */
export function ago(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return DASH;
  const min = ms / 60_000;
  if (min < 1) return "just now";
  if (min < 60) return `${Math.floor(min)} min ago`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} days ago`;
}
export const instantAgo = (s: string | null | undefined) => (s ? ago(Date.now() - Date.parse(s)) : DASH);

/** A distance in days as people say it: "today", "in 24 days", "in 5 months". */
export function inDays(d: number): string {
  const n = Math.floor(d);
  if (n < 0) return `${plural(-n, "day")} ago`;
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n < 120) return `in ${n} days`;
  if (n < 730) return `in ${Math.round(n / 30.44)} months`;
  return `in ${Math.round(n / 365.25)} years`;
}

const grouped = (digits: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
const fixed = (digits: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const whole = grouped(0);
const g1 = grouped(1);
const g2 = grouped(2);
const f1 = fixed(1);

/** Three significant digits or so: 1,284 / 86.4 / 7.25 / 0.03 */
export function num(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return DASH;
  const a = Math.abs(v);
  return a >= 100 ? whole.format(v) : a >= 10 ? g1.format(v) : a >= 0.01 || a === 0 ? g2.format(v) : v.toPrecision(2);
}
export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? DASH : `${(digits ? f1 : whole).format(v)}%`);

const MIB = 2 ** 20;
const GIB = 2 ** 30;
const TIB = 2 ** 40;
export function bytes(v: number | null | undefined): string {
  if (v === null || v === undefined) return DASH;
  const a = Math.abs(v);
  if (a >= TIB) return `${num(v / TIB)} TiB`;
  if (a >= GIB) return `${num(v / GIB)} GiB`;
  if (a >= MIB) return `${num(v / MIB)} MiB`;
  if (a >= 1024) return `${num(v / 1024)} KiB`;
  return `${num(v)} B`;
}
export const gib = (v: number | null | undefined) => (v === null || v === undefined ? DASH : bytes(v * GIB));
export const fileSize = (v: number) => (v < 1024 ? `${v} B` : v < MIB ? `${whole.format(v / 1024)} KB` : `${num(v / MIB)} MB`);

/** Axis values a reader of bytes expects: powers of two, not decimal steps of them. */
export function byteTicks(lo: number, hi: number, n: number): number[] {
  const step = 2 ** Math.ceil(Math.log2((hi - lo) / n || 1));
  return Array.from({ length: Math.ceil(hi / step) - Math.floor(lo / step) + 1 }, (_, i) => (Math.floor(lo / step) + i) * step);
}

interface Unit {
  /** Whole text, unit included. */
  text(v: number): string;
  /** For an axis tick: short, unit stated once elsewhere. */
  tick(v: number): string;
  label: string;
}
const plain = (label: string, suffix = label ? ` ${label}` : ""): Unit => ({ text: (v) => `${num(v)}${suffix}`, tick: num, label });
const UNITS: Record<string, Unit> = {
  BYTES: { text: (v) => bytes(v), tick: (v) => bytes(v), label: "" },
  GIB: { text: (v) => gib(v), tick: (v) => gib(v), label: "" },
  GIB_PER_DAY: { text: (v) => `${gib(v)} a day`, tick: (v) => gib(v), label: "a day" },
  PCT: { text: (v) => pct(v, 1), tick: (v) => pct(v), label: "" },
  SEC: plain("s of DB CPU a day"),
  COUNT: { text: (v) => num(v), tick: num, label: "" },
  IO_PER_SEC: plain("requests/s"),
  MB_PER_SEC: plain("MB/s"),
};
export const unitOf = (unit: string | null | undefined): Unit => UNITS[(unit ?? "").toUpperCase()] ?? plain((unit ?? "").toLowerCase().replaceAll("_", " "));
export const value = (v: number | null | undefined, unit: string | null | undefined) => (v === null || v === undefined ? DASH : unitOf(unit).text(v));
export const perDay = (v: number | null | undefined, unit: string | null | undefined) => {
  if (v === null || v === undefined) return DASH;
  const u = (unit ?? "").toUpperCase();
  const body = u === "GIB_PER_DAY" ? gib(v) : u === "PCT" ? `${num(v)} points` : value(v, unit);
  return `${v > 0 ? "+" : ""}${body}`;
};

const SERIES_NAMES: Record<string, string> = {
  BUSY_PCT: "Host CPU busy", BUSY_P95: "Host CPU busy, p95", BUSY_PEAK: "Host CPU busy, peak hours", DB_CPU_SEC: "DB CPU seconds", DB_CPU_PCT: "DB CPU of host", DB_CPU_P95: "DB CPU of host, p95",
  PROCESSES: "Processes", SESSIONS: "Sessions", REDO_GB_DAY: "Redo a day", DB_SIZE_GB: "Database size", PGA_ALLOC_GB: "PGA allocated", IOPS: "I/O requests", IO_MBPS: "I/O throughput", FRA_GB: "Recovery area",
};
/** The suite's series names read well as they are when they name a tablespace or a disk group. */
export function seriesName(kind: string, series: string): string {
  if (kind === "TBSPC") return series;
  const [head, rest] = [series.replace(/:.*/, ""), series.includes(":") ? series.slice(series.indexOf(":") + 1) : ""];
  if (rest) return `${rest}, ${{ TEMP_PEAK: "temp peak", UNDO_PEAK: "undo peak", ASM: "disk group", ASM_DG: "disk group" }[head] ?? head.toLowerCase().replaceAll("_", " ")}`;
  return SERIES_NAMES[series] ?? series;
}
