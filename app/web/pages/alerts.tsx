import { ArrowRight, BellOff, Check as CheckIcon, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, Redirect, useLocation, useRoute, useSearch } from "wouter";
import { AlertPanel } from "../board/panel.tsx";
import { inWindow, isAcked, WINDOWS, type Lit } from "../board/windows.ts";
import { api, useAction } from "../lib/api.ts";
import { ago, day, dbDate, dbDateTime, plural, value } from "../lib/format.ts";
import { useDbNow, useRepo, useRows, type Row } from "../lib/repo.tsx";
import { alertKind, alertOn, alertPath, EVENT, kindRank } from "../lib/words.ts";
import { Button, cx, Dialog, Dot, Empty, FormDialog, SearchBox, Segmented, SEVERITY_NAME, severityTone, SkeletonRows, Status, Tag, TextField } from "../ui/kit.tsx";
import { DataTable, ExportMenu, Tabs } from "../ui/table.tsx";
import type { Severity } from "../../shared/domain.ts";

type State = Row<"alert_states">;
const SEV = { CRIT: 0, WARN: 1, INFO: 2 } as Record<string, number>;

export function AckDialog({ keys, title, onClose }: { keys: string[]; title: string; onClose(): void }) {
  const { connection } = useRepo();
  const [days, setDays] = useState<"7" | "14" | "30" | "90" | "0">("14");
  const [note, setNote] = useState("");
  const ack = useAction(() => api("POST", `/connections/${connection!.id}/alerts/ack`, { keys, days: days === "0" ? null : Number(days), note: note || null }), {
    quiet: true, refresh: [["c", connection!.id, "data"]], done: keys.length === 1 ? "Acknowledged" : `${keys.length} alerts acknowledged`, onSuccess: onClose,
  });
  return (
    <FormDialog title={title} about="It leaves the open list and reports, and no longer notifies. It returns when it gets worse, comes back after being resolved, or the time is up." submit="Acknowledge" busy={ack.isPending} error={ack.error?.message} onSubmit={() => ack.mutate(undefined)} onClose={onClose}>
      <div className="field"><span className="label">For how long</span><div><Segmented label="For how long" value={days} onChange={setDays} options={[["7", "A week"], ["14", "Two weeks"], ["30", "A month"], ["90", "90 days"], ["0", "Until resolved"]]} /></div></div>
      <TextField label="Note" value={note} onValue={setNote} maxLength={400} placeholder="Disk ordered, ticket CHG-1042" autoFocus />
    </FormDialog>
  );
}

function Detail({ a, onClose, onAck }: { a: State; onClose(): void; onAck(): void }) {
  const { canWrite, connection } = useRepo();
  const events = useRows("alert_events", { state_key: a.state_key }, { allDatabases: true });
  const unack = useAction(() => api("POST", `/connections/${connection!.id}/alerts/unack`, { keys: [a.state_key] }), { refresh: [["c", connection!.id, "data"]], done: "Acknowledgement removed" });
  const acked = isAcked(a);
  return (
    <Dialog wide title={alertKind(a.kind)} about={`${a.series_key.replace(/^DISK:/, "Disk ")} on ${a.db_pdb}`} onClose={onClose}>
      <div className="body stack loose">
        <p style={{ fontSize: 15 }}>{a.last_message}</p>
        <dl className="facts two">
          <div><dt>State</dt><dd>{a.state === "RESOLVED" ? <Status tone="ok">Resolved {day(a.resolved_at)}</Status> : <Status tone={severityTone(a.cur_severity)}>{SEVERITY_NAME[a.cur_severity as Severity]}</Status>}</dd></div>
          <div><dt>Open since</dt><dd>{dbDateTime(a.first_seen)}</dd></div>
          {a.last_value !== null && <div><dt>Value</dt><dd>{value(a.last_value, a.last_unit === "DAYS" ? "days" : a.last_unit)}</dd></div>}
          {a.last_alarm !== null && <div><dt>Alerts at</dt><dd>{value(a.last_alarm, a.last_unit === "DAYS" ? "days" : a.last_unit)}</dd></div>}
          {acked && <div><dt>Acknowledged</dt><dd>{a.ack_by ?? "someone"}, {day(a.acked_at)}{a.ack_until ? `, until ${day(a.ack_until)}` : ", until resolved"}</dd></div>}
          {acked && a.ack_note && <div><dt>Note</dt><dd>{a.ack_note}</dd></div>}
        </dl>
        <div>
          <h3 style={{ marginBlockEnd: 10 }}>What happened</h3>
          {events.loading ? <SkeletonRows n={3} /> : events.rows.length === 0 ? <p className="muted">The events are older than the kept history.</p> : (
            <ol className="events">{events.rows.map((e) => <li key={e.event_id}><Dot tone={EVENT[e.event]?.tone ?? "off"} /><span className="muted small nowrap">{dbDateTime(e.at_time)}</span><span className="grow">{EVENT[e.event]?.name ?? e.event}{e.prev_severity && e.prev_severity !== e.severity ? `, ${SEVERITY_NAME[e.prev_severity as Severity]?.toLowerCase()} to ${SEVERITY_NAME[e.severity as Severity]?.toLowerCase()}` : `, ${SEVERITY_NAME[e.severity as Severity]?.toLowerCase()}`}</span></li>)}</ol>
          )}
        </div>
      </div>
      <div className="foot">
        {canWrite && a.state !== "RESOLVED" && (acked ? <Button icon={<Undo2 />} busy={unack.isPending} onClick={() => unack.mutate(undefined)}>Remove acknowledgement</Button> : <Button icon={<BellOff />} onClick={onAck}>Acknowledge</Button>)}
        <Link className="btn primary" href={alertPath(a)}>Look into it<ArrowRight /></Link>
      </div>
    </Dialog>
  );
}

