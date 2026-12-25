import { CalendarPlus, Pencil, Play, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import type { ChannelInfo, JobInfo, ScheduleInfo, TaskKindInfo } from "../../shared/domain.ts";
import { useChannels, useControls, useJobs } from "../board/state.ts";
import { taskInk } from "../board/ink.ts";
import { Tape, usePlans, type Lane } from "../board/tape.tsx";
import { api, query, useAction, useApi } from "../lib/api.ts";
import { duration, instant } from "../lib/format.ts";
import { useNow, useRepo, useTaskKinds, useTasks } from "../lib/repo.tsx";
import { describe, fromCalendar, fromCron, toCron, type When } from "../lib/when.ts";
import { Button, Check, Dot, Empty, FormDialog, IconButton, Notice, Segmented, SelectField, SkeletonRows, Switch, TextField, Tip } from "../ui/kit.tsx";
import { PageHead } from "../ui/table.tsx";
import { defaultParams, ParamFields, type ParamValues } from "../ui/run.tsx";
import { WhenField } from "../ui/when.tsx";
import { jobName, TASK_STATE } from "../lib/words.ts";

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

const SPAN = { day: { name: "A day", back: 6 * 3600_000, on: 24 * 3600_000 }, week: { name: "A week", back: 86_400_000, on: 7 * 86_400_000 } } as const;

/** Every schedule on one strip: its switch and name, what it did, when it comes next, and what can be done to it. */
function Strip({ schedules, jobs, onEdit, onRemove }: { schedules: readonly ScheduleInfo[]; jobs: readonly JobInfo[]; onEdit(s: ScheduleInfo): void; onRemove(s: ScheduleInfo): void }) {
  const { may } = useRepo();
  const canWrite = may("operator");
  const now = useNow(30_000);
  const [span, setSpan] = useState<keyof typeof SPAN>("day");
  const kinds = useTaskKinds();
  const channels = useChannels();
  const c = useControls();
  const plans = usePlans(jobs, schedules, 200);
  const ran = useTasks({ limit: 200 }).data ?? [];
  const fire = useAction((s: ScheduleInfo) => api("POST", `/schedules/${s.id}/run`), { refresh: [["schedules"], ["tasks"]], done: (_, s) => `Started: ${s.name}` });
  const { back, on } = SPAN[span];
  const own = schedules.map((s): Lane => {
    const kind = kinds.find((k) => k.kind === s.kind);
    const is = c.now.schedule(s.id, s.enabled);
    const to = channels.filter((ch) => s.channelIds.includes(ch.id)).map((ch) => ch.name);
    const what = [kind && kind.title !== s.name ? kind.title : "", paramSummary(kind, s.params)].filter(Boolean).join(", ");
    return {
      id: s.id, past: ran.filter((t) => t.scheduleId === s.id && t.state !== "queued").map(taskInk), plan: is ? (plans.schedule.get(s.id) ?? []).map((at) => ({ at, text: s.name })) : [],
      name: <><Switch checked={is} disabled={!canWrite} label={`${s.name} on or off`} onChange={(v) => c.schedule.mutate({ s, enabled: v })} /><span className="grow"><b>{s.name}</b><span>{describe(fromCron(s.cron))}{s.timezone !== HERE ? `, ${s.timezone.replaceAll("_", " ")} time` : ""}</span>{(what || to.length > 0) && <span className="muted">{what}{to.length ? `${what ? ". " : ""}Goes to ${to.join(", ")}` : ""}</span>}</span></>,
      after: <>{s.lastTask && <Tip text={`Last run: ${TASK_STATE[s.lastTask.state].name.toLowerCase()}, ${instant(s.lastTask.endedAt)}`}><Link href={`/tasks/${s.lastTask.id}`} aria-label="The last run"><Dot tone={TASK_STATE[s.lastTask.state].tone} /></Link></Tip>}
        {canWrite && <><IconButton small label="Run now, deliveries included" busy={fire.isPending && fire.variables.id === s.id} onClick={() => fire.mutate(s)}><Play /></IconButton><IconButton small label="Edit" onClick={() => onEdit(s)}><Pencil /></IconButton><IconButton small label="Delete" onClick={() => onRemove(s)}><Trash2 /></IconButton></>}</>,
    };
  });
  const db = jobs.filter((j) => j.enabled && j.repeatInterval).map((j): Lane => ({
    id: j.jobName, past: [], plan: (plans.job.get(j.jobName) ?? []).map((at) => ({ at, text: jobName(j.jobName) })), after: <Link className="link small" href="/jobs">Jobs</Link>,
    name: <span className="grow in-db"><b>{jobName(j.jobName)}</b><span>{describe(fromCalendar(j.repeatInterval!))}, inside the database</span></span>,
  }));
  return (
    <section className="tape">
      <div className="top"><h2>What starts when</h2><Segmented label="Range" value={span} onChange={setSpan} options={[["day", SPAN.day.name], ["week", SPAN.week.name]]} /></div>
      <Tape rich label="Schedules over time" lanes={[...own, ...db]} from={now - back} to={now + on} now={now} />
    </section>
  );
}

export function Schedules() {
  const { connection, connections, may } = useRepo();
  const canWrite = may("operator");
  const list = useApi<ScheduleInfo[]>(["schedules"], "/schedules");
  const jobs = useJobs().data ?? [];
  const [, go] = useLocation();
  const seed = new URLSearchParams(useSearch()).get("new");
  const [dialog, setDialog] = useState<ScheduleInfo | "new" | null>(null);
  const [gone, setGone] = useState<ScheduleInfo | null>(null);
  useEffect(() => { if (seed && canWrite) setDialog("new"); }, [seed, canWrite]);
  const refresh = [["schedules"], ["tasks"]];
  const remove = useAction((s: ScheduleInfo) => api("DELETE", `/schedules/${s.id}`), { quiet: true, refresh, done: (_, s) => `${s.name} deleted`, onSuccess: () => setGone(null) });
  const add = canWrite && <Button kind="primary" icon={<CalendarPlus />} onClick={() => setDialog("new")}>New schedule</Button>;
  const close = () => { setDialog(null); if (seed) go("/schedules"); };
  const mine = (list.data ?? []).filter((s) => s.connectionId === connection?.id);
  const others = (list.data ?? []).length - mine.length;
  const soonest = mine.filter((x) => x.enabled && x.nextRunAt).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))[0];
  return (
    <div className="page">
      <PageHead title={soonest ? `${soonest.name} starts in ${duration((Date.parse(soonest.nextRunAt!) - Date.now()) / 1000)}` : "Schedules"} lead="Reports and operations this control center starts by itself. They need it to be running; the database's own jobs do not." actions={mine.length > 0 && add} />
      {list.error && <Notice tone="crit">{list.error.message}</Notice>}
      {list.isPending ? <section className="panel"><SkeletonRows n={4} h={34} /></section> : <>
        {mine.length === 0 ? <section className="panel"><Empty title="Nothing is scheduled" actions={add}>A common first one: the runway briefing, Mondays at 07:00, by e-mail to the team.</Empty></section> : <Strip schedules={mine} jobs={jobs} onEdit={setDialog} onRemove={setGone} />}
        {others > 0 && <p className="muted small">{others} more on {connections.length > 2 ? "other repositories" : connections.find((c) => c.id !== connection?.id)?.name}.</p>}
      </>}
      {dialog && <ScheduleDialog schedule={dialog === "new" ? undefined : dialog} seed={seed ?? undefined} onClose={close} />}
      {gone && <FormDialog danger title={`Delete ${gone.name}`} about="Reports it wrote stay in the history." submit="Delete" busy={remove.isPending} error={remove.error?.message} onSubmit={() => remove.mutate(gone)} onClose={() => setGone(null)} />}
    </div>
  );
}
