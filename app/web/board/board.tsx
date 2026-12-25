import { Bell, CalendarClock, CircleStop, FileText, Play, Plus, Send } from "lucide-react";
import { Fragment, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Link } from "wouter";
import { useWidth } from "../charts/size.ts";
import { api, useAction } from "../lib/api.ts";
import { ago, duration, instant, num, plural } from "../lib/format.ts";
import { useRepo, useRows, useTaskKinds } from "../lib/repo.tsx";
import { alertPath, kindRank } from "../lib/words.ts";
import { describe, fromCron } from "../lib/when.ts";
import { IntervalDialog } from "../pages/jobs.tsx";
import { Button, cx, Dot, Menu, MenuItem, Notice, Pop, severityTone, Status, Switch } from "../ui/kit.tsx";
import { elbow, MOST_OUTLETS, MOST_SOURCES, planOf, WIDE_ENOUGH, type Plan } from "./layout.ts";
import type { Board, Driver, Flow, Outlet, Source, Stage, StageId } from "./model.ts";
import { useControls, useRuns, type Controls } from "./state.ts";

const CHANNEL: Record<Outlet["channel"]["type"], string> = { email: "E-mail", slack: "Slack", teams: "Teams", pagerduty: "PagerDuty", webhook: "Webhook", folder: "Folder" };
const at = (x: number, y: number, more: CSSProperties = {}): CSSProperties => ({ insetInlineStart: x, insetBlockStart: y, ...more });
const clock = (t: number | null) => (t === null ? "–" : instant(new Date(t).toISOString()));

