import { BellRing, FolderOpen, Hash, Mail, MessagesSquare, Pencil, Plus, Send, Siren, Trash2, Webhook } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import { ALERT_EVENTS, SEVERITIES, type AlertEventType, type AlertRuleInfo, type ChannelInfo, type ChannelType, type ChannelTypeInfo, type DeliveryInfo, type Severity } from "../../shared/domain.ts";
import { api, useAction, useApi } from "../lib/api.ts";
import { copy } from "../lib/copy.ts";
import { instant, instantAgo, plural } from "../lib/format.ts";
import { useRepo, useRows } from "../lib/repo.tsx";
import { ALERT_KIND, EVENT } from "../lib/words.ts";
import { Button, Check, cx, Dialog, Empty, Field, FormDialog, IconButton, Notice, Panel, SEVERITY_NAME, SelectField, SkeletonRows, Status, Switch, TextField } from "../ui/kit.tsx";
import { DataTable, PageHead, Tabs } from "../ui/table.tsx";

const ICON: Record<ChannelType, ReactNode> = { email: <Mail />, slack: <Hash />, teams: <MessagesSquare />, pagerduty: <Siren />, webhook: <Webhook />, folder: <FolderOpen /> };

const useTypes = () => useApi<ChannelTypeInfo[]>(["channel-types"], "/channel-types", { staleTime: Infinity }).data ?? [];
const useChannels = () => useApi<ChannelInfo[]>(["channels"], "/channels");

// ---- channels ---------------------------------------------------------------

function ChannelDialog({ type, channel, onClose }: { type: ChannelTypeInfo; channel?: ChannelInfo | undefined; onClose(): void }) {
  const [name, setName] = useState(channel?.name ?? type.label);
  const [config, setConfig] = useState<Record<string, unknown>>(() => Object.fromEntries(type.fields.map((f) => [f.name, channel?.config[f.name] ?? (f.type === "flag" ? true : f.type === "choice" ? f.choices?.[0] : f.type === "number" && f.required ? f.placeholder : f.type === "list" ? [] : "")])));
  const body = { name: name.trim(), enabled: channel?.enabled ?? true, config: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, type.fields.find((f) => f.name === k)?.type === "list" && typeof v === "string" ? v.split(/[\s,;]+/).filter(Boolean) : v])) };
  const save = useAction(() => (channel ? api("PUT", `/channels/${channel.id}`, body) : api("POST", "/channels", { ...body, type: type.type })), { quiet: true, refresh: [["channels"]], done: channel ? "Channel saved" : `${body.name} added. Send a test to prove it.`, onSuccess: onClose });
  const set = (k: string, v: unknown) => setConfig({ ...config, [k]: v });
  return (
    <FormDialog title={channel ? `Edit ${channel.name}` : `${type.label} channel`} about={type.about} submit={channel ? "Save" : "Add channel"} busy={save.isPending} error={save.error?.message} disabled={name.trim() === ""} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      <TextField label="Name" value={name} onValue={setName} required maxLength={80} help="How schedules and rules call it" />
      {type.fields.map((f) => {
        const v = config[f.name];
        const stored = channel?.secretsSet.includes(f.name);
        const kept = stored && v !== null;
        const help = f.help ?? (f.type === "list" ? "Separate several with commas" : undefined);
        if (f.type === "flag") return <Check key={f.name} checked={v === true} onChange={(x) => set(f.name, x)} help={f.help}>{f.label}</Check>;
        if (f.type === "choice") return <SelectField key={f.name} label={f.label} value={String(v)} onValue={(x) => set(f.name, x)} options={(f.choices ?? []).map((c) => [c, c === "starttls" ? "STARTTLS" : c === "tls" ? "TLS" : c === "none" ? "None" : c] as const)} help={f.help} />;
        return <TextField key={f.name} label={f.label} type={f.type === "secret" ? "password" : f.type === "number" ? "number" : "text"} autoComplete={f.type === "secret" ? "new-password" : "off"} value={Array.isArray(v) ? v.join(", ") : String(v ?? "")} required={f.required && !kept} placeholder={kept ? "Unchanged" : f.placeholder} onValue={(x) => set(f.name, x)} help={stored && !f.required ? <>{help ? `${help}. ` : ""}{kept ? "One is stored." : "Removed when you save."} <button type="button" className="link" onClick={() => set(f.name, kept ? null : "")}>{kept ? "Remove it" : "Keep it"}</button></> : help} />;
      })}
    </FormDialog>
  );
}

