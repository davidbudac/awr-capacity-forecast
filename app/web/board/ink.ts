/** Runs as marks on a strip chart, from what the database and the server wrote down about them. */
import { isDone, type JobRun, type RefreshRun, type TaskInfo } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { dbDate } from "../lib/format.ts";

export interface Ink {
  key: string;
  start: number;
  /** Null while it runs. */
  end: number | null;
  /** "part": some of it failed. */
  tone: "" | "crit" | "part" | "off" | "live";
  text: string;
  href: string;
}
const TONE: Record<TaskInfo["state"], Ink["tone"]> = { queued: "off", running: "live", ok: "", failed: "crit", cancelled: "off" };
export const taskInk = (t: TaskInfo): Ink => ({ key: t.id, start: Date.parse(t.startedAt ?? t.createdAt), end: isDone(t.state) ? Date.parse(t.endedAt ?? t.createdAt) : null, tone: TONE[t.state], text: `${t.title}${t.state === "failed" ? ", failed" : t.state === "cancelled" ? ", stopped" : ""}`, href: `/tasks/${t.id}` });
export const jobInk = (r: JobRun, name: string, ahead: number): Ink | null => (r.startedAt ? { key: `job ${r.logId}`, start: dbDate(r.startedAt).getTime() + ahead, end: dbDate(r.endedAt ?? r.startedAt).getTime() + ahead, tone: r.status === "SUCCEEDED" ? "" : r.status === "STOPPED" ? "off" : "crit", text: `${name}${r.status === "SUCCEEDED" ? "" : r.status === "STOPPED" ? ", stopped" : ", failed"}`, href: "/jobs" } : null);

/** The collect log's rows joined into the collects they came from: rows a few minutes apart are one. */
export function collects(log: readonly Rows["collect_log"][], ahead: number): Ink[] {
  const rows = log.filter((l) => l.status === "OK" || l.status === "NOTHING" || l.status === "ERROR").map((l) => { const end = dbDate(l.logged_at).getTime() + ahead; return { end, start: end - (l.elapsed_s ?? 0) * 1000, name: l.target_name, bad: l.status === "ERROR" }; }).sort((a, b) => a.start - b.start);
  const out: { start: number; end: number; ok: Set<string>; bad: Set<string> }[] = [];
  for (const r of rows) {
    let last = out.at(-1);
    if (!last || r.start > last.end + 120_000) out.push((last = { start: r.start, end: r.end, ok: new Set(), bad: new Set() }));
    last.end = Math.max(last.end, r.end);
    (r.bad ? last.bad : last.ok).add(r.name);
  }
  const said = (s: Set<string>) => (s.size > 3 ? `${s.size} databases` : [...s].join(", "));
  return out.map((b) => ({ key: `collect ${b.start}`, start: b.start, end: b.end, tone: b.bad.size === 0 ? "" as const : b.ok.size ? "part" as const : "crit" as const, text: [b.ok.size ? `Copied ${said(b.ok)}` : "", b.bad.size ? `${b.ok.size ? "no" : "No"} answer from ${said(b.bad)}` : ""].filter(Boolean).join(", "), href: "/targets" }));
}

const RUN: Record<string, { tone: Ink["tone"]; text: (r: Rows["runs"]) => string }> = {
  OK: { tone: "", text: (r) => `Refresh, ${r.n_alert ?? 0} alerts` },
  RUNNING: { tone: "live", text: () => "Refresh" },
  STOPPED: { tone: "off", text: () => "Refresh, stopped" },
  FAILED: { tone: "crit", text: (r) => `Refresh failed. ${r.error_text ?? ""}` },
};
export function runInk(r: Rows["runs"], ahead: number): Ink | null {
  if (!r.started_at) return null;
  const at = (s: string) => dbDate(s).getTime() + ahead;
  const { tone, text } = RUN[r.status!] ?? RUN.FAILED!;
  return { key: `run ${r.run_id}`, start: at(r.started_at), end: tone === "live" ? null : at(r.ended_at ?? r.started_at), tone, text: text(r), href: "/jobs/tasks" };
}

/** Runs still marked RUNNING although the repository's probe says that none of them is: they were stopped. */
export const settled = (runs: readonly Rows["runs"][], last: RefreshRun | null | undefined): Rows["runs"][] =>
  runs.map((r) => (r.status === "RUNNING" && !(last?.status === "RUNNING" && last.runId === r.run_id) ? { ...r, status: "STOPPED" } : r));

/** The steps a nightly run printed, one after the other from its start. */
export function nightSteps(r: JobRun, ahead: number): { step: string; ok: boolean; start: number; end: number }[] {
  if (!r.startedAt) return [];
  let at = dbDate(r.startedAt).getTime() + ahead;
  return [...(r.output ?? "").matchAll(/^(PURGE|RETRAIN|REFRESH|SPOOL)\s+(OK|FAILED)\s+(?:in|after) (\d+) s/gm)].map((m) => ({ step: m[1]!, ok: m[2] === "OK", start: at, end: (at += Number(m[3]) * 1000) }));
}