const TABS = { "": "Open", acknowledged: "Acknowledged", resolved: "Resolved", history: "History" } as const;
type Tab = keyof typeof TABS;

function Events() {
  const events = useRows("alert_events", {}, { limit: 2000 });
  const [, go] = useLocation();
  if (events.loading) return <section className="panel"><SkeletonRows n={12} /></section>;
  return (
    <section className="panel">
      <DataTable rows={events.rows} page={60} rowKey={(e) => e.event_id} onRow={(e) => go(`/alerts/history?key=${encodeURIComponent(e.state_key)}`)} empty={<Empty title="Nothing has happened yet">The first refresh opens the first alerts.</Empty>} cols={[
        { id: "at", head: "When", className: "nowrap soft", cell: (e) => dbDateTime(e.at_time) },
        { id: "event", head: "What", className: "nowrap", cell: (e) => <Status tone={EVENT[e.event]?.tone ?? "off"}>{EVENT[e.event]?.name ?? e.event}</Status> },
        { id: "kind", head: "Alert", className: "nowrap", cell: (e) => alertKind(e.kind) },
        { id: "series", head: "On", className: "name", cell: (e) => e.series_key },
        { id: "db", head: "Where", className: "soft nowrap", cell: (e) => e.db_pdb },
        { id: "msg", head: "Message", className: "soft", cell: (e) => <span className="clamp">{e.message}</span> },
      ]} />
    </section>
  );
}