function Channels() {
  const types = useTypes();
  const list = useChannels();
  const { may } = useRepo();
  const admin = may("admin");
  const [dialog, setDialog] = useState<{ type: ChannelTypeInfo; channel?: ChannelInfo } | null>(null);
  const [gone, setGone] = useState<ChannelInfo | null>(null);
  const refresh = [["channels"], ["deliveries"]];
  const test = useAction((c: ChannelInfo) => api("POST", `/channels/${c.id}/test`), { refresh, done: (_, c) => `${c.name} took the test message` });
  const toggle = useAction((c: ChannelInfo) => api("PUT", `/channels/${c.id}`, { name: c.name, enabled: !c.enabled, config: c.config }), { refresh });
  const remove = useAction((c: ChannelInfo) => api("DELETE", `/channels/${c.id}`), { quiet: true, refresh, done: (_, c) => `${c.name} removed`, onSuccess: () => setGone(null) });
  const channels = list.data ?? [];
  return (
    <>
      {list.isPending ? <section className="panel"><SkeletonRows n={3} h={30} /></section> : channels.length > 0 && (
        <section className="panel"><ul className="lines">
          {channels.map((c) => {
            const type = types.find((t) => t.type === c.type);
            const where = c.type === "email" ? (c.config.to as string[] | undefined)?.join(", ") : c.type === "folder" ? String(c.config.path) : c.type === "webhook" ? String(c.config.url) : type?.label;
            return (
              <li key={c.id}>
                {admin && <Switch checked={c.enabled} onChange={() => toggle.mutate(c)} label={`${c.name} on or off`} disabled={toggle.isPending} />}
                <span className="glyph">{ICON[c.type]}</span>
                <div className="grow"><h3>{c.name}</h3><p className="soft small truncate">{where}</p></div>
                <div className="cell">{!c.enabled ? <Status tone="off">Off</Status> : c.lastError ? <Status tone="crit">{c.waiting ? `${plural(c.waiting, "message")} waiting` : "Last delivery failed"}</Status> : c.lastOkAt ? <Status tone="ok">Delivered {instantAgo(c.lastOkAt)}</Status> : <Status tone="off">Nothing sent yet</Status>}{c.lastError && c.enabled && <span className="t-crit small clamp" title={c.lastError}>{c.lastError}</span>}</div>
                {admin && <div className="row"><Button small icon={<Send />} busy={test.isPending && test.variables?.id === c.id} onClick={() => test.mutate(c)}>Send a test</Button>{type && <IconButton small label="Edit" onClick={() => setDialog({ type, channel: c })}><Pencil /></IconButton>}<IconButton small label="Remove" onClick={() => setGone(c)}><Trash2 /></IconButton></div>}
              </li>
            );
          })}
        </ul></section>
      )}
      {admin ? (
        <section className="stack" style={{ gap: 12 }}>
          <h2>{channels.length ? "Add another" : "Where should messages go?"}</h2>
          <ul className="choices">{types.map((t) => <li key={t.type}><button onClick={() => setDialog({ type: t })}><span className="glyph">{ICON[t.type]}</span><span><span className="strong">{t.label}</span><span className="soft small">{t.about}</span></span></button></li>)}</ul>
        </section>
      ) : channels.length === 0 && !list.isPending && <section className="panel"><Empty title="No channel yet">An administrator adds e-mail, Slack, Teams, PagerDuty, a webhook or a folder here.</Empty></section>}
      {dialog && <ChannelDialog type={dialog.type} channel={dialog.channel} onClose={() => setDialog(null)} />}
      {gone && <FormDialog danger title={`Remove ${gone.name}`} submit="Remove" busy={remove.isPending} error={remove.error?.message} onSubmit={() => remove.mutate(gone)} onClose={() => setGone(null)} />}
    </>
  );
}

// ---- alert rules ------------------------------------------------------------

