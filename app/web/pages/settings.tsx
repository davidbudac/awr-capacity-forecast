import { Copy, KeyRound, Pencil, Plus, Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { useParams } from "wouter";
import { ROLES, type AuditEntry, type ConnectionInfo, type RepositoryStatus, type Role, type TokenInfo, type UserInfo } from "../../shared/domain.ts";
import { api, useAction, useApi } from "../lib/api.ts";
import { copy } from "../lib/copy.ts";
import { instant, instantAgo, instantFull } from "../lib/format.ts";
import { useRepo } from "../lib/repo.tsx";
import { setTheme, useTheme } from "../lib/theme.ts";
import { ConnectionDialog } from "../ui/connection.tsx";
import { Button, Dialog, Empty, FormDialog, IconButton, Notice, Panel, Segmented, SelectField, SkeletonRows, Status, Tag, TextField } from "../ui/kit.tsx";
import { DataTable, PageHead, Tabs } from "../ui/table.tsx";

const ROLE_NAME: Record<Role, string> = { viewer: "Viewer", operator: "Operator", admin: "Administrator" };
const ROLE_ABOUT: Record<Role, string> = { viewer: "Sees everything, writes reports", operator: "Also runs jobs, trains, acknowledges, schedules and sets knobs", admin: "Also manages connections, channels, users and installs" };
const roles = ROLES.map((r) => [r, ROLE_NAME[r]] as const);

// ---- connections --------------------------------------------------------------

function ConnectionState({ c }: { c: ConnectionInfo }) {
  const { data: s } = useApi<RepositoryStatus>(["c", c.id, "status"], `/connections/${c.id}/status`);
  if (!s) return <span className="muted small">Checking</span>;
  return !s.reachable ? <Status tone="crit"><span className="clamp">{s.error}</span></Status> : s.installed ? <Status tone="ok">Suite {s.suiteVersion}, {s.latencyMs} ms</Status> : <Status tone="warn">No suite installed</Status>;
}

function Connections() {
  const { connections, connection, select, may } = useRepo();
  const [dialog, setDialog] = useState<ConnectionInfo | "new" | null>(null);
  const [gone, setGone] = useState<ConnectionInfo | null>(null);
  const remove = useAction((c: ConnectionInfo) => api("DELETE", `/connections/${c.id}`), { quiet: true, refresh: [["connections"], ["schedules"], ["alert-rules"]], done: (_, c) => `${c.name} removed`, onSuccess: () => setGone(null) });
  const admin = may("admin");
  const add = admin && <Button kind="primary" icon={<Plus />} onClick={() => setDialog("new")}>Add a repository</Button>;
  return (
    <Panel flush title="Repositories" about="Schemas with the suite installed. One can watch many databases." actions={connections.length > 0 && add}>
      {connections.length === 0 ? <Empty title="No repository is connected" actions={add} /> : (
        <ul className="lines">{connections.map((c) => (
          <li key={c.id}>
            <div className="grow"><h3 className="row">{c.name}{c.readOnly && <Tag>read-only</Tag>}</h3><p className="soft small truncate"><code>{c.username}@{c.connectString}</code>{c.schema ? `, schema ${c.schema}` : ""}</p></div>
            <div className="cell"><ConnectionState c={c} /></div>
            <div className="row">{c.id === connection?.id ? <span className="muted small">Shown now</span> : <Button small onClick={() => select(c.id)}>Show</Button>}{admin && <><IconButton small label="Edit" onClick={() => setDialog(c)}><Pencil /></IconButton><IconButton small label="Remove" onClick={() => setGone(c)}><Trash2 /></IconButton></>}</div>
          </li>
        ))}</ul>
      )}
      {dialog && <ConnectionDialog connection={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} />}
      {gone && <FormDialog danger title={`Remove ${gone.name}`} about="Its schedules, alert rules and task history here go with it. The database keeps everything." submit="Remove" busy={remove.isPending} error={remove.error?.message} onSubmit={() => remove.mutate(gone)} onClose={() => setGone(null)} />}
    </Panel>
  );
}

// ---- people and tokens -----------------------------------------------------------

function UserDialog({ user, onClose }: { user?: UserInfo | undefined; onClose(): void }) {
  const [f, setF] = useState({ username: user?.username ?? "", password: "", role: user?.role ?? ("viewer" as Role) });
  const save = useAction(() => (user ? api("PATCH", `/users/${user.id}`, { role: f.role, ...(f.password ? { password: f.password } : {}) }) : api("POST", "/users", f)), { quiet: true, refresh: [["users"], ["session"]], done: user ? "Saved" : `${f.username} can sign in now`, onSuccess: onClose });
  return (
    <FormDialog title={user ? user.username : "Add a person"} submit={user ? "Save" : "Add"} busy={save.isPending} error={save.error?.message} onSubmit={() => save.mutate(undefined)} onClose={onClose}>
      {!user && <TextField label="User" value={f.username} onValue={(username) => setF({ ...f, username })} required autoCapitalize="none" />}
      <SelectField label="Role" value={f.role} onValue={(role) => setF({ ...f, role: role as Role })} options={roles} help={ROLE_ABOUT[f.role]} />
      <TextField label={user ? "New password" : "Password"} type="password" minLength={10} value={f.password} onValue={(password) => setF({ ...f, password })} required={!user} autoComplete="new-password" placeholder={user ? "Unchanged" : ""} help={user ? "Setting one signs them out everywhere" : "At least 10 characters"} />
    </FormDialog>
  );
}

function Users() {
  const { session } = useRepo();
  const list = useApi<UserInfo[]>(["users"], "/users");
  const [dialog, setDialog] = useState<UserInfo | "new" | null>(null);
  const [gone, setGone] = useState<UserInfo | null>(null);
  const remove = useAction((u: UserInfo) => api("DELETE", `/users/${u.id}`), { quiet: true, refresh: [["users"]], done: (_, u) => `${u.username} removed`, onSuccess: () => setGone(null) });
  return (
    <Panel flush title="People" actions={<Button kind="primary" icon={<UserPlus />} onClick={() => setDialog("new")}>Add a person</Button>}>
      {list.isPending ? <SkeletonRows n={3} /> : <DataTable rows={list.data ?? []} rowKey={(u) => u.id} cols={[
        { id: "u", head: "User", className: "name", cell: (u) => <>{u.username}{u.id === session.user?.id && <span className="muted"> (you)</span>}</>, sort: (u) => u.username },
        { id: "r", head: "Role", cell: (u) => ROLE_NAME[u.role] },
        { id: "a", head: "May", className: "soft", cell: (u) => ROLE_ABOUT[u.role] },
        { id: "l", head: "Last signed in", className: "nowrap", cell: (u) => (u.lastLoginAt ? instantAgo(u.lastLoginAt) : <span className="muted">never</span>) },
        { id: "x", head: "", num: true, className: "nowrap", cell: (u) => <><IconButton small label="Change role or password" onClick={() => setDialog(u)}><Pencil /></IconButton><IconButton small label="Remove" disabled={u.id === session.user?.id} onClick={() => setGone(u)}><Trash2 /></IconButton></> },
      ]} />}
      {dialog && <UserDialog user={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} />}
      {gone && <FormDialog danger title={`Remove ${gone.username}`} about="They are signed out at once. What they did stays in the audit log." submit="Remove" busy={remove.isPending} error={remove.error?.message} onSubmit={() => remove.mutate(gone)} onClose={() => setGone(null)} />}
    </Panel>
  );
}

function Tokens() {
  const list = useApi<TokenInfo[]>(["tokens"], "/tokens");
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: "", role: "viewer" as Role, days: "365" });
  const [value, setValue] = useState<{ name: string; value: string } | null>(null);
  const create = useAction(() => api<{ token: TokenInfo; value: string }>("POST", "/tokens", { name: f.name, role: f.role, days: f.days === "0" ? null : Number(f.days) }), { quiet: true, refresh: [["tokens"]], onSuccess: (r) => { setAdding(false); setValue({ name: r.token.name, value: r.value }); setF({ name: "", role: "viewer", days: "365" }); } });
  const revoke = useAction((t: TokenInfo) => api("DELETE", `/tokens/${t.id}`), { refresh: [["tokens"]], done: (_, t) => `${t.name} no longer works` });
  const add = <Button kind="primary" icon={<KeyRound />} onClick={() => setAdding(true)}>Create a token</Button>;
  return (
    <Panel flush title="API tokens" about="For Prometheus, calendars and scripts" actions={(list.data?.length ?? 0) > 0 && add}>
      {list.isPending ? <SkeletonRows n={3} /> : <DataTable rows={list.data ?? []} rowKey={(t) => t.id} empty={<Empty title="No token yet" actions={add}>A token lets a tool read, or with a higher role also start tasks.</Empty>} cols={[
        { id: "n", head: "Name", className: "name", cell: (t) => t.name },
        { id: "r", head: "Role", cell: (t) => ROLE_NAME[t.role] },
        { id: "u", head: "Last used", cell: (t) => (t.lastUsedAt ? instantAgo(t.lastUsedAt) : <span className="muted">never</span>) },
        { id: "e", head: "Expires", cell: (t) => (t.expiresAt === null ? <span className="muted">never</span> : Date.parse(t.expiresAt) < Date.now() ? <Status tone="off">Expired</Status> : instant(t.expiresAt).replace(/,.*/, "")) },
        { id: "b", head: "Created by", className: "soft", cell: (t) => t.createdBy },
        { id: "x", head: "", num: true, cell: (t) => <IconButton small label="Revoke" onClick={() => revoke.mutate(t)}><Trash2 /></IconButton> },
      ]} />}
      {adding && (
        <FormDialog title="Create a token" submit="Create" busy={create.isPending} error={create.error?.message} disabled={f.name.trim() === ""} onSubmit={() => create.mutate(undefined)} onClose={() => setAdding(false)}>
          <TextField label="Name" value={f.name} onValue={(name) => setF({ ...f, name })} placeholder="Prometheus" required maxLength={80} autoFocus />
          <div className="pair">
            <SelectField label="Role" value={f.role} onValue={(role) => setF({ ...f, role: role as Role })} options={roles} help={ROLE_ABOUT[f.role]} />
            <SelectField label="Works for" value={f.days} onValue={(days) => setF({ ...f, days })} options={[["30", "30 days"], ["90", "90 days"], ["365", "A year"], ["0", "As long as it is not revoked"]]} />
          </div>
        </FormDialog>
      )}
      {value && (
        <Dialog title={value.name} about="This is the only time the token is shown." onClose={() => setValue(null)}>
          <div className="body"><pre className="command">{value.value}</pre></div>
          <div className="foot"><span className="grow" /><Button icon={<Copy />} onClick={() => void copy(value.value, "Token copied")}>Copy</Button><Button kind="primary" onClick={() => setValue(null)}>Done</Button></div>
        </Dialog>
      )}
    </Panel>
  );
}