export function Alerts() {
  const [, params] = useRoute("/alerts/:tab?");
  const tab = (params?.tab ?? "") as Tab;
  const [, go] = useLocation();
  const { canWrite, connection } = useRepo();
  const now = useDbNow();
  const states = useRows("alert_states", {}, { limit: 20000 });
  const key = new URLSearchParams(useSearch()).get("key");
  const [text, setText] = useState("");
  const [severity, setSeverity] = useState<"all" | Severity>("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [acking, setAcking] = useState<{ keys: string[]; title: string } | null>(null);
  const { scope } = useRepo();
  const { rows: containers } = useRows("containers");
  const [lit, setLit] = useState<Lit | null>(null);
  useEffect(() => setPicked(new Set()), [tab, lit]);
  useEffect(() => setLit(null), [scope, connection?.id]);
  const by = useMemo(() => {
    const open = states.rows.filter((a) => a.state !== "RESOLVED");
    return { "": open.filter((a) => !isAcked(a)), acknowledged: open.filter(isAcked), resolved: states.rows.filter((a) => a.state === "RESOLVED"), history: [] as State[] };
  }, [states.rows]);
  if (!(tab in TABS)) return <Redirect to="/alerts" />;
  const list = by[tab].filter((a) => (tab === "resolved" || inWindow(a, lit)) && (severity === "all" || a.cur_severity === severity) && (text === "" || `${a.last_message} ${a.series_key} ${a.db_pdb} ${alertKind(a.kind)}`.toLowerCase().includes(text.toLowerCase())))
    .sort((a, b) => (tab === "resolved" ? (b.resolved_at ?? "").localeCompare(a.resolved_at ?? "") : (SEV[a.cur_severity] ?? 3) - (SEV[b.cur_severity] ?? 3) || kindRank(a.kind) - kindRank(b.kind) || b.first_seen.localeCompare(a.first_seen)));
  const open = key ? states.rows.find((a) => a.state_key === key) : undefined;
  const close = () => go(`/alerts${tab && `/${tab}`}`);
  const n = (s: string) => by[""].filter((a) => a.cur_severity === s).length;
  const toggle = (k: string) => setPicked((p) => { const q = new Set(p); if (!q.delete(k)) q.add(k); return q; });
  const pickable = canWrite && tab === "";
  const loud = n("CRIT") || n("WARN");
  const where = new Set(by[""].map((a) => a.dbid)).size;
  const rest = [n("CRIT") > 0 && n("WARN") > 0 && plural(n("WARN"), "warning"), n("INFO") > 0 && plural(n("INFO"), "note"), by.acknowledged.length > 0 && `${by.acknowledged.length} acknowledged`].filter(Boolean) as string[];
  const litName = lit && `${lit.window ? `${WINDOWS.find((w) => w.id === lit.window)!.name} on ` : ""}${containers.find((c) => c.dbid === lit.dbid)?.target_name ?? "one database"}`;
  const choose = (l: Lit | null) => {
    setLit(l);
    if (l && !by[tab].some((a) => inWindow(a, l))) go(by[""].some((a) => inWindow(a, l)) ? "/alerts" : "/alerts/acknowledged");
  };
  return (
    <div className="room">
      <header className="room-head">
        <div className="grow"><h1>{states.loading ? "\u00a0" : n("CRIT") ? plural(n("CRIT"), "critical alert") : loud ? plural(loud, "warning") : "No warning is open"}</h1>
          <p className="lead">{states.loading ? "\u00a0" : by[""].length === 0 ? "Every window is dark." : `${rest.length ? `${rest.length > 1 ? `${rest.slice(0, -1).join(", ")} and ${rest.at(-1)}` : rest[0]} besides` : ""}${where > 1 ? `${rest.length ? ", on" : "On"} ${where} databases` : ""}${rest.length || where > 1 ? "." : ""}`}</p></div>
        <ExportMenu sets={[["alerts", "Open alerts"], ["alert_events", "History"]]} />
      </header>
      <div className="board-frame low">{!states.loading && <AlertPanel states={states.rows} lit={lit} onLit={choose} />}</div>
      <div className="page under">
      <Tabs label="Alerts" at={tab} base="/alerts" tabs={(Object.keys(TABS) as Tab[]).map((k) => [k, TABS[k], k === "history" ? undefined : by[k].length || undefined])} />
      {tab === "history" ? <Events /> : <>
        <div className="toolbar">
          <SearchBox value={text} onChange={setText} placeholder="Find an alert" width={260} />
          {tab !== "resolved" && <Segmented label="Severity" value={severity} onChange={setSeverity} options={[["all", "All"], ["CRIT", "Critical"], ["WARN", "Warnings"], ["INFO", "Info"]]} />}
          {lit && tab !== "resolved" && <button className="chip" onClick={() => setLit(null)} aria-label={`Stop showing only ${litName}`}>{litName}<X /></button>}
          <span className="grow" />
          {pickable && lit && picked.size === 0 && list.length > 0 && <Button icon={<BellOff />} onClick={() => setAcking({ keys: list.map((a) => a.state_key), title: `Acknowledge ${list.length === 1 ? alertKind(list[0]!.kind).toLowerCase() : plural(list.length, "alert")}: ${litName}` })}>Acknowledge {list.length === 1 ? "it" : `all ${list.length}`}</Button>}
          {picked.size > 0 && <Button kind="primary" icon={<CheckIcon />} onClick={() => setAcking({ keys: [...picked], title: `Acknowledge ${plural(picked.size, "alert")}` })}>Acknowledge {picked.size}</Button>}
        </div>
        <section className="panel">
          {states.loading ? <SkeletonRows n={10} h={34} /> : list.length === 0 ? <Empty title={text || severity !== "all" ? "No alert matches" : tab === "" ? "Nothing is open" : tab === "acknowledged" ? "Nothing is acknowledged" : "Nothing has been resolved yet"} /> : (
            <ul className="alerts">
              {list.map((a) => {
                const age = now ? now.getTime() - dbDate(a.first_seen).getTime() : null;
                return (
                  <li key={a.state_key} data-on={picked.has(a.state_key) || undefined}>
                    {pickable && <input type="checkbox" aria-label={`Select ${a.series_key}`} checked={picked.has(a.state_key)} onChange={() => toggle(a.state_key)} />}
                    <Link className="what" href={`/alerts${tab && `/${tab}`}?key=${encodeURIComponent(a.state_key)}`}>
                      <Dot tone={tab === "resolved" ? "off" : severityTone(a.cur_severity)} />
                      <span className="grow"><span className="message"><b>{alertKind(a.kind)}</b> <span className="soft">{alertOn(a)}</span></span>
                        <span className="muted small clamp">{a.last_message}.{(a.reopen_count ?? 0) > 0 && ` Came back ${plural(a.reopen_count!, "time")}.`}{isAcked(a) && ` ${a.ack_by ?? "Someone"}: ${a.ack_note ?? "no note"}${a.ack_until ? `, until ${day(a.ack_until)}` : ""}.`}</span>
                      </span>
                    </Link>
                    {(a.reopen_count ?? 0) > 2 && <Tag>recurring</Tag>}
                    <span className={cx("muted small nowrap when")}>{tab === "resolved" ? day(a.resolved_at) : ago(age)}</span>
                    {pickable && <Button small kind="quiet" className="ack" onClick={() => setAcking({ keys: [a.state_key], title: `Acknowledge ${a.series_key.replace(/^DISK:/, "disk ")}` })}>Acknowledge</Button>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </>}
      </div>
      {open && !acking && <Detail a={open} onClose={close} onAck={() => setAcking({ keys: [open.state_key], title: `Acknowledge ${open.series_key.replace(/^DISK:/, "disk ")}` })} />}
      {acking && <AckDialog {...acking} onClose={() => { setAcking(null); setPicked(new Set()); if (key) close(); }} />}
    </div>
  );
}
