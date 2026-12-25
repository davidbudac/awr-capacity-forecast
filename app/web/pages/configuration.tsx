import { Pencil, Plus, RotateCcw } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { useParams } from "wouter";
import { api, useAction } from "../lib/api.ts";
import { bytes } from "../lib/format.ts";
import { KNOB_GROUPS, knobText, MODES, type Knob } from "../lib/knobs.ts";
import { useRepo, useRows, useRun, type Row } from "../lib/repo.tsx";
import { Button, Check, cx, Empty, IconButton, Notice, Panel, SearchBox, SkeletonRows, Switch, Tag } from "../ui/kit.tsx";
import { DataTable, ExportMenu, PageHead, Tabs } from "../ui/table.tsx";
import { DiskDialog, FamilyDialog, OverrideDialog } from "./setup-forms.tsx";

const KNOWN = new Set(KNOB_GROUPS.flatMap((g) => Object.keys(g.knobs)));
const HIDDEN = new Set(["suite_version"]);

function shown(k: Knob, v: number): string {
  const f = k.form;
  if (f.type === "flag") return v ? "on" : "off";
  if (f.type === "choice") return f.options.find((o) => o[0] === v)?.[1] ?? String(v);
  if (f.type === "modes") return MODES.filter(([bit]) => v & bit).map(([, t]) => t.toLowerCase()).join(" and ") || "none";
  return f.unit?.startsWith("bytes") ? `${bytes(v)}${f.unit.slice(5)}` : `${v}${f.unit ? ` ${f.unit}` : ""}`;
}

function Control({ id, k, value, onChange, disabled }: { id: string; k: Knob; value: string; onChange(v: string): void; disabled: boolean }) {
  const f = k.form;
  const v = Number(value);
  if (f.type === "flag") return <Switch checked={v === 1} onChange={(on) => onChange(on ? "1" : "0")} label={k.name} disabled={disabled} />;
  if (f.type === "choice") return <select id={id} className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={k.name}>{f.options.map(([o, t]) => <option key={o} value={o}>{t}</option>)}</select>;
  if (f.type === "modes") return <fieldset disabled={disabled} aria-label={k.name}>{MODES.filter(([bit]) => f.hours || bit !== 4).map(([bit, t]) => <Check key={bit} checked={(v & bit) !== 0} onChange={(on) => onChange(String(on ? v | bit : v & ~bit))}>{t}</Check>)}</fieldset>;
  return <span className="unit"><input id={id} className="input num" type="number" step="any" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={k.name} />{f.unit && <span className="muted small">{f.unit.startsWith("bytes") ? `${f.unit}, ${bytes(v)}` : f.unit}</span>}</span>;
}

