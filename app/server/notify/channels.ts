import { createHash, createHmac } from "node:crypto";
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { createTransport } from "nodemailer";
import { z } from "zod";
import type { ChannelType, ChannelTypeInfo, Severity } from "../../shared/domain.ts";
import { AppError } from "../errors.ts";
import { EVENT_WORDS, mailHtml, payload, plainText, severityText, sortAlerts, worst, type Message } from "./message.ts";

interface ChannelDriver extends ChannelTypeInfo {
  /** The settings that say where the secrets are sent. Changing one asks for the secrets again. */
  destination: readonly string[];
  schema: z.ZodType<Record<string, unknown>>;
  send(config: any, m: Message): Promise<void>;
}

const httpUrl = z.url({ protocol: /^https?$/ });
const addresses = z.array(z.email()).min(1);

/** The channel read the message and will not take it: sending it again would end the same way. */
export class Refused extends Error {}
const REFUSED = new Set([400, 413, 415, 422]);

/** A webhook answer that is not a 2xx is a failed delivery; a redirect is not followed, it would drop the body. */
async function post(url: string, body: string, headers: Record<string, string> = {}): Promise<void> {
  const r = await fetch(url, {
    method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/json", "user-agent": "awrcap-control-center", ...headers },
  }).catch((e: unknown) => {
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : String(e);
    throw new Error(`no connection to ${new URL(url).host}: ${cause}`);
  });
  const text = (await r.text().catch(() => "")).slice(0, 300);
  if (!r.ok) throw new (REFUSED.has(r.status) ? Refused : Error)(`${new URL(url).host} answered ${r.status}${text ? `: ${text}` : ""}`);
}

const slackText = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const SLACK_COLOR: Record<Severity, string> = { CRIT: "#c4262e", WARN: "#e0a23a", INFO: "#6c778a" };

function slackBody(m: Message): unknown {
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } });
  const lines = m.about === "alerts"
    ? sortAlerts(m.alerts).map((a) => `*${slackText(a.target)}*  ${EVENT_WORDS[a.event]}, ${severityText(a).toLowerCase()}\n${slackText(a.message)}`)
    : [slackText(m.detail)];
  const shown = lines.slice(0, 40);
  const tone = worst(m);
  return {
    text: m.title,
    attachments: [{
      color: tone ? SLACK_COLOR[tone] : "#2f5fb3",
      blocks: [
        { type: "header", text: { type: "plain_text", text: m.title.slice(0, 150) } },
        ...shown.map(section),
        ...(lines.length > shown.length ? [section(`and ${lines.length - shown.length} more`)] : []),
        ...(m.link ? [{ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in the control center" }, url: m.link }] }] : []),
      ],
    }],
  };
}

/** Teams takes an Adaptive Card through a Workflows webhook ("When a Teams webhook request is received"). */
function teamsBody(m: Message): unknown {
  const text = (t: string, more: object = {}) => ({ type: "TextBlock", text: t, wrap: true, ...more });
  const rows = m.about === "alerts"
    ? sortAlerts(m.alerts).slice(0, 40).flatMap((a) => [
        text(`${a.target}: ${EVENT_WORDS[a.event]}, ${severityText(a).toLowerCase()}`, { weight: "Bolder", spacing: "Medium", color: a.event === "RESOLVED" ? "Good" : a.severity === "CRIT" ? "Attention" : a.severity === "WARN" ? "Warning" : "Default" }),
        text(a.message, { spacing: "None" }),
      ])
    : [text(m.detail)];
  return {
    type: "message",
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", msteams: { width: "Full" },
        body: [text(m.title, { size: "Medium", weight: "Bolder" }), ...rows],
        actions: m.link ? [{ type: "Action.OpenUrl", title: "Open in the control center", url: m.link }] : [],
      },
    }],
  };
}

/** One incident per alert of one repository. PagerDuty takes 255 characters, a state key can be longer. */
const incidentKey = (connectionId: string, stateKey: string) => `awrcap:${createHash("sha256").update(`${connectionId}|${stateKey}`).digest("hex")}`;
const PAGER_SEVERITY: Record<Severity, string> = { CRIT: "critical", WARN: "warning", INFO: "info" };

