import { createHash } from "node:crypto";
import type { ConnectionInfo } from "../shared/domain.ts";
import { seriesName } from "../shared/series.ts";
import type { Row, Session } from "./oracle/gateway.ts";
import { jobRuns, listJobs } from "./oracle/repository.ts";
import { AppError } from "./errors.ts";
import type { Services } from "./services.ts";

// ---- Prometheus -----------------------------------------------------------

type Labels = Record<string, string | number | null | undefined>;
const label = (v: string | number) => String(v).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

class Exposition {
  readonly #families = new Map<string, { help: string; samples: string[] }>();
  gauge(name: string, help: string, labels: Labels, value: unknown) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return;
    let f = this.#families.get(name);
    if (!f) this.#families.set(name, (f = { help, samples: [] }));
    const pairs = Object.entries(labels).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}="${label(v!)}"`);
    f.samples.push(`awrcap_${name}{${pairs.join(",")}} ${Number(value)}`);
  }
  toString() {
    return [...this.#families].map(([name, f]) => `# HELP awrcap_${name} ${f.help}\n# TYPE awrcap_${name} gauge\n${f.samples.join("\n")}\n`).join("");
  }
}

const FITS = `SELECT c.target_name, f.db, f.kind, f.series, f.unit, f.value, f.limit_value, f.pct, f.days_to_full, f.days_to_full_lo, f.need_gib_90, f.quality
              FROM capr_fit_s f JOIN capr_container_s c ON c.dbid = f.dbid AND c.con_dbid = f.con_dbid WHERE f.is_current = 1`;

/** Disks whose day is forecast: at least one of the growing tablespaces has a good fit, as on the Runway page. */
const DISKS = `SELECT c.target_name, c.con_name, d.dbid, d.con_dbid, d.disk_name, d.disk_free_gb, d.disk_dtf, d.disk_dtf_worst, d.newest_day, d.n_growing
               FROM capr_disk_s d JOIN capr_container_s c ON c.dbid = d.dbid AND c.con_dbid = d.con_dbid WHERE d.n_growing_ok > 0`;

export async function metrics({ store, db, poller }: Services): Promise<string> {
  const out = new Exposition();
  await Promise.all(store.connections().filter((c) => c.hasPassword).map(async (c) => {
    const repository = c.name;
    const status = await poller.status(c.id, 60_000);
    let up = status.reachable && status.installed;
    if (up) await db.use(c.id, "metrics", async (s) => {
      for (const r of await s.query(FITS)) {
        const l = { repository, target: r.target_name, database: r.db, kind: r.kind, series: r.series };
        out.gauge("series_value", "Newest value of a series, in its unit", { ...l, unit: r.unit }, r.value);
        out.gauge("series_limit", "Limit of a series, in its unit", { ...l, unit: r.unit }, r.limit_value);
        out.gauge("series_used_percent", "Newest value in percent of the limit", l, r.pct);
        if (r.quality === "OK") {
          out.gauge("series_days_to_full", "Days until the forecast reaches the limit; absent when it does not", l, r.days_to_full);
          out.gauge("series_days_to_full_worst", "The same at the worst case of the forecast band", l, r.days_to_full_lo);
        }
      }
      for (const r of await s.query(DISKS)) {
        const l = { repository, target: r.target_name, disk: r.disk_name };
        out.gauge("disk_free_gib", "Free space of the disk a database's datafiles share", l, r.disk_free_gb);
        out.gauge("disk_days_to_full", "Days until the growing tablespaces use it up", l, r.disk_dtf);
        out.gauge("disk_days_to_full_worst", "The same at the worst case of the forecast band", l, r.disk_dtf_worst);
      }
      const last = new Map((await jobRuns(s, null, 200)).reverse().map((r) => [r.jobName, r.status]));
      for (const j of await listJobs(s)) {
        out.gauge("job_enabled", "1 when a scheduler job of the suite is on", { repository, job: j.jobName }, Number(j.enabled));
        if (last.has(j.jobName)) out.gauge("job_last_run_ok", "1 when its last finished run succeeded", { repository, job: j.jobName }, Number(last.get(j.jobName) === "SUCCEEDED"));
      }
      for (const r of await s.query("SELECT severity, kind, COUNT(*) AS n FROM capr_alerts_latest GROUP BY severity, kind")) out.gauge("alerts_open", "Open alerts that nobody acknowledged", { repository, severity: r.severity, kind: r.kind }, r.n);
      for (const r of await s.query("SELECT target_name, dbid, age_hours, DECODE(enabled, 'Y', 1, 0) AS en FROM capr_targets")) {
        out.gauge("target_snapshot_age_hours", "Age of the newest AWR snapshot of a target", { repository, target: r.target_name, dbid: r.dbid }, r.age_hours);
        out.gauge("target_enabled", "1 when the target is collected", { repository, target: r.target_name, dbid: r.dbid }, r.en);
      }
      const run = await s.one("SELECT (SYSDATE - CAST(MAX(ended_at) AS DATE)) * 24 AS age, MAX(duration_sec) KEEP (DENSE_RANK LAST ORDER BY run_id) AS sec FROM capr_runs WHERE status = 'OK'");
      out.gauge("refresh_age_hours", "Hours since the last good refresh", { repository }, run?.age);
      out.gauge("refresh_duration_seconds", "How long the last good refresh took", { repository }, run?.sec);
      for (const r of await s.query("SELECT status, purpose, COUNT(*) AS n FROM cap_ml_model GROUP BY status, purpose")) out.gauge("models", "Registered models by status and purpose", { repository, status: r.status, purpose: r.purpose }, r.n);
    }).catch((e: Error) => {
      up = false;
      console.error(`${repository}: metrics could not be read: ${e.message}`);
    });
    out.gauge("repository_up", "1 when the repository answers, the suite is installed and its figures can be read", { repository }, Number(up));
    out.gauge("repository_watched", "1 when new alerts and changes are noticed", { repository }, Number(up && status.watchError === null));
  }));
  return out.toString();
}