function Knobs() {
  const { connection, canWrite, may } = useRepo();
  const cfg = useRows("config");
  const check = useRows("config_check");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [changed, setChanged] = useState(false);
  const find = useDeferredValue(q.trim().toLowerCase());
  const run = useRun();
  const save = useAction((values: Record<string, number>) => api("PATCH", `/connections/${connection!.id}/config`, { values }), {
    quiet: true, refresh: [["c", connection?.id, "data", "config"], ["c", connection?.id, "data", "config_check"]], done: "Saved. The next refresh judges with it.", onSuccess: () => setDraft({}),
  });
  const staged = Object.keys(draft).length;
  useEffect(() => {
    if (staged === 0) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [staged]);
  if (cfg.loading) return <section className="panel"><SkeletonRows n={12} /></section>;
  const by = new Map(cfg.rows.map((r) => [r.cfg_name, r]));
  const bad = new Map(check.rows.filter((r) => r.status !== "OK").map((r) => [r.knob, r.reason ?? r.status.toLowerCase()]));
  const other = cfg.rows.filter((r) => !KNOWN.has(r.cfg_name) && !HIDDEN.has(r.cfg_name));
  const groups = [...KNOB_GROUPS, ...(other.length ? [{ id: "other", title: "Other", about: "Knobs this version of the control center has no form for", knobs: Object.fromEntries(other.map((r) => [r.cfg_name, { name: r.cfg_name, form: { type: "number" } } satisfies Knob])) }] : [])];
  const set = (r: Row<"config">, v: string) => setDraft((d) => {
    const { [r.cfg_name]: _, ...rest } = d;
    return v !== "" && Number(v) === r.cfg_value ? rest : { ...rest, [r.cfg_name]: v };
  });
  const list = groups.map((g) => ({ ...g, rows: Object.entries(g.knobs).flatMap(([key, k]) => {
    const r = by.get(key);
    const hit = r && (!find || `${key} ${k.name} ${r.cfg_desc} ${g.title}`.toLowerCase().includes(find)) && (!changed || r.cfg_value !== r.cfg_default || key in draft);
    return hit ? [{ key, k, r }] : [];
  }) })).filter((g) => g.rows.length);
  const off = cfg.rows.filter((r) => !HIDDEN.has(r.cfg_name) && r.cfg_value !== r.cfg_default).length;
  return (
    <>
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder="Find a knob" width={280} /><Check checked={changed} onChange={setChanged}>Only those off their default ({off})</Check><span className="grow" /><ExportMenu sets={[["config", "Knobs"]]} /></div>
      {bad.size > 0 && <Notice tone="crit">{bad.size === 1 ? "One knob is" : `${bad.size} knobs are`} out of range: {[...bad.keys()].join(", ")}. Views built on them may return nothing.</Notice>}
      <div className="knobs">
        <nav aria-label="Groups">{list.map((g) => <a key={g.id} href={`#${g.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(g.id)?.scrollIntoView({ block: "start" }); }}>{g.title}</a>)}</nav>
        <div className="stack" style={{ gap: 20 }}>
          {list.length === 0 && <section className="panel"><Empty title={changed && !find ? "Everything is at its default" : `Nothing matches "${q}"`} /></section>}
          {list.map((g) => (
            <section key={g.id} id={g.id} className="panel">
              <div className="head"><div><h2>{g.title}</h2><p className="muted small">{g.about}</p></div></div>
              <ul>
                {g.rows.map(({ key, k, r }) => {
                  const now = draft[key] ?? String(r.cfg_value);
                  const moved = Number(now) !== r.cfg_default || now === "";
                  return (
                    <li key={key} data-draft={key in draft || undefined}>
                      <div><label className="strong" htmlFor={`k-${key}`}>{k.name}</label><p className="soft small">{knobText(r.cfg_desc)}</p><span className="muted small"><code>{key}</code>{moved && <>, default {shown(k, r.cfg_default)}</>}</span>{bad.has(key) && !(key in draft) && <p className="t-crit small">{bad.get(key)}</p>}</div>
                      <div className="control"><Control id={`k-${key}`} k={k} value={now} onChange={(v) => set(r, v)} disabled={!canWrite} />{moved && canWrite && <IconButton small label="Back to the default" onClick={() => set(r, String(r.cfg_default))}><RotateCcw /></IconButton>}</div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
      {(staged > 0 || save.isSuccess) && (
        <div className="savebar" role="region" aria-label="Changes">
          {staged > 0 ? <>
            <div className="grow"><span className="strong">{staged === 1 ? "One change" : `${staged} changes`}</span>{save.error ? <span className="t-crit small" role="alert">{save.error.message}</span> : <span className="soft small truncate">{Object.entries(draft).map(([key, v]) => { const k = groups.find((g) => key in g.knobs)?.knobs[key]; return k && `${key}: ${shown(k, by.get(key)!.cfg_value)} to ${v === "" ? "..." : shown(k, Number(v))}`; }).join("; ")}</span>}</div>
            <Button onClick={() => { setDraft({}); save.reset(); }}>Discard</Button>
            <Button kind="primary" busy={save.isPending} disabled={Object.values(draft).includes("")} onClick={() => save.mutate(Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, Number(v)])))}>Save</Button>
          </> : <>
            <span className="grow">Saved. Alerts and forecasts change with the next refresh.</span>
            {may("operator") && <Button busy={run.isPending} onClick={() => { run.mutate({ kind: "op.refresh" }); save.reset(); }}>Refresh now</Button>}
            <Button kind="quiet" onClick={() => save.reset()}>Later</Button>
          </>}
        </div>
      )}
    </>
  );
}

/** Zero is the suite's wildcard for "any". */
function usePlace() {
  const { rows } = useRows("containers", {}, { allDatabases: true });
  return (dbid: number, con = 0) => {
    if (dbid === 0) return "Every database";
    const c = rows.find((r) => r.dbid === dbid && r.con_dbid === con);
    return c ? c.db_pdb : rows.find((r) => r.dbid === dbid)?.target_name ?? `DBID ${dbid}`;
  };
}

function Overrides() {
  const { rows, loading } = useRows("overrides");
  const { canWrite } = useRepo();
  const place = usePlace();
  const [dialog, setDialog] = useState<Row<"overrides"> | "new" | null>(null);
  const add = canWrite && <Button kind="primary" icon={<Plus />} onClick={() => setDialog("new")}>Set for a tablespace</Button>;
  const own = (r: Row<"overrides">) => [r.dtf_warn !== null && `warn ${r.dtf_warn} days before full`, r.dtf_crit !== null && `critical ${r.dtf_crit} days before`, r.nearfull_warn_pct !== null && `warn at ${r.nearfull_warn_pct}%`, r.nearfull_crit_pct !== null && `critical at ${r.nearfull_crit_pct}%`].filter(Boolean).join(", ");
  return (
    <Panel flush title="Tablespaces with settings of their own" about="A real limit, thresholds, or left out. The most specific entry wins." actions={rows.length > 0 && add}>
      {loading ? <SkeletonRows n={4} /> : <DataTable rows={rows} rowKey={(r) => `${r.dbid}/${r.con_dbid}/${r.tablespace_name}`} onRow={canWrite ? setDialog : undefined} empty={<Empty title="Every tablespace follows the knobs" actions={add}>Set a ceiling where the disk ends before the maxsize does, or leave a scratch tablespace out.</Empty>} cols={[
        { id: "t", head: "Tablespace", className: "name", cell: (r) => r.tablespace_name, sort: (r) => r.tablespace_name },
        { id: "p", head: "Where", cell: (r) => place(r.dbid, r.con_dbid) },
        { id: "l", head: "Limit", num: true, cell: (r) => r.limit_bytes === null ? "" : bytes(r.limit_bytes), sort: (r) => r.limit_bytes },
        { id: "o", head: "Settings", cell: (r) => r.exclude_flag === "Y" ? <Tag tone="off">Left out</Tag> : own(r) },
        { id: "n", head: "Note", className: "soft", cell: (r) => r.note },
      ]} />}
      {dialog && <OverrideDialog override={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} />}
    </Panel>
  );
}

function Families() {
  const { rows, loading } = useRows("family_rules");
  const { canWrite } = useRepo();
  const place = usePlace();
  const [dialog, setDialog] = useState<Row<"family_rules"> | "new" | null>(null);
  const add = canWrite && <Button kind="primary" icon={<Plus />} onClick={() => setDialog("new")}>New family rule</Button>;
  return (
    <Panel flush title="Family rules" about="Names with a month, quarter or year in them are found without a rule" actions={rows.length > 0 && add}>
      {loading ? <SkeletonRows n={4} /> : <DataTable rows={rows} rowKey={(r) => `${r.dbid}/${r.con_dbid}/${r.name_regex}`} onRow={canWrite ? setDialog : undefined} empty={<Empty title="Families are found by name alone" actions={add}>Add a rule where the names follow another pattern, or to keep a lookalike out.</Empty>} cols={[
        { id: "r", head: "Names match", cell: (r) => <code>{r.name_regex}</code> },
        { id: "f", head: "Family", className: "name", cell: (r) => r.exclude_flag === "Y" ? <Tag tone="off">Kept out</Tag> : r.family_name },
        { id: "p", head: "Where", cell: (r) => place(r.dbid, r.con_dbid) },
        { id: "n", head: "Note", className: "soft", cell: (r) => r.note },
      ]} />}
      {dialog && <FamilyDialog rule={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} />}
    </Panel>
  );
}

function Disks() {
  const { canWrite } = useRepo();
  const { rows: overrides, loading } = useRows("disk_overrides");
  const { rows: containers } = useRows("containers");
  const databases = [...new Map(containers.map((r) => [r.dbid, r.target_name])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([dbid, name]) => ({ dbid, name, own: overrides.find((o) => o.dbid === dbid), any: overrides.find((o) => o.dbid === 0) }));
  const [dialog, setDialog] = useState<{ dbid: number; name: string } | null>(null);
  return (
    <Panel flush title="Shared disks" about="Free space under all datafiles of a database, where it cannot be read from the tablespaces' live ceilings">
      {loading ? <SkeletonRows n={4} /> : <DataTable rows={databases} rowKey={(r) => String(r.dbid)} empty={<Empty title="No database yet" />} cols={[
        { id: "d", head: "Database", className: "name", cell: (r) => r.name },
        { id: "f", head: "Free space", num: true, cell: (r) => { const f = (r.own ?? r.any)?.free_gb ?? null; return f === null ? <span className="muted">read from the database</span> : bytes(f * 2 ** 30); } },
        { id: "k", head: "Name", cell: (r) => (r.own ?? r.any)?.disk_name ?? <span className="muted">DATAFILES</span> },
        { id: "n", head: "Note", className: "soft", cell: (r) => (r.own ?? r.any)?.note },
        { id: "e", head: "", num: true, cell: (r) => canWrite && <IconButton small label="Edit" onClick={() => setDialog(r)}><Pencil /></IconButton> },
      ]} />}
      {dialog && <DiskDialog dbid={dialog.dbid} database={dialog.name} onClose={() => setDialog(null)} />}
    </Panel>
  );
}

export function Configuration() {
  const { tab = "" } = useParams<{ tab?: string }>();
  const { connection, may } = useRepo();
  return (
    <div className="page">
      <PageHead title="Configuration" lead="What the forecasts and alerts are judged by. It is stored in the repository, so reports, jobs and dashboards follow it too." />
      <Tabs label="Configuration" at={tab} base="/configuration" tabs={[["", "Knobs"], ["tablespaces", "Tablespaces"], ["families", "Families"], ["disks", "Shared disks"]]} />
      {may("operator") && connection?.readOnly && <Notice>This connection is read-only here. An administrator can change that under Settings.</Notice>}
      <div className={cx("stack")} style={{ gap: 20 }}>{tab === "tablespaces" ? <Overrides /> : tab === "families" ? <Families /> : tab === "disks" ? <Disks /> : <Knobs />}</div>
    </div>
  );
}