function RuleDialog({ rule, onClose }: { rule?: AlertRuleInfo | undefined; onClose(): void }) {
  const { connections } = useRepo();
  const channels = useChannels().data ?? [];
  const { rows: containers } = useRows("containers", {}, { allDatabases: true, optional: true });
  const targets = [...new Set([...containers.map((c) => c.target_name), ...(rule?.targets ?? [])])].sort();
  const [r, setR] = useState({
    name: rule?.name ?? "", connectionId: rule?.connectionId ?? null, minSeverity: rule?.minSeverity ?? ("WARN" as Severity), events: rule?.events ?? (["NEW", "ESCALATED", "REOPENED", "RECURRED"] as AlertEventType[]),
    kinds: rule?.kinds ?? [], targets: rule?.targets ?? [], includeAcked: rule?.includeAcked ?? false, channelIds: rule?.channelIds ?? (channels.length === 1 ? [channels[0]!.id] : []),
  });
  const flip = <T,>(list: readonly T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  const name = r.name.trim() || `${SEVERITY_NAME[r.minSeverity]}${r.minSeverity === "CRIT" ? "" : " and worse"} to ${channels.filter((c) => r.channelIds.includes(c.id)).map((c) => c.name).join(", ") || "..."}`;
  const save = useAction(() => api(rule ? "PUT" : "POST", rule ? `/alert-rules/${rule.id}` : "/alert-rules", { ...r, name: name.slice(0, 80), enabled: rule?.enabled ?? true }), { quiet: true, refresh: [["alert-rules"]], done: "Rule saved", onSuccess: onClose });
  return (
    <FormDialog wide title={rule ? "Edit rule" : "New alert rule"} submit={rule ? "Save" : "Add rule"} busy={save.isPending} error={save.error?.message} disabled={r.channelIds.length === 0 || r.events.length === 0} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      <div className="pair">
        <SelectField label="From" value={r.minSeverity} onValue={(v) => setR({ ...r, minSeverity: v as Severity })} options={SEVERITIES.map((s) => [s, s === "CRIT" ? "Critical only" : s === "WARN" ? "Warnings and critical" : "Everything"] as const)} />
        <SelectField label="Repository" value={r.connectionId ?? ""} onValue={(v) => setR({ ...r, connectionId: v || null })} options={[["", "Every repository"], ...connections.map((c) => [c.id, c.name] as const)]} />
      </div>
      <Field label="When an alert">{() => <div className="chips">{ALERT_EVENTS.map((e) => <Check key={e} checked={r.events.includes(e)} onChange={(v) => setR({ ...r, events: flip(r.events, e, v) })}>{EVENT[e]!.name}</Check>)}</div>}</Field>
      <Field label="Send to">{() => <div className="chips">{channels.map((c) => <Check key={c.id} checked={r.channelIds.includes(c.id)} onChange={(v) => setR({ ...r, channelIds: flip(r.channelIds, c.id, v) })}>{c.name}</Check>)}</div>}</Field>
      <details className="more"><summary>Narrow it down{r.kinds.length + r.targets.length > 0 ? ` (${r.kinds.length + r.targets.length})` : ""}</summary>
        <div className="fields">
          <Field label="Only these kinds" help="None ticked: every kind">{() => <div className="chips three">{Object.entries(ALERT_KIND).map(([k, label]) => <Check key={k} checked={r.kinds.includes(k)} onChange={(v) => setR({ ...r, kinds: flip(r.kinds, k, v) })}>{label}</Check>)}</div>}</Field>
          {targets.length > 0 && <Field label="Only these databases" help="None ticked: every database">{() => <div className="chips three">{targets.map((t) => <Check key={t} checked={r.targets.includes(t)} onChange={(v) => setR({ ...r, targets: flip(r.targets, t, v) })}>{t}</Check>)}</div>}</Field>}
          <Check checked={r.includeAcked} onChange={(v) => setR({ ...r, includeAcked: v })}>Tell about acknowledged alerts too</Check>
        </div>
      </details>
      <TextField label="Name" value={r.name} placeholder={name} onValue={(v) => setR({ ...r, name: v })} maxLength={80} />
    </FormDialog>
  );
}

function Rules() {
  const { may, connections } = useRepo();
  const admin = may("admin");
  const list = useApi<AlertRuleInfo[]>(["alert-rules"], "/alert-rules");
  const channels = useChannels();
  const [, go] = useLocation();
  const [dialog, setDialog] = useState<AlertRuleInfo | "new" | null>(null);
  const refresh = [["alert-rules"]];
  const toggle = useAction((r: AlertRuleInfo) => api("PUT", `/alert-rules/${r.id}`, { ...r, enabled: !r.enabled }), { refresh });
  const remove = useAction((r: AlertRuleInfo) => api("DELETE", `/alert-rules/${r.id}`), { refresh, done: (_, r) => `Rule removed: ${r.name}` });
  if (list.isPending || channels.isPending) return <section className="panel"><SkeletonRows n={3} h={30} /></section>;
  if (channels.data?.length === 0) return <section className="panel"><Empty title="A rule needs a channel" actions={admin && <Button kind="primary" onClick={() => go("/integrations")}>Add a channel</Button>}>A rule says which alerts go to which channel.</Empty></section>;
  const add = admin && <Button kind="primary" icon={<Plus />} onClick={() => setDialog("new")}>New rule</Button>;
  return (
    <>
      {list.data?.length === 0 ? <section className="panel"><Empty title="Alerts are only shown here" actions={add}>With a rule, a new or worse alert is sent within seconds of the refresh that found it. One message per rule and refresh, however many alerts it holds.</Empty></section> : (
        <Panel flush title="Rules" actions={add}><ul className="lines">
          {list.data?.map((r) => (
            <li key={r.id}>
              {admin && <Switch checked={r.enabled} onChange={() => toggle.mutate(r)} label={`${r.name} on or off`} />}
              <div className="grow"><h3>{r.name}</h3>
                <p className="soft small">{r.minSeverity === "CRIT" ? "Critical alerts" : r.minSeverity === "WARN" ? "Warnings and critical alerts" : "Every alert"}{r.kinds.length ? ` about ${r.kinds.map((k) => ALERT_KIND[k as keyof typeof ALERT_KIND]?.toLowerCase() ?? k).join(", ")}` : ""}{r.targets.length ? ` on ${r.targets.join(", ")}` : ""}{r.connectionId ? ` in ${connections.find((c) => c.id === r.connectionId)?.name}` : ""}, when {r.events.map((e) => EVENT[e]!.name.toLowerCase()).join(", ")}{r.includeAcked ? ", acknowledged ones too" : ""}</p></div>
              <span className="row wrap">{r.channelIds.map((c) => { const ch = channels.data?.find((x) => x.id === c); return ch && <span key={c} className={cx("tag", !ch.enabled && "off")}>{ch.name}</span>; })}</span>
              {admin && <div className="row"><IconButton small label="Edit" onClick={() => setDialog(r)}><Pencil /></IconButton><IconButton small label="Remove" onClick={() => remove.mutate(r)}><Trash2 /></IconButton></div>}
            </li>
          ))}
        </ul></Panel>
      )}
      {dialog && <RuleDialog rule={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

// ---- what was sent ------------------------------------------------------------

function Deliveries() {
  const list = useApi<DeliveryInfo[]>(["deliveries"], "/deliveries?limit=300", { refetchInterval: 30_000 });
  const OUTCOME = { delivered: ["ok", "Delivered"], retrying: ["warn", "First try failed"], failed: ["crit", "Not delivered"] } as const;
  const SOURCE = { rule: "Alert rule", schedule: "Schedule", test: "Test" };
  return (
    <section className="panel">
      {list.isPending ? <SkeletonRows /> : <DataTable rows={list.data ?? []} page={50} rowKey={(d) => String(d.id)} empty={<Empty title="Nothing was sent yet">Test messages, alerts and scheduled reports are listed here with their outcome.</Empty>} cols={[
        { id: "at", head: "Sent", className: "nowrap", cell: (d) => <span title={instant(d.at)}>{instantAgo(d.at)}</span> },
        { id: "ok", head: "Outcome", cell: (d) => { const [tone, text] = OUTCOME[d.outcome]; return <Status tone={tone}>{text}</Status>; } },
        { id: "ch", head: "Channel", className: "name", cell: (d) => d.channelName },
        { id: "src", head: "Because of", className: "soft", cell: (d) => `${SOURCE[d.source]}${d.source === "test" ? "" : `, ${d.sourceName}`}` },
        { id: "sum", head: "What", cell: (d) => <><span>{d.summary}</span>{d.error && <span className={cx("small", d.outcome === "failed" ? "t-crit" : "soft")} style={{ display: "block" }}>{d.error}</span>}</> },
      ]} />}
    </section>
  );
}

// ---- pull side ------------------------------------------------------------------

function Sample({ children }: { children: string }) {
  return <div className="sample"><pre>{children}</pre><Button small kind="quiet" onClick={() => copy(children)}>Copy</Button></div>;
}

interface OpenApi { paths: Record<string, Record<string, { summary: string; tags?: string[]; parameters?: { name: string; in: string }[]; "x-role"?: string }>> }

function ApiReference({ onClose }: { onClose(): void }) {
  const { data } = useApi<OpenApi>(["openapi"], "/openapi.json", { staleTime: Infinity });
  const [q, setQ] = useState("");
  const all = Object.entries(data?.paths ?? {}).flatMap(([path, ops]) => Object.entries(ops).map(([method, op]) => ({ path, method, op, tag: op.tags?.[0] ?? "Other" })));
  const hits = all.filter((r) => `${r.method} ${r.path} ${r.op.summary}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog wide title="API reference" about={<>Every page here uses it. The description for tools is <a className="link" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">openapi.json</a>.</>} onClose={onClose}>
      <div className="body fields">
        <TextField label="Find" value={q} onValue={setQ} placeholder="alerts, tasks, targets" />
        {!data && <SkeletonRows n={8} />}
        {[...new Set(hits.map((r) => r.tag))].map((tag) => <section key={tag} className="stack"><h3>{tag}</h3><ul className="ops">{hits.filter((r) => r.tag === tag).map((r) => <li key={r.method + r.path}><code className={r.method}>{r.method.toUpperCase()}</code><code>{r.path}</code><span className="soft small">{r.op.summary}</span></li>)}</ul></section>)}
      </div>
    </Dialog>
  );
}

function Feeds() {
  const { connection, connections, may } = useRepo();
  const { data: about } = useApi<{ publicUrl: string | null }>(["about"], "/about", { staleTime: Infinity });
  const base = about?.publicUrl ?? location.origin;
  const host = new URL(base).host;
  const [ref, setRef] = useState(false);
  const token = may("admin") ? <Link className="link" href="/settings/tokens">Create a token</Link> : "Ask an administrator for a token";
  return (
    <div className="feeds">
      <Panel title="Prometheus" about="Days left, use, open alerts, job and target health as gauges">
        <p>Scrape <code>/metrics</code>. {token} with the viewer role. A Grafana panel or an Alertmanager rule can then use the same forecasts.</p>
        <Sample>{`- job_name: awrcap\n  scrape_interval: 5m\n  scheme: ${base.startsWith("https") ? "https" : "http"}\n  authorization:\n    credentials: awrcap_...\n  static_configs:\n    - targets: ["${host}"]`}</Sample>
      </Panel>
      <Panel title="Calendar" about="The day each tablespace and disk fills, in anyone's calendar">
        <p>Subscribe to it in Outlook, Google Calendar or Apple Calendar. The token goes into the address, so use one for this only.</p>
        <Sample>{`${base}/calendar.ics?days=90&token=awrcap_...`}</Sample>
      </Panel>
      <Panel title="HTTP API" about="Everything these pages show and do" actions={<Button small onClick={() => setRef(true)}>API reference</Button>}>
        <p>Rows as JSON, CSV or one JSON document per line; tasks to start and follow; alerts to acknowledge.</p>
        <Sample>{`curl -H "Authorization: Bearer awrcap_..." \\\n  "${base}/api/v1/connections/${connection?.id ?? "..."}/data/tablespaces?format=csv"`}</Sample>
        <Sample>{`curl -X POST -H "Authorization: Bearer awrcap_..." -H "content-type: application/json" \\\n  -d '{"connectionId":"${connection?.id ?? "..."}","kind":"report.html"}' \\\n  ${base}/api/v1/tasks`}</Sample>
      </Panel>
      <Panel title="Elastic, Grafana and APEX" about="The dashboards that ship with the suite">
        <p>Schedule the <Link className="link" href="/schedules?new=export.elastic">Elastic export</Link> into a folder Filebeat reads, and the four Kibana boards stay current without cron on the database host. The Grafana boards and the APEX application read the repository themselves; nothing here has to run for them.</p>
      </Panel>
      {connections.length > 1 && <p className="muted small">The samples use {connection?.name}.</p>}
      {ref && <ApiReference onClose={() => setRef(false)} />}
    </div>
  );
}

export function Integrations() {
  const { tab = "channels" } = useParams<{ tab?: string }>();
  const deliveries = useApi<DeliveryInfo[]>(["deliveries"], "/deliveries?limit=300").data ?? [];
  const failed = deliveries.filter((d) => d.outcome === "failed" && d.source !== "test" && Date.now() - Date.parse(d.at) < 86_400_000).length;
  return (
    <div className="page">
      <PageHead title="Integrations" lead="Alerts and reports go out through channels. Other tools read the same numbers through the feeds." />
      <Tabs label="Integrations" at={tab} base="/integrations" tabs={[["channels", "Channels"], ["rules", "Alert rules"], ["deliveries", "Deliveries", failed || undefined], ["feeds", "Feeds and API"]]} />
      {failed > 0 && tab !== "deliveries" && <Notice tone="crit" action={<Link className="btn small" href="/integrations/deliveries"><BellRing />See them</Link>}>{failed === 1 ? "One message" : `${failed} messages`} never arrived in the last day.</Notice>}
      {tab === "rules" ? <Rules /> : tab === "deliveries" ? <Deliveries /> : tab === "feeds" ? <Feeds /> : <Channels />}
    </div>
  );
}
