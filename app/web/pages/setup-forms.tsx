import { Trash2 } from "lucide-react";
import { useState } from "react";
import { api, query, useAction } from "../lib/api.ts";
import { useRepo, useRows, type Row } from "../lib/repo.tsx";
import { bytes } from "../lib/format.ts";
import { Button, Check, FormDialog, Segmented, SelectField, TextField } from "../ui/kit.tsx";

const GIB = 2 ** 30;
const numOr = (v: string) => (v.trim() === "" ? null : Number(v));
const text = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

/** Where a rule applies: everywhere, one database, one container. */
export function PlaceFields({ dbid, con, onChange, containers: withContainers = true }: { dbid: number; con: number; onChange(dbid: number, con: number): void; containers?: boolean }) {
  const { rows } = useRows("containers", {}, { allDatabases: true });
  const databases = [...new Map(rows.map((r) => [r.dbid, r.target_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  return (
    <div className="pair">
      <SelectField label="Database" value={String(dbid)} onValue={(v) => onChange(Number(v), 0)} options={[["0", "Every database"], ...databases.map(([d, n]) => [String(d), n] as const)]} />
      {withContainers && <SelectField label="Container" value={String(con)} disabled={dbid === 0} onValue={(v) => onChange(dbid, Number(v))} options={[["0", "Every container"], ...rows.filter((r) => r.dbid === dbid).map((r) => [String(r.con_dbid), r.con_name] as const)]} />}
    </div>
  );
}

export function OverrideDialog({ override, seed, onClose }: { override?: Row<"overrides"> | undefined; seed?: { dbid: number; con_dbid: number; tablespace_name: string }; onClose(): void }) {
  const { connection } = useRepo();
  const from = override ?? { dbid: 0, con_dbid: 0, tablespace_name: "", limit_bytes: null, exclude_flag: "N", note: null, dtf_warn: null, dtf_crit: null, nearfull_warn_pct: null, nearfull_crit_pct: null, ...seed };
  const [place, setPlace] = useState({ dbid: from.dbid, con: from.con_dbid });
  const [name, setName] = useState(from.tablespace_name);
  const [mode, setMode] = useState<"tune" | "exclude">(from.exclude_flag === "Y" ? "exclude" : "tune");
  const [limit, setLimit] = useState(from.limit_bytes ? String(from.limit_bytes / GIB) : "");
  const [note, setNote] = useState(from.note ?? "");
  const [t, setT] = useState({ dtf_warn: text(from.dtf_warn), dtf_crit: text(from.dtf_crit), nearfull_warn_pct: text(from.nearfull_warn_pct), nearfull_crit_pct: text(from.nearfull_crit_pct) });
  const { rows: tablespaces } = useRows("tablespaces", {}, { allDatabases: true });
  const base = `/connections/${connection!.id}/overrides`;
  const refresh = [["c", connection!.id, "data", "overrides"]];
  const save = useAction(() => api("PUT", base, {
    dbid: place.dbid, con_dbid: place.con, tablespace_name: name, exclude: mode === "exclude", note: note || null, limit_bytes: mode === "exclude" || limit === "" ? null : Math.round(Number(limit) * GIB),
    ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, mode === "exclude" ? null : numOr(v)])),
  }), { quiet: true, refresh, done: "Saved. The next refresh uses it.", onSuccess: onClose });
  const remove = useAction(() => api("DELETE", `${base}${query({ dbid: from.dbid, con_dbid: from.con_dbid, tablespace_name: from.tablespace_name })}`), { quiet: true, refresh, done: "Removed. The next refresh goes back to the defaults.", onSuccess: onClose });
  const threshold = (k: keyof typeof t, label: string, unit: string) => <TextField label={label} type="number" min={0} step="any" placeholder={`default ${unit}`} value={t[k]} onValue={(v) => setT({ ...t, [k]: v })} />;
  return (
    <FormDialog title={override ? `Settings for ${override.tablespace_name}` : "Tablespace settings"} about="A limit or thresholds of its own, or leave it out. Used from the next refresh on." submit="Save" busy={save.isPending} error={(save.error ?? remove.error)?.message} disabled={name.trim() === ""} onSubmit={() => save.mutate(undefined)} onClose={onClose}
      left={override && <Button kind="quiet" icon={<Trash2 />} busy={remove.isPending} onClick={() => remove.mutate(undefined)}>Remove</Button>}>
      <TextField label="Tablespace" mono required value={name} onValue={(v) => setName(v.toUpperCase())} disabled={override !== undefined} list="override-names" />
      <datalist id="override-names">{[...new Set(tablespaces.map((x) => x.tablespace_name))].map((x) => <option key={x} value={x} />)}</datalist>
      {!override && <PlaceFields dbid={place.dbid} con={place.con} onChange={(dbid, con) => setPlace({ dbid, con })} />}
      <Segmented label="What to do" value={mode} onChange={setMode} options={[["tune", "Set limits"], ["exclude", "Leave out of every forecast"]]} />
      {mode === "tune" && <>
        <TextField label="Real limit in GiB" type="number" min={0} step="any" value={limit} onValue={setLimit} placeholder="maxsize of its files" help={limit && Number(limit) > 0 ? `${bytes(Number(limit) * GIB)}. Use it when the disk ends before the maxsize does.` : "Empty: the maxsize AWR recorded"} />
        <div className="pair">{threshold("dtf_warn", "Warn, days before full", "days")}{threshold("dtf_crit", "Critical, days before full", "days")}</div>
        <div className="pair">{threshold("nearfull_warn_pct", "Warn at % used", "%")}{threshold("nearfull_crit_pct", "Critical at % used", "%")}</div>
      </>}
      <TextField label="Note" value={note} onValue={setNote} maxLength={200} placeholder="Why, for the next person" />
    </FormDialog>
  );
}

export function DiskDialog({ dbid, database, onClose }: { dbid: number; database: string; onClose(): void }) {
  const { connection } = useRepo();
  const { rows, loading } = useRows("disk_overrides", {}, { allDatabases: true });
  const have = rows.find((r) => r.dbid === dbid);
  if (loading) return null;
  return <DiskForm key={have?.set_at ?? ""} dbid={dbid} database={database} have={have} cid={connection!.id} onClose={onClose} />;
}
function DiskForm({ dbid, database, have, cid, onClose }: { dbid: number; database: string; have: Row<"disk_overrides"> | undefined; cid: string; onClose(): void }) {
  const [free, setFree] = useState(text(have?.free_gb));
  const [name, setName] = useState(have?.disk_name ?? "DATAFILES");
  const [note, setNote] = useState(have?.note ?? "");
  const refresh = [["c", cid, "data", "disk_overrides"]];
  const save = useAction(() => api("PUT", `/connections/${cid}/disks`, { dbid, disk_name: name, free_gb: numOr(free), note: note || null }), { quiet: true, refresh, done: "Saved. The next refresh uses it.", onSuccess: onClose });
  const remove = useAction(() => api("DELETE", `/connections/${cid}/disks/${dbid}`), { quiet: true, refresh, done: "Removed. Free space is read from the tablespaces again.", onSuccess: onClose });
  return (
    <FormDialog title={`Shared disk of ${database}`} about="How much the disk under the datafiles can still hand out. Without a figure it is read from the tablespaces' live ceilings." submit="Save" busy={save.isPending} error={(save.error ?? remove.error)?.message} onSubmit={() => save.mutate(undefined)} onClose={onClose}
      left={have && <Button kind="quiet" icon={<Trash2 />} busy={remove.isPending} onClick={() => remove.mutate(undefined)}>Remove</Button>}>
      <div className="pair">
        <TextField label="Free space in GiB" type="number" min={0} step="any" value={free} onValue={setFree} placeholder="read from the database" />
        <TextField label="Name" value={name} onValue={setName} maxLength={30} required help="A disk group or a mount point" />
      </div>
      <TextField label="Note" value={note} onValue={setNote} maxLength={200} placeholder="Where the figure comes from" />
    </FormDialog>
  );
}

export function FamilyDialog({ rule, onClose }: { rule?: Row<"family_rules"> | undefined; onClose(): void }) {
  const { connection } = useRepo();
  const [place, setPlace] = useState({ dbid: rule?.dbid ?? 0, con: rule?.con_dbid ?? 0 });
  const [regex, setRegex] = useState(rule?.name_regex ?? "");
  const [family, setFamily] = useState(rule?.family_name ?? "");
  const [exclude, setExclude] = useState(rule?.exclude_flag === "Y");
  const [note, setNote] = useState(rule?.note ?? "");
  const { rows: tablespaces } = useRows("tablespaces", {}, { allDatabases: true });
  const base = `/connections/${connection!.id}/family-rules`;
  const refresh = [["c", connection!.id, "data", "family_rules"]];
  const save = useAction(() => api("PUT", base, { dbid: place.dbid, con_dbid: place.con, name_regex: regex, family_name: exclude ? null : family, exclude, note: note || null }), { quiet: true, refresh, done: "Saved. The next refresh uses it.", onSuccess: onClose });
  const remove = useAction(() => api("DELETE", `${base}${query({ dbid: rule!.dbid, con_dbid: rule!.con_dbid, name_regex: rule!.name_regex })}`), { quiet: true, refresh, done: "Rule removed", onSuccess: onClose });
  let hits: string[] | null = null;
  try {
    const re = regex === "" ? null : new RegExp(regex);
    hits = re && [...new Set(tablespaces.filter((t) => (place.dbid === 0 || t.dbid === place.dbid) && (place.con === 0 || t.con_dbid === place.con) && re.test(t.tablespace_name)).map((t) => t.tablespace_name))];
  } catch {
    hits = null;
  }
  return (
    <FormDialog title={rule ? "Family rule" : "New family rule"} about="Tablespaces that belong together, one per period. The finished ones forecast the next one." submit="Save" busy={save.isPending} error={(save.error ?? remove.error)?.message} disabled={regex === "" || (!exclude && family.trim() === "")} onSubmit={() => save.mutate(undefined)} onClose={onClose}
      left={rule && <Button kind="quiet" icon={<Trash2 />} busy={remove.isPending} onClick={() => remove.mutate(undefined)}>Remove</Button>}>
      <TextField label="Tablespace names match" mono required value={regex} onValue={setRegex} disabled={rule !== undefined} placeholder="^SALES_[0-9]{4}$" help={hits ? (hits.length ? `Matches ${hits.slice(0, 4).join(", ")}${hits.length > 4 ? ` and ${hits.length - 4} more` : ""}` : "Matches no tablespace here") : "An Oracle regular expression"} />
      {!rule && <PlaceFields dbid={place.dbid} con={place.con} onChange={(dbid, con) => setPlace({ dbid, con })} />}
      <Check checked={exclude} onChange={setExclude} help="Use it when the names look like a family but are not one">Keep these out of any family</Check>
      {!exclude && <TextField label="Family name" required value={family} onValue={setFamily} maxLength={60} placeholder="SALES_#" />}
      <TextField label="Note" value={note} onValue={setNote} maxLength={200} />
    </FormDialog>
  );
}