function Facts({ rows }: { rows: readonly (readonly [string, ReactNode] | false | null)[] }) {
  return <dl className="facts">{rows.filter((r) => r !== false && r !== null).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

// ---- what a click on a thing opens ------------------------------------------

/** A trigger with its popover. `trigger` is the thing on the board; `body` is only built while it is open. */
function Open({ trigger, title, about, body, foot }: { trigger: ReactElement; title: ReactNode; about?: ReactNode; body(close: () => void): ReactNode; foot?(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <Pop trigger={trigger} title={title} about={about} open={open} onOpenChange={setOpen} foot={open && foot?.(close)}>{open && body(close)}</Pop>;
}

function SourceBody({ s, now }: { s: Source; now: number }) {
  const { connection, canWrite } = useRepo();
  const ping = useAction(() => api<{ error: string | null; expires: string | null; ms: number }>("POST", `/connections/${connection!.id}/targets/${s.name}/ping`), { quiet: true });
  return (
    <>
      <Facts rows={[["Newest data", s.newest === null ? "none" : ago(now - s.newest)], ["Last good collect", s.lastOk === null ? "never" : ago(now - s.lastOk)], s.gaps > 0 && ["Gaps in its history", num(s.gaps)]]} />
      {s.error && !ping.data && <Notice tone="crit">{s.error}</Notice>}
      {ping.error ? <Notice tone="crit">{ping.error.message}</Notice> : ping.data && (ping.data.error ? <Notice tone="crit">{ping.data.error}</Notice> : <Status tone="ok">It answers in {num(ping.data.ms)} ms</Status>)}
      {canWrite && <div><Button small busy={ping.isPending} onClick={() => ping.mutate(undefined)}>Test the link</Button></div>}
    </>
  );
}

function StageBody({ s, board, now }: { s: Stage; board: Board; now: number }) {
  const { status } = useRepo();
  const { rows: alerts } = useRows("alerts", {}, { allDatabases: true, optional: true });
  const { rows: models } = useRows("models", {}, { allDatabases: true, optional: true });
  const runs = useRuns(true);
  switch (s.id) {
    case "collect": {
      const bad = board.sources.filter((x) => x.flow === "fault");
      return <><Facts rows={[["Databases", num(board.sources.length)], ["Last good collect", s.flow === "live" ? "running now" : s.note]]} />{bad.map((b) => <Notice key={b.name} tone="crit">{b.name}: {b.error ?? b.note}</Notice>)}</>;
    }
    case "train": {
      const bad = models.filter((m) => m.status === "FAILED");
      return <><Facts rows={[["Models", num(models.length)], ["Failed", num(bad.length)], ["Last training", s.face === "–" ? "never" : s.flow === "live" ? "running now" : `${s.face === "now" ? "just now" : `${s.face} ago`}`]]} />{bad[0] && <Notice tone="warn">{bad[0].series_key}: {bad[0].last_error}</Notice>}</>;
    }
    case "refresh": {
      const last = runs.find((r) => r.status === "OK");
      return <><Facts rows={[["Shown on every page", status?.lastOkRun ? `run ${status.lastOkRun.runId}` : "nothing yet"], last?.n_fit != null && ["Forecasts", num(last.n_fit)], last?.n_alert != null && ["Alerts", num(last.n_alert)], last?.duration_sec != null && ["The last one took", duration(last.duration_sec)]]} />{s.tone === "crit" && runs[0]?.error_text && <Notice tone="crit">{runs[0].error_text}</Notice>}</>;
    }
    case "report":
      return <Facts rows={[["Last one", s.note], ["Schedules on", `${board.schedules.on} of ${board.schedules.all.length}`], board.schedules.next && ["Next", `${board.schedules.next.name}, in ${duration((Date.parse(board.schedules.next.nextRunAt!) - now) / 1000)}`]]} />;
    case "alerts": {
      const loud = alerts.filter((a) => a.severity !== "INFO").sort((a, b) => a.severity.localeCompare(b.severity) || kindRank(a.kind) - kindRank(b.kind));
      return loud.length === 0 ? <p className="soft">No warning is open.</p> : <ul className="events">{loud.slice(0, 5).map((a) => <li key={a.state_key}><Dot tone={severityTone(a.severity)} /><Link className="hover clamp" href={alertPath(a)}>{a.message}</Link></li>)}</ul>;
    }
  }
}

const RUNS: Partial<Record<StageId, string>> = { collect: "op.collect", train: "model.train_all", refresh: "op.refresh" };
const ABOUT: Record<StageId, string> = {
  collect: "Copies each database's new AWR snapshots into the repository, over a database link.",
  train: "Builds the seasonal models that run beside the regression, one per series.",
  refresh: "Recomputes every forecast, anomaly and alert from what was copied.",
  report: "Files written from the last refresh, by hand or on a schedule.",
  alerts: "What the last refresh found close to a limit or out of the ordinary.",
};
const PAGE: Record<StageId, [string, string]> = { collect: ["/targets", "Targets"], train: ["/models", "Models"], refresh: ["/runway", "Runway"], report: ["/reports", "All reports"], alerts: ["/alerts", "All alerts"] };

/** The one thing to do at a stage: run it, or stop what runs. */
function StageButton({ s, c }: { s: Stage; c: Controls }) {
  const { canWrite } = useRepo();
  const kinds = useTaskKinds();
  if (s.id === "alerts") return <Link className="btn small" href="/alerts" aria-label="Open alerts"><Bell />Open</Link>;
  if (s.id === "report") {
    const reports = kinds.filter((k) => k.group === "report");
    return !canWrite || reports.length === 0 ? null : <Menu align="start" trigger={<Button small icon={<FileText />} busy={c.start.isPending && c.start.variables.kind.startsWith("report.")}>Write</Button>}>{reports.map((k) => <MenuItem key={k.kind} onSelect={() => c.start.mutate({ kind: k.kind })}>{k.title}</MenuItem>)}</Menu>;
  }
  const kind = RUNS[s.id]!;
  if (!canWrite || !kinds.some((k) => k.kind === kind)) return null;
  if (s.task || s.job) return <Button small icon={<CircleStop />} aria-label={`Stop: ${s.title}`} busy={c.stopping} onClick={() => c.stop(s)}>Stop</Button>;
  return <Button small icon={<Play />} aria-label={`Run now: ${s.title}`} disabled={s.queued || s.flow === "live"} busy={c.start.isPending && c.start.variables.kind === kind} onClick={() => c.start.mutate({ kind })}>{s.queued ? "Waiting" : "Run now"}</Button>;
}

function SourcePop({ s, now, c, trigger }: { s: Source; now: number; c: Controls; trigger: ReactElement }) {
  const { canWrite } = useRepo();
  return (
    <Open trigger={trigger} title={s.name} about={s.host} body={() => <SourceBody s={s} now={now} />} foot={(close) => <>
      {canWrite && <Button small icon={<Play />} disabled={!s.enabled || s.flow === "live"} onClick={() => { c.start.mutate({ kind: "op.collect", params: { target: s.name } }); close(); }}>Collect it now</Button>}
      <Link className="btn small quiet" href="/targets">Targets</Link>
    </>} />
  );
}
function StagePop({ s, board, now, c, trigger }: { s: Stage; board: Board; now: number; c: Controls; trigger: ReactElement }) {
  const [href, label] = PAGE[s.id];
  return <Open trigger={trigger} title={s.title} about={ABOUT[s.id]} body={() => <StageBody s={s} board={board} now={now} />} foot={() => <><StageButton s={s} c={c} />{s.task && <Link className="btn small" href={`/tasks/${s.task.id}`}>Follow it</Link>}{s.id !== "alerts" && <Link className="btn small quiet" href={href}>{label}</Link>}</>} />;
}
function DriverPop({ d, now, c, trigger }: { d: Driver; now: number; c: Controls; trigger: ReactElement }) {
  const { canWrite } = useRepo();
  const [edit, setEdit] = useState(false);
  const j = d.job;
  return (
    <>
      <Open trigger={trigger} title={d.name} about={`${d.about}. It runs inside the database, whether or not this control center is up.`}
        body={() => <Facts rows={[["When", d.title], ["Next", d.running ? "running now" : d.next === null ? "switched off" : `${clock(d.next)}, in ${duration(Math.max(0, d.next - now) / 1000)}`], ["Runs so far", j.runCount ? `${num(j.runCount)}${j.failureCount ? `, ${num(j.failureCount)} failed` : ""}` : "none"], j.lastDurationSec !== null && ["The last one took", duration(j.lastDurationSec)]]} />}
        foot={(close) => <>
          {canWrite && (d.running ? <Button small icon={<CircleStop />} busy={c.job.isPending} onClick={() => c.job.mutate({ job: j.jobName, verb: "stop" })}>Stop</Button> : <Button small icon={<Play />} busy={c.job.isPending} onClick={() => { c.job.mutate({ job: j.jobName, verb: "run" }); close(); }}>Run now</Button>)}
          {canWrite && <Button small icon={<CalendarClock />} onClick={() => { close(); setEdit(true); }}>Change time</Button>}
          <Link className="btn small quiet" href="/jobs">Runs</Link>
        </>} />
      {edit && <IntervalDialog job={j} onClose={() => setEdit(false)} />}
    </>
  );
}
function SchedulesPop({ board, now, c, trigger }: { board: Board; now: number; c: Controls; trigger: ReactElement }) {
  const { may } = useRepo();
  const { all } = board.schedules;
  return (
    <Open trigger={trigger} title="Schedules" about="What this control center starts by itself. It has to be running for that."
      body={() => all.length === 0 ? <p className="soft">A common first one is the briefing, on Mondays at 07:00.</p> : <ul className="switches">{all.map((s) => <li key={s.id}><Switch checked={c.now.schedule(s.id, s.enabled)} disabled={!may("operator")} label={`${s.name} on or off`} onChange={(v) => c.schedule.mutate({ s, enabled: v })} /><span className="grow"><span className="strong">{s.name}</span><span className="muted small">{describe(fromCron(s.cron))}{s.enabled && s.nextRunAt ? `, in ${duration((Date.parse(s.nextRunAt) - now) / 1000)}` : ""}</span></span></li>)}</ul>}
      foot={() => <>{may("operator") && <Link className="btn small" href="/schedules?new=report.brief"><Plus />New schedule</Link>}<Link className="btn small quiet" href="/schedules">Schedules</Link></>} />
  );
}
function OutletPop({ o, now, c, trigger }: { o: Outlet; now: number; c: Controls; trigger: ReactElement }) {
  const { may } = useRepo();
  const ch = o.channel;
  return (
    <Open trigger={trigger} title={ch.name} about={CHANNEL[ch.type]}
      body={() => <><Facts rows={[["Last delivery", ch.lastOkAt ? ago(now - Date.parse(ch.lastOkAt)) : "none yet"], ch.waiting > 0 && ["Waiting", num(ch.waiting)]]} />{ch.lastError && <Notice tone="crit">{ch.lastError}</Notice>}</>}
      foot={() => <>{may("admin") && <Button small icon={<Send />} busy={c.test.isPending} onClick={() => c.test.mutate(ch)}>Send a test</Button>}<Link className="btn small quiet" href="/integrations">Integrations</Link></>} />
  );
}

// ---- the things themselves ---------------------------------------------------

const Plate = ({ flow, title, note, className, style, ...rest }: { flow: Flow; title: string; note: string; className?: string; style?: CSSProperties; "aria-label"?: string }) =>
  <button type="button" className={cx("plate", flow, className)} style={style} {...rest}><b className="truncate">{title}</b><span className="truncate">{note}</span></button>;

function Circle({ s, style, ...rest }: { s: Stage; style?: CSSProperties }) {
  return (
    <button type="button" className={cx("node", s.flow, s.tone, s.id === "alerts" && s.tone && "lit")} style={style} aria-label={`${s.title}: ${s.id === "alerts" ? s.note : `${s.face}, ${s.note}`}`} {...rest}>
      {s.flow === "live" && <svg viewBox="0 0 80 80" aria-hidden><circle cx="40" cy="40" r="35" pathLength="100" className={s.progress === null ? "roam" : undefined} strokeDasharray={s.progress === null ? "22 78" : `${Math.max(3, s.progress * 100)} 100`} /></svg>}
      <span>{s.face}</span>
    </button>
  );
}

const Lamp = ({ flow, style }: { flow: Flow; style?: CSSProperties }) => <i className={cx("lamp", flow)} style={style} />;

function Pipe({ d, flow, w = 10 }: { d: string; flow: Flow; w?: number }) {
  return <g className={cx("pipe", flow)} style={{ strokeWidth: w }}><path d={d} />{(flow === "live" || flow === "off") && <path className="core" d={d} />}</g>;
}
const Wire = ({ d, on }: { d: string; on: boolean }) => <path className={cx("wire", !on && "off")} d={d} />;

/** Too many to draw: the calmest share the last place, which speaks for the worst of them (the first of `rest`). */
function shown<T extends { flow: Flow }>(all: readonly T[], most: number): { rows: T[]; rest: T[] } {
  if (all.length <= most) return { rows: [...all], rest: [] };
  const rank = (t: T) => ({ fault: 0, live: 1, idle: 2, off: 3 })[t.flow];
  const worst = [...all].sort((a, b) => rank(a) - rank(b));
  const keep = new Set(worst.slice(0, most - 1));
  return { rows: all.filter((t) => keep.has(t)), rest: worst.slice(most - 1) };
}
const folded = (rest: readonly Source[]) => { const n = (f: Flow) => rest.filter((s) => s.flow === f).length; return n("fault") ? `${n("fault")} without data` : n("live") ? "Copying now" : n("off") ? `${n("off")} paused` : "All answer"; };

function JobsMissing({ style }: { style?: CSSProperties }) {
  const { may, connection } = useRepo();
  return <Link className="plate ghost" style={style} href="/jobs"><b>No jobs yet</b><span>{may("admin") && !connection?.readOnly ? "Create them" : "Nothing runs by itself"}</span></Link>;
}

function Wide({ board, now, w }: { board: Board; now: number; w: number }) {
  const { status, canWrite, may } = useRepo();
  const c = useControls();
  const src = shown(board.sources, MOST_SOURCES);
  const out = shown(board.outlets, MOST_OUTLETS);
  const p: Plan = planOf(w, src.rows.length + (src.rest.length ? 1 : 0), out.rows.length + (out.rest.length ? 1 : 0));
  const { collect, train, refresh, report, alerts } = board.stages;
  const t = p.trunk;
  const plate = (x: number, y: number, pw: number, ph: number) => at(x, y - ph / 2, { inlineSize: pw, blockSize: ph });
  const nightX = p.driver.nightly + p.driver.w / 2;
  const wireTop = p.driver.top + p.driver.h;
  const jobOn = (d: Driver | null) => d !== null && c.now.job(d.job.jobName, d.job.enabled);
  const driver = (d: Driver | null, x: number, wire: number) => d && (
    <Fragment key={d.job.jobName}>
      <DriverPop d={d} now={now} c={c} trigger={<Plate flow={d.running ? "live" : jobOn(d) ? "idle" : "off"} title={d.title} note={d.note} className="driver" aria-label={`${d.name}: ${d.title}, ${d.note}`} style={at(x, p.driver.top, { inlineSize: p.driver.w, blockSize: p.driver.h })} />} />
      <span className="valve up" style={at(wire, p.driver.valve)}><Switch checked={jobOn(d)} disabled={!canWrite} label={`${d.name} by itself`} onChange={(v) => c.job.mutate({ job: d.job.jobName, verb: v ? "enable" : "disable" })} /></span>
    </Fragment>
  );
  const caption = (s: Stage, x: number, y: number) => <div className={cx("caption", s.tone)} style={at(x, y)}><b>{s.title}</b><span className="truncate">{s.note}</span><StageButton s={s} c={c} /></div>;
  const deliver = out.rows.some((o) => o.flow === "live") ? "live" : "idle";
  return (
    <div className="board wide-board" style={{ blockSize: p.h }}>
      <svg width={p.w} height={p.h} aria-hidden>
        {p.borders.map((x) => <path key={x} className="border" d={`M${x} 0V${p.h}`} />)}
        <Wire on={jobOn(board.collect)} d={`M${p.collect.x} ${wireTop}V${p.collect.top}`} />
        {board.nightly && <Wire on={jobOn(board.nightly)} d={`M${nightX} ${wireTop}V${p.driver.valve + 34}M${p.train} ${t - 34}V${p.driver.valve + 46}q0 -12 12 -12H${p.refresh - 12}q12 0 12 12V${t - 34}`} />}
        <Wire on={board.schedules.on > 0} d={`M${p.report.x} ${wireTop}V${p.report.y - 34}`} />
        {src.rows.map((s, i) => <Pipe key={s.name} flow={s.flow} d={`M${p.source.x + p.source.w - 4} ${p.source.ys[i]}H${p.collect.x}`} />)}
        {src.rest.length > 0 && <Pipe flow={src.rest[0]!.flow} d={`M${p.source.x + p.source.w - 4} ${p.source.ys.at(-1)}H${p.collect.x}`} />}
        <Pipe flow={train.flow === "live" ? "live" : "idle"} w={12} d={`M${p.collect.x} ${t}H${p.train}`} />
        <Pipe flow={refresh.flow === "live" ? "live" : "idle"} w={12} d={`M${p.train} ${t}H${p.refresh}`} />
        <Pipe flow="idle" w={12} d={elbow({ x: p.refresh, y: t }, p.alerts, p.split)} />
        <Pipe flow={report.flow === "live" ? "live" : "idle"} w={12} d={elbow({ x: p.refresh, y: t }, p.report, p.split)} />
        <Pipe flow={deliver} w={12} d={`M${p.report.x} ${p.report.y}H${p.deliver.x}`} />
        <Pipe flow={deliver} w={12} d={`M${p.alerts.x} ${p.alerts.y}H${p.deliver.x}`} />
        {out.rows.map((o, i) => <Pipe key={o.channel.id} flow={o.flow} d={`M${p.deliver.x} ${p.outlet.ys[i]}H${p.outlet.x + 4}`} />)}
        {out.rows.length === 0 && <Pipe flow="off" d={`M${p.deliver.x} ${t}H${p.outlet.x + 4}`} />}
        {out.rest.length > 0 && <Pipe flow={out.rest[0]!.flow} d={`M${p.deliver.x} ${p.outlet.ys.at(-1)}H${p.outlet.x + 4}`} />}
      </svg>
      <span className="zone" style={at(p.source.x, 16)}>Measured databases</span>
      <span className="zone" style={at(p.borders[0] + 20, 16)}>Repository <span>{status?.schema} in {status?.containerName ?? status?.dbName}</span></span>
      <span className="zone" style={at(p.borders[1] + 20, 16)}>Control center</span>

      {src.rows.map((s, i) => (
        <Fragment key={s.name}>
          <SourcePop s={s} now={now} c={c} trigger={<Plate flow={s.flow} title={s.name} note={s.note} className={p.source.h < 48 ? "slim" : ""} style={plate(p.source.x, p.source.ys[i]!, p.source.w, p.source.h)} />} />
          <span className="valve" style={at(p.valve, p.source.ys[i]!)}><Switch checked={c.now.target(s.name, s.enabled)} disabled={!canWrite} label={`Collect ${s.name}`} onChange={(v) => c.target.mutate({ name: s.name, enabled: v })} /></span>
        </Fragment>
      ))}
      {src.rest.length > 0 && <Link className={cx("plate", src.rest[0]!.flow, p.source.h < 48 && "slim")} href="/targets" style={plate(p.source.x, p.source.ys.at(-1)!, p.source.w, p.source.h)}><b>{src.rest.length} more</b><span>{folded(src.rest)}</span></Link>}
      {board.sources.length === 0 && <Link className="plate ghost" href="/targets" style={plate(p.source.x, t, p.source.w, p.source.h)}><b>Add a database</b><span>None is measured yet</span></Link>}

      {driver(board.collect, p.driver.collect, p.collect.x)}
      <StagePop s={collect} board={board} now={now} c={c} trigger={<button type="button" className={cx("capsule", collect.tone)} aria-label={`Collect: ${collect.note}`} style={at(p.collect.x, p.collect.top, { blockSize: p.collect.bottom - p.collect.top })}>{src.rows.map((s, i) => <Lamp key={s.name} flow={s.flow} style={{ insetBlockStart: p.source.ys[i]! - p.collect.top }} />)}</button>} />
      {caption(collect, p.collect.x, p.collect.bottom + 8)}

      {driver(board.nightly, p.driver.nightly, nightX) ?? <JobsMissing style={at(p.driver.nightly, p.driver.top, { inlineSize: p.driver.w, blockSize: p.driver.h })} />}
      <StagePop s={train} board={board} now={now} c={c} trigger={<Circle s={train} style={at(p.train, t)} />} />
      {caption(train, p.train, t + 42)}
      <StagePop s={refresh} board={board} now={now} c={c} trigger={<Circle s={refresh} style={at(p.refresh, t)} />} />
      {caption(refresh, p.refresh, t + 42)}

      <SchedulesPop board={board} now={now} c={c} trigger={<Plate flow={board.schedules.on ? "idle" : "off"} className="driver" title={board.schedules.all.length ? plural(board.schedules.all.length, "schedule") : "No schedule"} note={board.schedules.note} style={at(p.driver.schedules, p.driver.top, { inlineSize: p.driver.w, blockSize: p.driver.h })} />} />
      <StagePop s={report} board={board} now={now} c={c} trigger={<Circle s={report} style={at(p.report.x, p.report.y)} />} />
      {caption(report, p.report.x, p.report.y + 42)}
      <StagePop s={alerts} board={board} now={now} c={c} trigger={<Circle s={alerts} style={at(p.alerts.x, p.alerts.y)} />} />
      {caption(alerts, p.alerts.x, p.alerts.y + 42)}

      <span className="capsule" style={at(p.deliver.x, p.deliver.top, { blockSize: p.deliver.bottom - p.deliver.top })} aria-hidden>{out.rows.map((o, i) => <Lamp key={o.channel.id} flow={o.flow} style={{ insetBlockStart: p.outlet.ys[i]! - p.deliver.top }} />)}</span>
      <div className="caption" style={at(p.deliver.x, p.deliver.bottom + 8)}><b>Deliver</b><span>{board.outlets.length ? `${board.outlets.filter((o) => o.flow !== "off").length} of ${board.outlets.length} open` : "No channel"}</span></div>
      {out.rows.map((o, i) => (
        <Fragment key={o.channel.id}>
          <span className="valve" style={at(p.outletValve, p.outlet.ys[i]!)}><Switch checked={c.now.channel(o.channel.id, o.channel.enabled)} disabled={!may("admin")} label={`Deliver to ${o.channel.name}`} onChange={(v) => c.channel.mutate({ c: o.channel, enabled: v })} /></span>
          <OutletPop o={o} now={now} c={c} trigger={<Plate flow={o.flow} title={o.channel.name} note={o.note} style={plate(p.outlet.x, p.outlet.ys[i]!, p.outlet.w, p.outlet.h)} />} />
        </Fragment>
      ))}
      {out.rest.length > 0 && <Link className={cx("plate", out.rest[0]!.flow)} href="/integrations" style={plate(p.outlet.x, p.outlet.ys.at(-1)!, p.outlet.w, p.outlet.h)}><b>{out.rest.length} more</b><span>Integrations</span></Link>}
      {board.outlets.length === 0 && <Link className="plate ghost" href="/integrations" style={plate(p.outlet.x, t, p.outlet.w, p.outlet.h)}><b>Connect a channel</b><span>E-mail, Slack, a folder</span></Link>}
    </div>
  );
}

/** The same board top to bottom, for a window too narrow for the stages to stand side by side. */
function Tall({ board, now }: { board: Board; now: number }) {
  const { canWrite, may, status } = useRepo();
  const c = useControls();
  const { collect, train, refresh, report, alerts } = board.stages;
  const jobOn = (d: Driver) => c.now.job(d.job.jobName, d.job.enabled);
  const stage = (s: Stage, driver?: ReactNode) => (
    <li className={cx("stop", s.flow)}>
      <StagePop s={s} board={board} now={now} c={c} trigger={<Circle s={s} />} />
      <div className="grow"><b>{s.title}</b><span className="truncate">{s.note}</span></div>
      <StageButton s={s} c={c} />
      {driver}
    </li>
  );
  const driver = (d: Driver | null) => d && <div className="by"><Switch checked={jobOn(d)} disabled={!canWrite} label={`${d.name} by itself`} onChange={(v) => c.job.mutate({ job: d.job.jobName, verb: v ? "enable" : "disable" })} /><DriverPop d={d} now={now} c={c} trigger={<Plate flow={d.running ? "live" : jobOn(d) ? "idle" : "off"} title={d.title} note={d.note} />} /></div>;
  const zone = (name: string, detail?: string) => <li className="zone-row"><h2 className="zone">{name}{detail && <span>{detail}</span>}</h2></li>;
  const end = (flow: Flow, plate: ReactNode, valve?: ReactNode, key?: string) => <li key={key} className={cx("stop src", flow)}><Lamp flow={flow} />{plate}{valve}</li>;
  return (
    <ol className="board tall-board">
      {zone("Measured databases")}
      {board.sources.map((s) => end(s.flow, <SourcePop s={s} now={now} c={c} trigger={<Plate flow={s.flow} title={s.name} note={s.note} />} />, <Switch checked={c.now.target(s.name, s.enabled)} disabled={!canWrite} label={`Collect ${s.name}`} onChange={(v) => c.target.mutate({ name: s.name, enabled: v })} />, s.name))}
      {board.sources.length === 0 && end("off", <Link className="plate ghost" href="/targets"><b>Add a database</b><span>None is measured yet</span></Link>)}
      {zone("Repository", `${status?.schema} in ${status?.containerName ?? status?.dbName}`)}
      {stage(collect, driver(board.collect))}{stage(train)}{stage(refresh, driver(board.nightly))}
      {zone("Control center")}
      {stage(report, <div className="by"><SchedulesPop board={board} now={now} c={c} trigger={<Plate flow={board.schedules.on ? "idle" : "off"} title={board.schedules.all.length ? plural(board.schedules.all.length, "schedule") : "No schedule"} note={board.schedules.note} />} /></div>)}
      {stage(alerts)}
      {board.outlets.map((o) => end(o.flow, <OutletPop o={o} now={now} c={c} trigger={<Plate flow={o.flow} title={o.channel.name} note={o.note} />} />, <Switch checked={c.now.channel(o.channel.id, o.channel.enabled)} disabled={!may("admin")} label={`Deliver to ${o.channel.name}`} onChange={(v) => c.channel.mutate({ c: o.channel, enabled: v })} />, o.channel.id))}
      {board.outlets.length === 0 && end("off", <Link className="plate ghost" href="/integrations"><b>Connect a channel</b><span>E-mail, Slack, a folder</span></Link>)}
    </ol>
  );
}

/** What runs, where, and the switches for it. */
export function BoardView({ board, now }: { board: Board | null; now: number }) {
  const [ref, w] = useWidth<HTMLElement>();
  return <section ref={ref} className="board-frame" aria-label="What runs where" aria-busy={board === null || undefined}>{board && w > 0 && (w >= WIDE_ENOUGH ? <Wide board={board} now={now} w={w} /> : <Tall board={board} now={now} />)}</section>;
}
