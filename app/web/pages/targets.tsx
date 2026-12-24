import { Activity, EllipsisVertical, KeyRound, MapPin, Pause, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, query, useAction } from "../lib/api.ts";
import { ago, day, dbDate, dbDateTime, duration, num, plural } from "../lib/format.ts";
import { useDbNow, useRepo, useRows, useRun, type Row } from "../lib/repo.tsx";
import { Button, Dialog, Empty, FormDialog, IconButton, Menu, MenuItem, MenuSeparator, Notice, Panel, Segmented, SelectField, SkeletonRows, Status, Tag, TextField, type Tone } from "../ui/kit.tsx";
import { DataTable, ExportMenu, PageHead } from "../ui/table.tsx";

type Target = Row<"targets">;
type Action = "ping" | "password" | "address" | "rewind" | "remove";

const STATE: Record<string, { name: string; tone: Tone }> = {
  OK: { name: "Collecting", tone: "ok" }, FAILING: { name: "Failing", tone: "crit" }, NEVER: { name: "Never collected", tone: "warn" }, DISABLED: { name: "Paused", tone: "off" },
};
const LOG: Record<string, Tone> = { OK: "ok", ERROR: "crit", FAILED: "crit", BEHIND: "crit", WARN: "warn" };

const Command = ({ children }: { children: string }) => <pre className="command" tabIndex={0}>{children}</pre>;

function AddTarget({ onClose }: { onClose(): void }) {
  const { connection } = useRepo();
  const [via, setVia] = useState<"login" | "link">("login");
  const [v, setV] = useState({ name: "", connect: "", user: "C##AWRRDR", password: "", globalName: "", dbLink: "" });
  const [out, setOut] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (x: string) => setV({ ...v, [k]: x });
  const collect = useRun();
  const add = useAction(() => api<{ output: string }>("POST", `/connections/${connection!.id}/targets`, via === "login"
    ? { name: v.name, via, connect: v.connect, user: v.user, password: v.password, globalName: v.globalName || null } : { name: v.name, via, dbLink: v.dbLink }), {
    quiet: true, refresh: [["c", connection!.id]], onSuccess: (r) => setOut(r.output),
  });
  const name = v.name.toUpperCase();
  if (out !== null) return (
    <Dialog title={`${name} is registered`} about="Its first collect copies everything AWR still holds. That takes some minutes." onClose={onClose}>
      <div className="body">{out.trim() ? <pre className="log">{out.trim()}</pre> : <p>The link answers and the reader sees AWR.</p>}</div>
      <div className="foot"><Button onClick={onClose}>Later</Button><Button kind="primary" busy={collect.isPending} onClick={() => collect.mutate({ kind: "op.collect", params: { target: name } }, { onSuccess: onClose })}>Collect now</Button></div>
    </Dialog>
  );
  return (
    <FormDialog wide title="Add a database" about="The repository pulls its AWR over a database link. Nothing is installed there but one read-only user." submit="Test and add" busy={add.isPending} error={add.error?.message}
      disabled={!v.name || (via === "login" ? !v.connect || !v.user || !v.password : !v.dbLink)} onSubmit={() => add.mutate(undefined)} onClose={onClose}>
      <div className="stack">
        <span className="strong">1. On that database, once, as SYSDBA in the root</span>
        <Command>{"@target/prepare.sql      creates the reader and its grants\n@target/check.sql        proves it can read AWR"}</Command>
        <span className="muted small">AWR needs the Diagnostics Pack license on the measured database.</span>
      </div>
      <div className="stack"><span className="strong">2. How this repository reaches it</span>
        <Segmented label="How" value={via} onChange={setVia} options={[["login", "Address and reader"], ["link", "A database link that exists"]]} /></div>
      <TextField label="Name" mono value={v.name} onValue={set("name")} maxLength={30} required placeholder="CRMPRD" help="How reports and alerts call it: letters, digits and _" />
      {via === "login" ? <>
        <TextField label="Connect string" mono value={v.connect} onValue={set("connect")} required placeholder="//db-host:1521/service" help="As the repository database sees it, not this computer" />
        <div className="pair"><TextField label="Reader" mono value={v.user} onValue={set("user")} required /><TextField label="Its password" type="password" value={v.password} onValue={set("password")} required autoComplete="new-password" /></div>
        <TextField label="Global name" mono value={v.globalName} onValue={set("globalName")} help="Only when the repository runs with GLOBAL_NAMES = TRUE. prepare.sql prints it." />
      </> : <TextField label="Database link" mono value={v.dbLink} onValue={set("dbLink")} required help="A link this schema can use" />}
    </FormDialog>
  );
}