const DRIVERS: readonly ChannelDriver[] = [
  {
    type: "email", label: "Email", about: "Alerts as a readable mail, scheduled reports as attachments, through your SMTP relay.", attaches: true, destination: ["host", "port", "security", "user"],
    fields: [
      { name: "to", label: "Recipients", type: "list", required: true, placeholder: "dba-team@example.com" },
      { name: "from", label: "Sender", type: "text", required: true, placeholder: "awrcap@example.com" },
      { name: "host", label: "SMTP server", type: "text", required: true, placeholder: "smtp.example.com" },
      { name: "port", label: "Port", type: "number", required: true, placeholder: "587" },
      { name: "security", label: "Encryption", type: "choice", required: true, choices: ["starttls", "tls", "none"], help: "starttls on 587, tls on 465, none for a relay inside your network" },
      { name: "user", label: "User", type: "text", required: false },
      { name: "password", label: "Password", type: "secret", required: false },
      { name: "attach", label: "Attach report files", type: "flag", required: false },
    ],
    schema: z.object({
      to: addresses, from: z.string().min(3), host: z.string().min(1), port: z.coerce.number().int().min(1).max(65535).default(587),
      security: z.enum(["starttls", "tls", "none"]).default("starttls"), user: z.string().default(""), password: z.string().default(""), attach: z.boolean().default(true),
    }),
    async send(c, m) {
      const transport = createTransport({
        host: c.host, port: c.port, secure: c.security === "tls", requireTLS: c.security === "starttls", ignoreTLS: c.security === "none",
        connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, ...(c.user ? { auth: { user: c.user, pass: c.password } } : {}),
      });
      const tone = worst(m);
      try {
        await transport.sendMail({
          from: c.from, to: c.to, subject: m.title, text: plainText(m), html: mailHtml(m), ...(tone === "CRIT" ? { priority: "high" as const } : {}),
          attachments: c.attach && m.about === "report" ? m.files.map((f) => ({ filename: f.name, path: f.path, contentType: f.mime })) : [],
        });
      } finally {
        transport.close();
      }
    },
  },
  {
    type: "slack", label: "Slack", about: "One message per batch of alerts in a channel, with a button back to the app.", attaches: false, destination: [],
    fields: [{ name: "url", label: "Incoming webhook URL", type: "secret", required: true, placeholder: "https://hooks.slack.com/services/..." }],
    schema: z.object({ url: httpUrl }),
    send: (c, m) => post(c.url, JSON.stringify(slackBody(m))),
  },
  {
    type: "teams", label: "Microsoft Teams", about: "An adaptive card in a channel, through a Workflows webhook.", attaches: false, destination: [],
    fields: [{ name: "url", label: "Workflow webhook URL", type: "secret", required: true, help: "In Teams: Workflows, then \"Post to a channel when a webhook request is received\"" }],
    schema: z.object({ url: httpUrl }),
    send: (c, m) => post(c.url, JSON.stringify(teamsBody(m))),
  },
  {
    type: "pagerduty", label: "PagerDuty", about: "One incident per alert, resolved when the suite resolves the alert.", attaches: false, destination: ["url"],
    fields: [
      { name: "routingKey", label: "Integration key", type: "secret", required: true, help: "Events API v2 key of the service" },
      { name: "url", label: "Events address", type: "text", required: false, placeholder: "https://events.pagerduty.com/v2/enqueue" },
    ],
    schema: z.object({ routingKey: z.string().min(8), url: z.union([z.literal(""), httpUrl]).default("") }),
    async send(c, m) {
      const url = c.url || "https://events.pagerduty.com/v2/enqueue";
      const send = (event: object) => post(url, JSON.stringify({ routing_key: c.routingKey, client: "AWR Capacity Control Center", ...(m.link ? { client_url: m.link } : {}), ...event }));
      if (m.about !== "alerts") {
        // A test, or a report nobody has to get up for: only a failed one pages.
        if (m.about === "report" && m.ok) return;
        const dedup = `awrcap:${m.about}:${m.title}`;
        await send({ event_action: "trigger", dedup_key: dedup, payload: { summary: m.title.slice(0, 1024), source: "control center", severity: "info", custom_details: { detail: m.detail } } });
        if (m.about === "test") await send({ event_action: "resolve", dedup_key: dedup });
        return;
      }
      for (const a of m.alerts) {
        await send({
          event_action: a.event === "RESOLVED" ? "resolve" : "trigger", dedup_key: incidentKey(m.connectionId, a.stateKey),
          payload: { summary: `${a.target}: ${a.message}`.slice(0, 1024), source: a.database, severity: PAGER_SEVERITY[a.severity], component: a.series, class: a.kind, custom_details: { event: a.event, repository: m.repository } },
        });
      }
    },
  },
  {
    type: "webhook", label: "Webhook", about: "The whole message as JSON to any address, signed when you set a secret.", attaches: false, destination: ["url"],
    fields: [
      { name: "url", label: "Address", type: "text", required: true, placeholder: "https://ops.example.com/hooks/awrcap" },
      { name: "secret", label: "Signing secret", type: "secret", required: false, help: "Sent as X-Awrcap-Signature: sha256=HMAC of the timestamp, a dot and the body" },
      { name: "authorization", label: "Authorization header", type: "secret", required: false },
    ],
    schema: z.object({ url: httpUrl, secret: z.string().default(""), authorization: z.string().default("") }),
    send(c, m) {
      const body = JSON.stringify({ version: 1, sentAt: new Date().toISOString(), ...payload(m) });
      const stamp = String(Math.floor(Date.now() / 1000));
      return post(c.url, body, {
        ...(c.secret ? { "x-awrcap-timestamp": stamp, "x-awrcap-signature": `sha256=${createHmac("sha256", c.secret).update(`${stamp}.${body}`).digest("hex")}` } : {}),
        ...(c.authorization ? { authorization: c.authorization } : {}),
      });
    },
  },
  {
    type: "folder", label: "Folder", about: "Report files into a directory of this server: a share, a web root, a Filebeat input. Alerts go there as JSON lines.", attaches: true, destination: [],
    fields: [
      { name: "path", label: "Directory", type: "text", required: true, placeholder: "/srv/reports/capacity" },
      { name: "keep", label: "Files to keep per report", type: "number", required: false, help: "Empty: all of them" },
    ],
    schema: z.object({ path: z.string().refine(isAbsolute, "must be an absolute path"), keep: z.union([z.literal(""), z.null(), z.coerce.number().int().min(1)]).default(null) }),
    async send(c, m) {
      await mkdir(c.path, { recursive: true });
      if (m.about === "alerts") {
        const day = new Date().toISOString().slice(0, 10);
        await writeFile(join(c.path, `awrcap_alerts_${day}.ndjson`), sortAlerts(m.alerts).map((a) => `${JSON.stringify(a)}\n`).join(""), { flag: "a" });
      } else if (m.about === "test") await writeFile(join(c.path, "awrcap_test.txt"), `${plainText(m)}\n`);
      else for (const f of m.files) {
        await copyFile(f.path, join(c.path, f.name));
        if (c.keep) await rotate(c.path, f.name, Number(c.keep));
      }
    },
  },
];

