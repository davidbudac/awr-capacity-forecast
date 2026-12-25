import type { AlertEventType, Severity } from "../../shared/domain.ts";
import { seriesName } from "../../shared/series.ts";
import type { StoredArtifact } from "../store/store.ts";

export interface AlertItem {
  eventId: string;
  event: AlertEventType;
  severity: Severity;
  prevSeverity: Severity | null;
  target: string;
  database: string;
  kind: string;
  series: string;
  stateKey: string;
  message: string;
  at: string;
}

/** What a channel has to deliver. Every channel renders the same message in its own format. */
export type Message = {
  title: string;
  /** Where in the app this is, when a public address is configured. */
  link: string | null;
} & (
  | { about: "alerts"; connectionId: string; repository: string; alerts: AlertItem[] }
  | { about: "report"; repository: string; ok: boolean; detail: string; files: StoredArtifact[] }
  | { about: "test"; detail: string }
);

const rank: Record<Severity, number> = { CRIT: 0, WARN: 1, INFO: 2 };
export const EVENT_WORDS: Record<AlertEventType, string> = {
  NEW: "New", ESCALATED: "Escalated", DEESCALATED: "Eased", REOPENED: "Reopened", RECURRED: "Flagged again", RESOLVED: "Resolved",
};
const SEVERITY_WORDS: Record<Severity, string> = { CRIT: "Critical", WARN: "Warning", INFO: "Info" };

/** The severity that decides how loud a message is: resolved alerts do not count. */
export function worst(m: Message): Severity | null {
  if (m.about === "report") return m.ok ? null : "CRIT";
  if (m.about !== "alerts") return null;
  return m.alerts.filter((a) => a.event !== "RESOLVED").map((a) => a.severity).sort((a, b) => rank[a] - rank[b])[0] ?? null;
}

export function sortAlerts(alerts: readonly AlertItem[]): AlertItem[] {
  return [...alerts].sort((a, b) =>
    a.target.localeCompare(b.target) || Number(a.event === "RESOLVED") - Number(b.event === "RESOLVED") || rank[a.severity] - rank[b.severity] || a.series.localeCompare(b.series));
}

/** "2 critical, 3 warnings, 1 resolved on CRMPRD, ECOMPRD" */
export function alertTitle(alerts: readonly AlertItem[]): string {
  const open = alerts.filter((a) => a.event !== "RESOLVED");
  const count = (s: Severity) => open.filter((a) => a.severity === s).length;
  const parts = [
    ...(["CRIT", "WARN", "INFO"] as const).filter((s) => count(s)).map((s) => `${count(s)} ${SEVERITY_WORDS[s].toLowerCase()}${s === "WARN" && count(s) > 1 ? "s" : ""}`),
    ...(open.length < alerts.length ? [`${alerts.length - open.length} resolved`] : []),
  ];
  const targets = [...new Set(alerts.map((a) => a.target))].sort();
  return `${parts.join(", ")} on ${targets.length > 3 ? `${targets.length} databases` : targets.join(", ")}`;
}

const NAMED = 3;
/** What interrupts a person at their screen, in one sentence: null when nothing does. */
export function interruption(alerts: readonly AlertItem[]): { severity: Severity; title: string; message: string; stateKeys: string[] } | null {
  const loud = sortAlerts(alerts.filter((a) => a.severity !== "INFO" && a.event !== "RESOLVED" && a.event !== "DEESCALATED")).sort((a, b) => rank[a.severity] - rank[b.severity]);
  const [first] = loud;
  if (!first) return null;
  const names = [...new Set(loud.map((a) => seriesName(a.kind, a.series)))];
  return {
    severity: first.severity, stateKeys: loud.map((a) => a.stateKey), title: loud.length === 1 ? `${first.target}: ${names[0]}` : alertTitle(loud),
    message: loud.length === 1 ? first.message : names.length > NAMED + 1 ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more` : names.join(", "),
  };
}

/** "Critical (was warning)" */
export const severityText = (a: AlertItem) =>
  a.prevSeverity && a.prevSeverity !== a.severity ? `${SEVERITY_WORDS[a.severity]} (was ${SEVERITY_WORDS[a.prevSeverity].toLowerCase()})` : SEVERITY_WORDS[a.severity];

export function plainText(m: Message): string {
  const lines = [m.title, ""];
  if (m.about === "alerts") {
    let target = "";
    for (const a of sortAlerts(m.alerts)) {
      if (a.target !== target) lines.push(...(target ? [""] : []), (target = a.target));
      lines.push(`  ${EVENT_WORDS[a.event]}, ${severityText(a).toLowerCase()}: ${a.message}`);
    }
    lines.push("", `Repository: ${m.repository}`);
  } else {
    lines.push(m.detail);
    if (m.about === "report") lines.push("", `Repository: ${m.repository}`);
  }
  if (m.link) lines.push("", m.link);
  return lines.join("\n");
}

export function payload(m: Message): Record<string, unknown> {
  if (m.about === "alerts") return { type: "alerts", title: m.title, link: m.link, repository: m.repository, severity: worst(m), alerts: sortAlerts(m.alerts) };
  if (m.about === "test") return { type: "test", title: m.title, link: m.link, detail: m.detail };
  return { type: "report", title: m.title, link: m.link, repository: m.repository, ok: m.ok, detail: m.detail, files: m.files.map((f) => ({ name: f.name, mime: f.mime, bytes: f.bytes })) };
}

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const TONE: Record<Severity, string> = { CRIT: "#c4262e", WARN: "#9a5c00", INFO: "#41506a" };

/** Mail clients keep inline styles and tables, little else. */
export function mailHtml(m: Message): string {
  const cell = "padding:10px 12px;border-bottom:1px solid #dfe3ea;vertical-align:top;";
  let body = "";
  if (m.about === "alerts") {
    let target = "";
    for (const a of sortAlerts(m.alerts)) {
      if (a.target !== target) {
        target = a.target;
        body += `<tr><td colspan="2" style="padding:20px 12px 6px;font-weight:600">${escapeHtml(target)}</td></tr>`;
      }
      const color = a.event === "RESOLVED" ? "#2e7d4f" : TONE[a.severity];
      body += `<tr><td style="${cell}white-space:nowrap;color:${color}">${EVENT_WORDS[a.event]}<br>${escapeHtml(severityText(a))}</td><td style="${cell}">${escapeHtml(a.message)}</td></tr>`;
    }
    body = `<table role="presentation" cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%">${body}</table>`;
  } else body = `<p style="margin:0">${escapeHtml(m.detail).replaceAll("\n", "<br>")}</p>`;
  const link = m.link ? `<p style="margin:24px 0 0"><a href="${escapeHtml(m.link)}" style="color:#2f5fb3">Open in the control center</a></p>` : "";
  const from = "repository" in m ? `<p style="margin:24px 0 0;color:#6c778a;font-size:13px">Repository ${escapeHtml(m.repository)}</p>` : "";
  return `<!doctype html><html><body style="margin:0;background:#f6f7f9;color:#16243b;font:15px/1.5 'IBM Plex Sans',-apple-system,'Segoe UI',sans-serif">
<div style="max-width:680px;margin:0 auto;padding:32px 20px"><div style="background:#fff;border:1px solid #dfe3ea;border-radius:8px;padding:24px">
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;font-weight:600">${escapeHtml(m.title)}</h1>${body}${link}${from}</div></div></body></html>`;
}