function Ping({ target, onClose }: { target: Target; onClose(): void }) {
  const { connection } = useRepo();
  const [r, setR] = useState<{ error: string | null; expires: string | null; ms: number } | null>(null);
  const now = useDbNow();
  const ping = useAction(() => api<{ error: string | null; expires: string | null; ms: number }>("POST", `/connections/${connection!.id}/targets/${target.target_name}/ping`), { quiet: true, onSuccess: setR });
  const [asked, setAsked] = useState(false);
  if (!asked) {
    setAsked(true);
    queueMicrotask(() => ping.mutate(undefined));
  }
  const left = r?.expires && now ? Math.floor((dbDate(r.expires).getTime() - now.getTime()) / 86_400_000) : null;
  return (
    <Dialog title={`Test ${target.target_name}`} onClose={onClose}>
      <div className="body stack loose">
        {!r && !ping.error && <SkeletonRows n={2} />}
        {ping.error && <Notice tone="crit">{ping.error.message}</Notice>}
        {r && (r.error ? <Notice tone="crit">{r.error}</Notice> : <Status tone="ok">It answers in {num(r.ms)} ms, and its reader sees every view it needs</Status>)}
        {left !== null && <Status tone={left < 0 ? "crit" : left < 30 ? "warn" : "ok"}>The reader's password {left < 0 ? "has expired" : `expires on ${day(r!.expires)}, in ${plural(left, "day")}`}</Status>}
      </div>
      <div className="foot"><Button onClick={() => { setR(null); ping.mutate(undefined); }} busy={ping.isPending}>Test again</Button><Button kind="primary" onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

/** The changes that need a value first: one form, its fields and its call chosen by the action. */
function ChangeTarget({ target, action, dbids, onClose }: { target: Target; action: "password" | "address" | "rewind" | "remove"; dbids: readonly Row<"registry_dbids">[]; onClose(): void }) {
  const { connection } = useRepo();
  const [v, setV] = useState({ password: "", connect: "", globalName: "", snapId: "", confirm: "", dbid: String(target.dbid) });
  const set = (k: keyof typeof v) => (x: string) => setV({ ...v, [k]: x });
  const at = `/connections/${connection!.id}/targets/${target.target_name}`;
  const forms: Record<typeof action, { title: string; about: string; submit: string; ready: boolean; done: string; call(): Promise<unknown>; fields: ReactNode }> = {
    password: {
      title: `New reader password for ${target.target_name}`, about: "After the password was changed on the target. The link is tested before the old one is given up.", submit: "Save", ready: v.password !== "", done: "Password changed", call: () => api("PUT", `${at}/password`, { password: v.password }),
      fields: <TextField label="Password" type="password" required value={v.password} onValue={set("password")} autoComplete="new-password" autoFocus />,
    },
    address: {
      title: `Move ${target.target_name}`, about: "The same database at a new address. Its copies and the place where collecting left off stay.", submit: "Test and move", ready: v.connect !== "" && v.password !== "", done: `${target.target_name} moved`, call: () => api("PUT", `${at}/address`, { connect: v.connect, password: v.password, globalName: v.globalName || null }),
      fields: <><TextField label="New connect string" mono required value={v.connect} onValue={set("connect")} placeholder="//db-host:1521/service" autoFocus /><TextField label="Reader's password" type="password" required value={v.password} onValue={set("password")} autoComplete="new-password" /><TextField label="Global name" mono value={v.globalName} onValue={set("globalName")} help="Only with GLOBAL_NAMES = TRUE" /></>,
    },
    rewind: {
      title: `Rewind ${target.target_name}`, about: "After the target was restored or flashed back, its snapshot numbers start again below what was copied. This deletes the copies above the last common snapshot, so collecting can go on.", submit: "Delete newer copies", ready: v.snapId !== "", done: `${target.target_name} rewound`, call: () => api("POST", `${at}/rewind`, { dbid: Number(v.dbid), snapId: Number(v.snapId) }),
      fields: <>{dbids.length > 1 && <SelectField label="DBID" value={v.dbid} onValue={set("dbid")} options={dbids.map((d) => [String(d.dbid), String(d.dbid)] as const)} />}<TextField label="Last common snapshot" type="number" min={0} required value={v.snapId} onValue={set("snapId")} help={`Copied so far: ${num(dbids.find((d) => String(d.dbid) === v.dbid)?.last_snap_id)}. The collect log names the last common one.`} autoFocus /></>,
    },
    remove: {
      title: `Remove ${target.target_name}`, about: "Its registration, database link and every copy of its history are deleted. What its own AWR has already purged cannot be collected again.", submit: "Remove for good", ready: v.confirm === target.target_name, done: `${target.target_name} removed`, call: () => api("DELETE", `${at}${query({ confirm: v.confirm })}`),
      fields: <TextField label={`Type ${target.target_name} to confirm`} mono value={v.confirm} onValue={set("confirm")} autoFocus />,
    },
  };
  const f = forms[action];
  const go = useAction(f.call, { quiet: true, refresh: [["c", connection!.id]], done: f.done, onSuccess: onClose });
  return <FormDialog title={f.title} about={f.about} submit={f.submit} danger={action === "remove" || action === "rewind"} busy={go.isPending} error={go.error?.message} disabled={!f.ready} onSubmit={() => go.mutate(undefined)} onClose={onClose}>{f.fields}</FormDialog>;
}

export function Targets() {
  const { connection, status, canWrite, may } = useRepo();
  const now = useDbNow();
  const targets = useRows("targets");
  const registry = useRows("registry");
  const dbids = useRows("registry_dbids", {}, { allDatabases: true });
  const log = useRows("collect_log", {}, { limit: 400, allDatabases: true });
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ target: Target; action: Action } | null>(null);
  const run = useRun();
  const pause = useAction((v: { name: string; enabled: boolean }) => api("PATCH", `/connections/${connection!.id}/targets/${v.name}`, { enabled: v.enabled }), { refresh: [["c", connection!.id]], done: (_, v) => `${v.name} ${v.enabled ? "is collected again" : "is paused"}` });
  if (status && status.installed && !status.hasRepo) return <div className="page"><PageHead title="Targets" /><section className="panel"><Empty title="This installation has no targets">It runs on built-in sample data. A repository installation collects real databases.</Empty></section></div>;
  const admin = may("admin") && !connection?.readOnly;
  const names = [...new Set(targets.rows.map((t) => t.target_name))];
  return (
    <div className="page">
      <PageHead title="Targets" lead="The databases this repository measures. Each is read over a link; nothing runs there." actions={<>
        <ExportMenu sets={[["targets", "Targets"], ["collect_log", "Collect log"]]} />
        {canWrite && <Button icon={<Play />} busy={run.isPending} onClick={() => run.mutate({ kind: "op.collect" })}>Collect all</Button>}
        {admin && <Button kind="primary" icon={<Plus />} onClick={() => setAdding(true)}>Add database</Button>}
      </>} />
      <section className="panel">
        {targets.loading ? <SkeletonRows n={5} h={34} /> : (
          <DataTable rows={targets.rows} rowKey={(t) => `${t.target_name}${t.dbid}`} empty={<Empty title="No database is measured yet" actions={admin && <Button kind="primary" icon={<Plus />} onClick={() => setAdding(true)}>Add the first one</Button>}>The repository's own database counts too: add it with its own address.</Empty>} cols={[
            { id: "name", head: "Database", className: "name", sort: (t) => t.target_name, cell: (t) => <>{t.target_name}{t.db_name !== t.target_name && <span className="muted small"> {t.db_name}</span>}</> },
            { id: "state", head: "Collecting", sort: (t) => t.collect_state, cell: (t) => <Status tone={STATE[t.collect_state ?? ""]?.tone ?? "off"}>{STATE[t.collect_state ?? ""]?.name ?? t.collect_state ?? "Unknown"}</Status> },
            { id: "age", head: "Newest snapshot", className: "nowrap", sort: (t) => t.newest_snap, first: "desc", cell: (t) => t.newest_snap && now ? <span className={t.is_stale === "Y" ? "t-crit" : ""}>{ago(Math.max(0, now.getTime() - dbDate(t.newest_snap).getTime()))}</span> : "none" },
            { id: "ok", head: "Last good collect", className: "nowrap soft", sort: (t) => t.last_ok_at, first: "desc", cell: (t) => (t.last_ok_at && now ? ago(now.getTime() - dbDate(t.last_ok_at).getTime()) : "never") },
            { id: "cons", head: "Containers", num: true, cell: (t) => t.n_containers },
            { id: "host", head: "Host", className: "soft", sort: (t) => t.host_name, cell: (t) => <span title={registry.rows.find((r) => r.target_name === t.target_name)?.connect_string ?? undefined}>{t.host_name}</span> },
            { id: "err", head: "Trouble", className: "trouble", cell: (t) => (t.last_error && (!t.last_ok_at || (t.last_error_at ?? "") > t.last_ok_at) ? <span className="t-crit small clamp" title={t.last_error}>{t.last_error}</span> : (t.n_gaps ?? 0) > 0 ? <Tag tone="warn">{plural(t.n_gaps!, "gap")} in its history</Tag> : null) },
            { id: "do", head: "", num: true, cell: (t) => (
              <span className="row" style={{ justifyContent: "flex-end" }}>
                <Button small icon={<Activity />} onClick={() => setOpen({ target: t, action: "ping" })}>Test</Button>
                {canWrite && <Menu trigger={<IconButton small label={`More for ${t.target_name}`}><EllipsisVertical /></IconButton>}>
                  <MenuItem icon={<Play />} onSelect={() => run.mutate({ kind: "op.collect", params: { target: t.target_name } })}>Collect now</MenuItem>
                  <MenuItem icon={t.enabled === "Y" ? <Pause /> : <Play />} onSelect={() => pause.mutate({ name: t.target_name, enabled: t.enabled !== "Y" })}>{t.enabled === "Y" ? "Pause collecting" : "Collect again"}</MenuItem>
                  {admin && <><MenuSeparator />
                    <MenuItem icon={<KeyRound />} onSelect={() => setOpen({ target: t, action: "password" })}>New reader password</MenuItem>
                    <MenuItem icon={<MapPin />} onSelect={() => setOpen({ target: t, action: "address" })}>Move to another address</MenuItem>
                    <MenuItem icon={<RotateCcw />} onSelect={() => setOpen({ target: t, action: "rewind" })}>Rewind after a restore</MenuItem>
                    <MenuSeparator /><MenuItem danger icon={<Trash2 />} onSelect={() => setOpen({ target: t, action: "remove" })}>Remove</MenuItem></>}
                </Menu>}
              </span>
            ) },
          ]} />
        )}
      </section>
      <Panel title="Collect log" flush>
        {log.loading ? <SkeletonRows /> : <DataTable rows={log.rows} page={30} rowKey={(l) => String(l.log_id)} empty={<Empty title="Nothing collected yet" />} cols={[
          { id: "at", head: "When", className: "nowrap soft", cell: (l) => dbDateTime(l.logged_at) },
          { id: "t", head: "Database", className: "name", cell: (l) => l.target_name ?? <span className="muted">all</span> },
          { id: "s", head: "Result", cell: (l) => <Status tone={LOG[l.status] ?? "off"}>{l.status === "OK" ? "Copied" : l.status.charAt(0) + l.status.slice(1).toLowerCase()}</Status> },
          { id: "snaps", head: "Snapshots", num: true, className: "nowrap", cell: (l) => (l.snap_from !== null ? `${l.snap_from} to ${l.snap_to}` : "") },
          { id: "rows", head: "Rows", num: true, cell: (l) => (l.n_rows !== null ? num(l.n_rows) : "") },
          { id: "took", head: "Took", num: true, className: "nowrap", cell: (l) => (l.elapsed_s !== null ? duration(l.elapsed_s) : "") },
          { id: "msg", head: "Message", className: "soft", cell: (l) => <span className="clamp">{l.message}</span> },
        ]} />}
      </Panel>
      {adding && <AddTarget onClose={() => setAdding(false)} />}
      {open?.action === "ping" && <Ping target={open.target} onClose={() => setOpen(null)} />}
      {open && open.action !== "ping" && <ChangeTarget target={open.target} action={open.action} dbids={dbids.rows.filter((d) => registry.rows.find((r) => r.target_id === d.target_id)?.target_name === open.target.target_name)} onClose={() => setOpen(null)} />}
      {names.length > 0 && targets.rows.length > names.length && <p className="muted small">A database that was recreated appears once per DBID.</p>}
    </div>
  );
}