/** The suite names its files <kind>_<scope>_<timestamp>.<ext>: files that differ only in the timestamp are one series. */
const series = (name: string) => name.replace(/_\d+(\.[a-z]+)?$/, "") + extname(name);
async function rotate(dir: string, name: string, keep: number): Promise<void> {
  const same = (await readdir(dir)).filter((f) => f.startsWith("cap_") && series(f) === series(name)).sort();
  for (const old of same.slice(0, -keep)) await rm(join(dir, old));
}

export const channelTypes: ReadonlyMap<ChannelType, ChannelDriver> = new Map(DRIVERS.map((d) => [d.type, d]));
export const channelTypeInfo = (d: ChannelDriver): ChannelTypeInfo => ({ type: d.type, label: d.label, about: d.about, attaches: d.attaches, fields: d.fields });
export const secretFields = (type: ChannelType) => channelTypes.get(type)!.fields.filter((f) => f.type === "secret").map((f) => f.name);

export function parseChannelConfig(type: ChannelType, raw: unknown): Record<string, unknown> {
  const driver = channelTypes.get(type)!;
  const r = driver.schema.safeParse(raw);
  if (r.success) return r.data;
  throw new AppError(422, "bad_channel", r.error.issues.map((i) => `${driver.fields.find((f) => f.name === i.path[0])?.label ?? driver.label}: ${i.message}`).join("\n"));
}

/** The settings after an edit. An empty secret means the stored one, unless it would then go somewhere new; null removes it. */
export function editedConfig(type: ChannelType, have: Record<string, unknown>, raw: Record<string, unknown>): Record<string, unknown> {
  const driver = channelTypes.get(type)!;
  const kept = secretFields(type).filter((k) => raw[k] !== null && !raw[k] && have[k]);
  const next = parseChannelConfig(type, { ...raw, ...Object.fromEntries(secretFields(type).map((k) => [k, kept.includes(k) ? have[k] : raw[k] ?? undefined])) });
  if (kept.length && driver.destination.some((k) => next[k] !== have[k])) {
    const names = driver.fields.filter((f) => kept.includes(f.name)).map((f) => f.label.toLowerCase());
    throw new AppError(422, "secret_needed", `enter the ${names.join(" and the ")} again: a stored secret is not sent to a new address`);
  }
  return next;
}