function Audit() {
  const { connections } = useRepo();
  const list = useApi<AuditEntry[]>(["audit"], "/audit?limit=500", { staleTime: 0 });
  return (
    <Panel flush title="Who changed what" about="Changes made here and through the API">
      {list.isPending ? <SkeletonRows /> : <DataTable rows={list.data ?? []} page={60} rowKey={(a) => String(a.id)} empty={<Empty title="Nothing yet" />} cols={[
        { id: "at", head: "When", className: "nowrap", cell: (a) => <span title={instantFull(a.at)}>{instant(a.at)}</span> },
        { id: "who", head: "Who", className: "name", cell: (a) => a.actor },
        { id: "what", head: "What", className: "nowrap", cell: (a) => a.action.replace(/^./, (c) => c.toUpperCase()) },
        { id: "on", head: "Repository", className: "soft nowrap", cell: (a) => connections.find((c) => c.id === a.connectionId)?.name },
        { id: "d", head: "Detail", className: "soft", cell: (a) => <span style={{ overflowWrap: "anywhere" }}>{a.detail}</span> },
      ]} />}
    </Panel>
  );
}

// ---- general -------------------------------------------------------------------------

function Password() {
  const [f, setF] = useState({ current: "", next: "" });
  const save = useAction(() => api("POST", "/session/password", f), { quiet: true, done: "Password changed", onSuccess: () => setF({ current: "", next: "" }) });
  return (
    <Panel title="Your password">
      <form className="fields narrow" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        <div className="pair"><TextField label="Current" type="password" value={f.current} onValue={(current) => setF({ ...f, current })} required autoComplete="current-password" /><TextField label="New" type="password" minLength={10} value={f.next} onValue={(next) => setF({ ...f, next })} required autoComplete="new-password" help="At least 10 characters" /></div>
        {save.error && <Notice tone="crit">{save.error.message}</Notice>}
        <div><Button type="submit" busy={save.isPending}>Change password</Button></div>
      </form>
    </Panel>
  );
}

