import { seriesName } from "../../shared/series.ts";
import type { TaskInfo } from "../../shared/domain.ts";
import type { Tone } from "../ui/kit.tsx";
import type { Row } from "./repo.tsx";

/** How far a fit can be trusted, in words, with what it means for the reader. */
export const QUALITY: Record<string, { name: string; tone: Tone; means: string }> = {
  OK: { name: "Trusted", tone: "ok", means: "A steady trend. Its dates raise alerts." },
  LOW_CONFIDENCE: { name: "Weak", tone: "warn", means: "The values scatter too much around the line. Its dates raise no alert." },
  FLAT: { name: "Flat", tone: "off", means: "It does not grow, so it reaches no limit." },
  CYCLIC: { name: "Repeats", tone: "info", means: "It fills and is purged again and again. It is judged on its peaks." },
  INSUFFICIENT_HISTORY: { name: "Too short", tone: "off", means: "Fewer days than a fit needs. It fills in by itself as snapshots arrive." },
};
export const quality = (q: string) => QUALITY[q] ?? { name: q.toLowerCase().replaceAll("_", " "), tone: "off" as Tone, means: "" };

export const RELIABILITY: Record<string, { name: string; tone: Tone; means: string }> = {
  GOOD: { name: "Good", tone: "ok", means: "Past forecasts landed inside their bands." },
  BIASED: { name: "Biased", tone: "warn", means: "Past forecasts missed in one direction." },
  WIDE: { name: "Too narrow a band", tone: "warn", means: "Past values fell outside the band more often than they should." },
  UNKNOWN: { name: "Not judged yet", tone: "off", means: "It takes stored refreshes about a month apart to compare a forecast with what happened." },
};

/** In the order they matter to a reader: limits ahead of us first, what merely stood out last. */
export const ALERT_KIND: Record<string, string> = {
  DATA_STALE: "No new data", TBSPC_FULL: "Tablespace fills", DISK_FULL: "Shared disk fills", TBSPC_NEARFULL: "Tablespace nearly full", TBSPC_FAMILY: "Family member will not fit",
  SERIES_LIMIT: "Limit ahead", SERIES_NEARLIMIT: "Close to a limit", CPU_SAT: "Host CPU saturates", DBCPU_SAT: "DB CPU saturates", CPU_HOT: "Host CPU hot now", DBCPU_HOT: "DB CPU hot now",
  CPU_SHIFT: "CPU level shift", TBSPC_ANOM: "Unusual growth", SERIES_ANOM: "Unusual workload", CPU_ANOM: "Unusual host CPU", DBCPU_ANOM: "Unusual DB CPU", MODEL_HEALTH: "Model needs training",
};
const RANKS = Object.keys(ALERT_KIND);
export const kindRank = (k: string) => (RANKS.includes(k) ? RANKS.indexOf(k) : RANKS.length);
export const alertKind = (k: string) => ALERT_KIND[k] ?? k.toLowerCase().replaceAll("_", " ");

/** What an alert is about, in words: the series and the container it runs in. */
export function alertOn(a: { kind: string; series_key: string; db_pdb: string }): string {
  const where = a.db_pdb.replace("/", ", ");
  if (a.kind === "DATA_STALE" || a.series_key === "") return where;
  const kind = /^(DB)?CPU_/.test(a.kind) ? "CPU" : a.kind.startsWith("SERIES_") ? "SERIES" : "TBSPC";
  return `${a.series_key.startsWith("DISK:") ? `Disk ${a.series_key.slice(5)}` : seriesName(kind, a.series_key)} on ${where}`;
}

export const EVENT: Record<string, { name: string; tone: Tone }> = {
  NEW: { name: "Opened", tone: "crit" }, ESCALATED: { name: "Got worse", tone: "crit" }, DEESCALATED: { name: "Got better", tone: "info" },
  REOPENED: { name: "Came back", tone: "warn" }, RECURRED: { name: "Happened again", tone: "warn" }, RESOLVED: { name: "Resolved", tone: "ok" },
};

export const seriesPath = (f: { kind: string; dbid: number; con_dbid: number; series: string }) => `/series/${f.kind.toLowerCase()}/${f.dbid}/${f.con_dbid}/${encodeURIComponent(f.series)}`;

/** What happens on the day a fit's date names. */
export const atLimit = (kind: string, seriesFull: number) => (kind === "TBSPC" ? "fills" : kind === "CPU" ? "saturates" : seriesFull === 100 ? "reaches its limit" : `reaches ${seriesFull}% of its limit`);

/** The page that explains an alert. */
export function alertPath(a: { kind: string; dbid: number; con_dbid: number; series_key: string }): string {
  const to = (kind: string) => seriesPath({ kind, dbid: a.dbid, con_dbid: a.con_dbid, series: a.series_key });
  switch (a.kind) {
    case "TBSPC_FULL": case "TBSPC_NEARFULL": case "TBSPC_ANOM": return to("TBSPC");
    case "CPU_SAT": case "DBCPU_SAT": case "CPU_HOT": case "DBCPU_HOT": case "CPU_ANOM": case "DBCPU_ANOM": case "CPU_SHIFT": return to("CPU");
    case "SERIES_LIMIT": case "SERIES_NEARLIMIT": case "SERIES_ANOM": return to("SERIES");
    case "TBSPC_FAMILY": return "/tablespaces/families";
    case "DISK_FULL": return "/tablespaces/disks";
    case "MODEL_HEALTH": return "/models";
    default: return "/targets";
  }
}

export const LIMIT_SOURCE: Record<string, string> = { OVERRIDE: "set here", MAXSIZE: "maxsize", MAXBYTES: "maxsize", AUTOEXTEND: "autoextend maxsize", ALLOCATED: "allocated size, no autoextend", PARAMETER: "init parameter" };

export const restart = (r: Pick<Row<"fit">, "restart_reason">) => ({ STOP: "growth stopped", START: "growth began", PURGE: "a purge" })[r.restart_reason ?? ""] ?? null;

/** The jobs inside the database, and how a task ended. */
const JOB: Record<string, { name: string; about: string }> = {
  CAP_NIGHTLY_JOB: { name: "Nightly run", about: "Purges what is past its retention, trains the models, refreshes, writes the reports" },
  CAP_COLLECT_JOB: { name: "Collect", about: "Copies each target's new AWR snapshots" },
};
export const jobName = (j: string) => JOB[j]?.name ?? j;
export const jobAbout = (j: string) => JOB[j]?.about;
export const TASK_STATE: Record<TaskInfo["state"], { name: string; tone: Tone }> = {
  queued: { name: "Waiting", tone: "off" }, running: { name: "Running", tone: "run" }, ok: { name: "Done", tone: "ok" }, failed: { name: "Failed", tone: "crit" }, cancelled: { name: "Stopped", tone: "off" },
};
