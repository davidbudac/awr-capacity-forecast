const SERIES_NAMES: Record<string, string> = {
  BUSY_PCT: "Host CPU busy", BUSY_P95: "Host CPU busy, p95", BUSY_PEAK: "Host CPU busy, peak hours", DB_CPU_SEC: "DB CPU seconds", DB_CPU_PCT: "DB CPU of host", DB_CPU_P95: "DB CPU of host, p95",
  PROCESSES: "Processes", SESSIONS: "Sessions", REDO_GB_DAY: "Redo a day", DB_SIZE_GB: "Database size", PGA_ALLOC_GB: "PGA allocated", IOPS: "I/O requests", IO_MBPS: "I/O throughput", FRA_GB: "Recovery area",
};
/** A series in words. `kind` is a fit's or an alert's; the names of tablespaces stay as they are. */
export function seriesName(kind: string, series: string): string {
  if (kind.startsWith("TBSPC")) return series;
  const [head, rest] = [series.replace(/:.*/, ""), series.includes(":") ? series.slice(series.indexOf(":") + 1) : ""];
  if (rest) return `${rest}, ${{ TEMP_PEAK: "temp peak", UNDO_PEAK: "undo peak", ASM: "disk group", ASM_DG: "disk group" }[head] ?? head.toLowerCase().replaceAll("_", " ")}`;
  return SERIES_NAMES[series] ?? series;
}