interface About { version: string; publicUrl: string | null; dataDir?: string; suiteRoot?: string; node?: string; startedAt?: string }

function Retention({ days }: { days: number }) {
  const [v, setV] = useState(String(days));
  const save = useAction(() => api("PUT", "/settings", { taskRetentionDays: Number(v) }), { quiet: true, refresh: [["settings"]], done: "Saved" });
  return (
    <form className="fields narrow" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
      <div className="row" style={{ alignItems: "end" }}><TextField label="Keep reports, logs and task history for" type="number" min={1} max={3650} value={v} onValue={setV} required /><span className="muted" style={{ paddingBlockEnd: 8 }}>days</span><Button type="submit" busy={save.isPending} disabled={v === String(days) || v === ""}>Save</Button></div>
      {save.error && <Notice tone="crit">{save.error.message}</Notice>}
      <p className="muted small">The repository's own history is kept by its knobs, under Configuration.</p>
    </form>
  );
}

function General() {
  const { session, may } = useRepo();
  const theme = useTheme();
  const admin = may("admin");
  const about = useApi<About>(["about"], "/about").data;
  const settings = useApi<{ taskRetentionDays: number }>(["settings"], admin ? "/settings" : null).data;
  return (
    <>
      <Panel title="Appearance"><Segmented label="Theme" value={theme} onChange={setTheme} options={[["system", "Match the system"], ["light", "Light"], ["dark", "Dark"]]} /></Panel>
      {!session.desktop && <Password />}
      {settings && <Panel title="History"><Retention key={settings.taskRetentionDays} days={settings.taskRetentionDays} /></Panel>}
      {about && <Panel title="About"><dl className="facts narrow">
        <div><dt>Version</dt><dd>{about.version}</dd></div>
        {about.publicUrl && <div><dt>Address</dt><dd>{about.publicUrl}</dd></div>}
        {about.startedAt && <div><dt>Running since</dt><dd>{instant(about.startedAt)}</dd></div>}
        {about.dataDir && <div><dt>Data</dt><dd><code>{about.dataDir}</code></dd></div>}
        {about.suiteRoot && <div><dt>Suite scripts</dt><dd><code>{about.suiteRoot}</code></dd></div>}
        {about.node && <div><dt>Node.js</dt><dd>{about.node}</dd></div>}
      </dl></Panel>}
    </>
  );
}

export function Settings() {
  const { tab = "" } = useParams<{ tab?: string }>();
  const { session, may } = useRepo();
  const admin = may("admin");
  const tabs: [string, string][] = [["", "Repositories"], ...(admin && !session.desktop ? [["users", "People"] as [string, string]] : []), ...(admin ? [["tokens", "API tokens"], ["audit", "Audit log"]] as [string, string][] : []), ["general", "General"]];
  return (
    <div className="page">
      <PageHead title="Settings" lead="Repositories, people and access to this control center. What the suite judges by is under Configuration." />
      <Tabs label="Settings" at={tab} base="/settings" tabs={tabs} />
      {tab === "users" && admin ? <Users /> : tab === "tokens" && admin ? <Tokens /> : tab === "audit" && admin ? <Audit /> : tab === "general" ? <General /> : <Connections />}
    </div>
  );
}
