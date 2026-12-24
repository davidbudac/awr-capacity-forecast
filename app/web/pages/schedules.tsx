import { useQueries } from "@tanstack/react-query";
import { CalendarPlus, Pencil, Play, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import type { ChannelInfo, JobInfo, ScheduleInfo, TaskKindInfo } from "../../shared/domain.ts";
import { api, query, useAction, useApi } from "../lib/api.ts";
import { dbDate, duration, instant } from "../lib/format.ts";
import { useRepo, useTaskKinds } from "../lib/repo.tsx";
import { describe, fromCalendar, fromCron, toCron, type When } from "../lib/when.ts";
import { Button, Check, cx, Empty, FormDialog, IconButton, Notice, SelectField, SkeletonRows, Status, Switch, TextField, Tip } from "../ui/kit.tsx";
import { PageHead } from "../ui/table.tsx";
import { defaultParams, ParamFields, type ParamValues } from "../ui/run.tsx";
import { WhenField } from "../ui/when.tsx";
import { TASK_STATE } from "./jobs.tsx";

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ZONES: readonly string[] = [...new Set([HERE, "UTC", ...Intl.supportedValuesOf("timeZone")])];

/** The parameters that differ from the defaults, in words. */
export function paramSummary(kind: TaskKindInfo | undefined, params: ParamValues): string {
  if (!kind) return "";
  return kind.params.filter((f) => params[f.name] !== undefined && params[f.name] !== null && params[f.name] !== f.default && params[f.name] !== "")
    .map((f) => { const v = params[f.name]; return f.type === "choice" ? `${f.label.toLowerCase()} ${f.choices.find((c) => c.value === v)?.label.toLowerCase() ?? v}` : f.type === "flag" ? `${v ? "with" : "without"} ${f.label.toLowerCase()}` : f.type === "target" ? String(v) : `${f.label.toLowerCase()} ${v}`; }).join(", ");
}

function ScheduleDialog({ schedule, seed, onClose }: { schedule?: ScheduleInfo | undefined; seed?: string | undefined; onClose(): void }) {
  const { connection, connections, may } = useRepo();
  const kinds = useTaskKinds().filter((k) => k.schedulable && may(k.role));
  const channels = useApi<ChannelInfo[]>(["channels"], "/channels").data ?? [];
  const [kindId, setKindId] = useState(schedule?.kind ?? seed ?? "report.html");
  const kind = kinds.find((k) => k.kind === kindId);
  const [name, setName] = useState(schedule?.name ?? "");
  const [params, setParams] = useState<ParamValues>(schedule?.params ?? {});
  const [when, setWhen] = useState<When>(() => (schedule ? fromCron(schedule.cron) : { every: "week", days: [1], hour: 7, minute: 0 }));
  const [timezone, setTimezone] = useState(schedule?.timezone ?? HERE);
  const [to, setTo] = useState<readonly string[]>(schedule?.channelIds ?? []);
  const [keep, setKeep] = useState(schedule ? String(schedule.keep ?? "") : "30");
  const cron = toCron(when);
  const next = useApi<string[]>(["cron", cron, timezone], cron.trim().length >= 9 ? `/schedule-preview${query({ cron, timezone, n: 3 })}` : null, { retry: false });
  const values = kind ? { ...defaultParams(kind), ...Object.fromEntries(Object.entries(params).filter(([k]) => kind.params.some((f) => f.name === k))) } : {};
  const suggested = kind ? `${kind.title}${values.target ? `, ${values.target}` : ""}` : "";
  const body = { name: name.trim() || suggested, enabled: schedule?.enabled ?? true, cron, timezone, connectionId: schedule?.connectionId ?? connection!.id, kind: kindId, params: values, channelIds: to, keep: keep === "" ? null : Number(keep) };
  const save = useAction(() => (schedule ? api("PUT", `/schedules/${schedule.id}`, body) : api("POST", "/schedules", body)), { quiet: true, refresh: [["schedules"]], done: schedule ? "Schedule saved" : `Scheduled: ${body.name}`, onSuccess: onClose });
  if (!kind) return null;
  const files = kind.group === "report" || kind.group === "export";
  return (
    <FormDialog wide title={schedule ? "Edit schedule" : "New schedule"} submit={schedule ? "Save" : "Schedule it"} busy={save.isPending} error={save.error?.message} disabled={next.isError} onSubmit={() => save.mutate(undefined)} onClose={onClose}
      about={connections.length > 1 ? `On ${connections.find((c) => c.id === body.connectionId)?.name}` : undefined}>
      <div className="pair">
        <SelectField label="What" value={kindId} onValue={(k) => { setKindId(k); }} options={kinds.map((k) => [k.kind, k.title] as const)} help={kind.summary} />
        <TextField label="Name" value={name} onValue={setName} placeholder={suggested} maxLength={100} />
      </div>
      <WhenField value={when} onChange={setWhen} text={toCron} syntax="Cron: minute hour day month weekday, such as 30 6 * * 1-5"
        preview={next.error ? <Notice tone="crit">{next.error.message}</Notice> : <p className="muted small">Next: {next.data?.map((d) => instant(d)).join("; ") ?? "..."}{timezone !== HERE ? " your time" : ""}</p>} />
      <SelectField label="Time zone" value={timezone} onValue={setTimezone} options={ZONES.map((z) => [z, z.replaceAll("_", " ")] as const)} />
      {kind.params.length > 0 && <ParamFields kind={kind} value={values} onChange={setParams} />}
      <div className="field"><span className="label">Send to</span>
        {channels.length === 0 ? <span className="muted small">No channel yet. <Link className="link" href="/integrations">Add e-mail, Slack, Teams or a folder</Link>, or read it here.</span> : (
          <div className="stack">{channels.map((c) => <Check key={c.id} checked={to.includes(c.id)} onChange={(v) => setTo(v ? [...to, c.id] : to.filter((x) => x !== c.id))}>{c.name}{!c.enabled && <span className="muted"> (off)</span>}</Check>)}</div>)}
        <span className="help">{files ? "The report itself where the channel takes files, else a link. A failed run is always told." : "Told when it fails, and when it is done."}</span>
      </div>
      <TextField label="Runs to keep" type="number" min={1} max={1000} value={keep} onValue={setKeep} help="Older runs of this schedule are deleted with their files. Empty: the general retention" />
    </FormDialog>
  );
}

const HOURS = 24;

/** The next 24 hours: what starts when, the app's schedules and the database's own jobs on one axis. */
function Ahead({ schedules, jobs }: { schedules: readonly ScheduleInfo[]; jobs: readonly JobInfo[] }) {
  const { connection, status } = useRepo();
  const [t0] = useState(() => Date.now());
  const shift = status?.dbNow ? t0 - dbDate(status.dbNow).getTime() : 0;
  const on = schedules.filter((s) => s.enabled);
  const active = jobs.filter((j) => j.enabled && j.repeatInterval);
  const plans = useQueries({ queries: on.map((s) => ({ queryKey: ["cron", s.cron, s.timezone, 60], queryFn: () => api<string[]>("GET", `/schedule-preview${query({ cron: s.cron, timezone: s.timezone, n: 60 })}`), staleTime: 300_000 })) });
  const intervals = useQueries({ queries: active.map((j) => ({ queryKey: ["interval", connection?.id, j.repeatInterval, 60], queryFn: () => api<string[]>("GET", `/connections/${connection!.id}/interval-preview${query({ interval: j.repeatInterval, n: 60 })}`), staleTime: 300_000 })) });
  const x = (t: number) => ((t - t0) / (HOURS * 3600_000)) * 100;
  const rows = [
    ...on.map((s, i) => ({ key: s.id, name: s.name, about: describe(fromCron(s.cron)), at: (plans[i]?.data ?? []).map((d) => Date.parse(d)), own: true })),
    ...active.map((j, i) => ({ key: j.jobName, name: j.jobName === "CAP_NIGHTLY_JOB" ? "Nightly run" : j.jobName === "CAP_COLLECT_JOB" ? "Collect" : j.jobName, about: `In the database. ${describe(fromCalendar(j.repeatInterval!))}`, at: (intervals[i]?.data ?? []).map((d) => dbDate(d).getTime() + shift), own: false })),
  ].map((r) => ({ ...r, at: r.at.filter((t) => t >= t0 && x(t) <= 100) })).filter((r) => r.at.length > 0);
  if (rows.length === 0) return null;
  const first = new Date(t0);
  first.setMinutes(0, 0, 0);
  const ticks = Array.from({ length: HOURS + 1 }, (_, i) => first.getTime() + (i + 1) * 3600_000).filter((t) => new Date(t).getHours() % 3 === 0 && x(t) < 99);
  return (
    <section className="panel">
      <div className="head"><h2>The next 24 hours</h2></div>
      <div className="scroll-x"><div className="ahead">
        <div className="scale"><span />{<div>{ticks.map((t) => <span key={t} style={{ insetInlineStart: `${x(t)}%` }}>{new Date(t).getHours() === 0 ? new Date(t).toLocaleDateString("en-GB", { weekday: "short" }) : `${String(new Date(t).getHours()).padStart(2, "0")}:00`}</span>)}</div>}</div>
        {rows.map((r) => (
          <div key={r.key} className="lane"><Tip text={r.about}><span className={cx("truncate", !r.own && "soft")}>{r.name}</span></Tip>
            <div>{ticks.map((t) => <i key={t} className="grid" style={{ insetInlineStart: `${x(t)}%` }} />)}{r.at.map((t) => <Tip key={t} text={instant(new Date(t).toISOString())}><b className={r.own ? "" : "db"} style={{ insetInlineStart: `${x(t)}%` }} /></Tip>)}</div></div>
        ))}
      </div></div>
    </section>
  );
}

export function Schedules() {
  const { connection, connections, status, may } = useRepo();
  const canWrite = may("operator");
  const kinds = useTaskKinds();
  const list = useApi<ScheduleInfo[]>(["schedules"], "/schedules");
  const channels = useApi<ChannelInfo[]>(["channels"], "/channels").data ?? [];
  const jobs = useApi<JobInfo[]>(["c", connection?.id, "jobs"], connection && status?.installed ? `/connections/${connection.id}/jobs` : null).data ?? [];
  const [, go] = useLocation();
  const seed = new URLSearchParams(useSearch()).get("new");
  const [dialog, setDialog] = useState<ScheduleInfo | "new" | null>(null);
  const [gone, setGone] = useState<ScheduleInfo | null>(null);
  useEffect(() => { if (seed && canWrite) setDialog("new"); }, [seed, canWrite]);
  const refresh = [["schedules"], ["tasks"]];
  const toggle = useAction((s: ScheduleInfo) => api("PUT", `/schedules/${s.id}`, { name: s.name, enabled: !s.enabled, cron: s.cron, timezone: s.timezone, connectionId: s.connectionId, kind: s.kind, params: s.params, channelIds: s.channelIds, keep: s.keep }), { refresh, done: (_, s) => `${s.name} is ${s.enabled ? "off" : "on"}` });
  const fire = useAction((s: ScheduleInfo) => api("POST", `/schedules/${s.id}/run`), { refresh, done: (_, s) => `Started: ${s.name}` });
  const remove = useAction((s: ScheduleInfo) => api("DELETE", `/schedules/${s.id}`), { quiet: true, refresh, done: (_, s) => `${s.name} deleted`, onSuccess: () => setGone(null) });
  const add = canWrite && <Button kind="primary" icon={<CalendarPlus />} onClick={() => setDialog("new")}>New schedule</Button>;
  const close = () => { setDialog(null); if (seed) go("/schedules"); };
  const mine = (list.data ?? []).filter((s) => s.connectionId === connection?.id);
  const others = (list.data ?? []).length - mine.length;
  return (
    <div className="page">
      <PageHead title="Schedules" lead="Reports and operations this control center starts by itself. They need it to be running; the database's own jobs do not." actions={mine.length > 0 && add} />
      {list.error && <Notice tone="crit">{list.error.message}</Notice>}
      {list.isPending ? <section className="panel"><SkeletonRows n={4} h={34} /></section> : <>
        {mine.length === 0 ? <section className="panel"><Empty title="Nothing is scheduled" actions={add}>A common first one: the runway briefing, Mondays at 07:00, by e-mail to the team.</Empty></section> : (
          <section className="panel"><ul className="schedules">
            {mine.map((s) => {
              const kind = kinds.find((k) => k.kind === s.kind);
              const more = paramSummary(kind, s.params);
              const to = channels.filter((c) => s.channelIds.includes(c.id)).map((c) => c.name);
              return (
                <li key={s.id}>
                  <Switch checked={s.enabled} disabled={!canWrite || toggle.isPending} label={`${s.name} on or off`} onChange={() => toggle.mutate(s)} />
                  <div className="grow"><h3>{s.name}</h3><p className="soft small">{kind && kind.title !== s.name ? kind.title : ""}{kind && kind.title !== s.name && more ? ", " : ""}{more}{to.length ? `${more || (kind && kind.title !== s.name) ? ". " : ""}Goes to ${to.join(", ")}` : ""}</p></div>
                  <div className="cell"><span>{describe(fromCron(s.cron))}</span><span className="muted small">{!s.enabled ? "Off" : s.nextRunAt ? `Next in ${duration((Date.parse(s.nextRunAt) - Date.now()) / 1000)}` : "Never again"}{s.timezone !== HERE ? `, ${s.timezone.replaceAll("_", " ")} time` : ""}</span></div>
                  <div className="cell">{s.lastTask ? <Link href={`/tasks/${s.lastTask.id}`} className="hover"><Status tone={TASK_STATE[s.lastTask.state].tone}>{TASK_STATE[s.lastTask.state].name}</Status></Link> : <span className="muted">Has not run</span>}<span className="muted small">{s.lastTask ? instant(s.lastTask.endedAt) : ""}</span></div>
                  {canWrite && <div className="row"><IconButton small label="Run now, deliveries included" onClick={() => fire.mutate(s)}><Play /></IconButton><IconButton small label="Edit" onClick={() => setDialog(s)}><Pencil /></IconButton><IconButton small label="Delete" onClick={() => setGone(s)}><Trash2 /></IconButton></div>}
                </li>
              );
            })}
          </ul></section>
        )}
        <Ahead schedules={mine} jobs={jobs} />
        {others > 0 && <p className="muted small">{others} more on {connections.length > 2 ? "other repositories" : connections.find((c) => c.id !== connection?.id)?.name}.</p>}
      </>}
      {dialog && <ScheduleDialog schedule={dialog === "new" ? undefined : dialog} seed={seed ?? undefined} onClose={close} />}
      {gone && <FormDialog danger title={`Delete ${gone.name}`} about="Reports it wrote stay in the history." submit="Delete" busy={remove.isPending} error={remove.error?.message} onSubmit={() => remove.mutate(gone)} onClose={() => setGone(null)} />}
    </div>
  );
}