// ---- calendar -------------------------------------------------------------

const icsText = (s: string) => s.replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll("\n", "\\n");
/** Lines longer than 75 octets continue on the next line after a blank. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
    }
    cur += ch;
  }
  return [...out, cur].join("\r\n ");
}

export interface FillDate {
  uid: string;
  day: string;
  title: string;
  text: string;
}

const uid = (connection: ConnectionInfo, r: Row, kind: string, series: string) =>
  createHash("sha256").update([connection.id, r.dbid, r.con_dbid, kind, series].join("|")).digest("hex").slice(0, 32);

function diskDate(connection: ConnectionInfo, r: Row): FillDate {
  return {
    uid: uid(connection, r, "DISK", String(r.disk_name)), day: String(r.full_day).slice(0, 10), title: `Disk ${r.disk_name} is full`,
    text: `${r.target_name}. ${Math.round(Number(r.disk_free_gb))} GiB free now, tablespaces growing: ${r.n_growing}.${r.worst_day ? ` Worst case ${String(r.worst_day).slice(0, 10)}.` : ""}`,
  };
}

export function toFillDate(connection: ConnectionInfo, r: Row): FillDate {
  const what = r.kind === "TBSPC" ? "is full" : r.kind === "CPU" ? "is saturated" : "reaches its limit";
  const need = Number(r.need_gib_90) > 0 ? ` Add ${Math.ceil(Number(r.need_gib_90))} GiB to stay clear for 90 days.` : "";
  return {
    uid: uid(connection, r, String(r.kind), String(r.series)),
    day: String(r.full_day).slice(0, 10), title: `${seriesName(String(r.kind), String(r.series))} ${what}`,
    text: `${r.target_name}, ${r.con_name}. ${r.pct === null ? "" : `${Math.round(Number(r.pct))}% used now.`}${r.worst_day ? ` Worst case ${String(r.worst_day).slice(0, 10)}.` : ""}${need}`,
  };
}

export async function fillDates(s: Session, connection: ConnectionInfo, days: number): Promise<FillDate[]> {
  const rows = await s.query(
    `SELECT c.target_name, c.con_name, f.dbid, f.con_dbid, f.kind, f.series, f.pct, f.need_gib_90, f.last_day + FLOOR(f.days_to_full) AS full_day,
            CASE WHEN f.days_to_full_lo IS NOT NULL THEN f.last_day + FLOOR(f.days_to_full_lo) END AS worst_day
     FROM capr_fit_s f JOIN capr_container_s c ON c.dbid = f.dbid AND c.con_dbid = f.con_dbid
     WHERE f.quality = 'OK' AND f.is_current = 1 AND f.days_to_full <= :days ORDER BY f.days_to_full`, { days });
  const disks = await s.query(`SELECT d.*, newest_day + FLOOR(disk_dtf) AS full_day, CASE WHEN disk_dtf_worst IS NOT NULL THEN newest_day + FLOOR(disk_dtf_worst) END AS worst_day
                               FROM (${DISKS}) d WHERE disk_dtf <= :days`, { days });
  return [...rows.map((r) => toFillDate(connection, r)), ...disks.map((r) => diskDate(connection, r))];
}

export function calendar(events: readonly FillDate[], now: Date): string {
  const stamp = `${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AWR Capacity Forecast//Control Center//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Capacity dates", "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@awrcap`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${e.day.replaceAll("-", "")}`, `DTEND;VALUE=DATE:${nextDay(e.day)}`,
      `SUMMARY:${icsText(e.title)}`, `DESCRIPTION:${icsText(e.text)}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  return `${[...lines, "END:VCALENDAR"].map(fold).join("\r\n")}\r\n`;
}

/** All or nothing: a calendar that lacks a repository's dates would make every subscriber delete them. */
export async function fillCalendar({ store, db, poller }: Services, connectionId: string | null, days: number): Promise<string> {
  const wanted = store.connections().filter((c) => c.hasPassword && (connectionId === null || c.id === connectionId));
  const lists = await Promise.all(wanted.map(async (c) => {
    const status = await poller.status(c.id, 60_000);
    if (!status.reachable) throw new AppError(503, "unreachable", `${c.name} does not answer: ${status.error}`);
    return status.installed ? db.use(c.id, "calendar", (s) => fillDates(s, c, days)) : [];
  }));
  return calendar(lists.flat(), new Date());
}

