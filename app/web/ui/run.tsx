import { useMemo, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import type { ParamField, TaskInfo, TaskKindInfo } from "../../shared/domain.ts";
import { useRows, useRun } from "../lib/repo.tsx";
import { Check, FormDialog, SelectField, TextField } from "./kit.tsx";

export type ParamValues = Record<string, unknown>;
export const defaultParams = (k: TaskKindInfo): ParamValues => Object.fromEntries(k.params.map((f) => [f.name, f.default]));

/** The form of a task kind: the server's own parameter list, one control per field. */
export function ParamFields({ kind, value, onChange }: { kind: TaskKindInfo; value: ParamValues; onChange(v: ParamValues): void }) {
  const { rows: containers } = useRows("containers", {}, { allDatabases: true, optional: true });
  const wantsTablespace = kind.params.some((f) => f.type === "tablespace");
  const { rows: tablespaces } = useRows("tablespaces", {}, { enabled: wantsTablespace, optional: true });
  const set = (name: string, v: unknown) => onChange({ ...value, [name]: v });
  const databases = useMemo(() => [...new Map(containers.map((c) => [c.target_name, c.target_name])).values()].sort(), [containers]);
  const field = (f: ParamField) => {
    const v = value[f.name];
    const help = f.help;
    switch (f.type) {
      case "target": return <SelectField key={f.name} label={f.label} value={String(v ?? "")} onValue={(x) => onChange({ ...value, [f.name]: x || null, ...("container" in value ? { container: null } : {}) })} options={[["", f.required ? "Choose one" : "Every database"], ...databases.map((d) => [d, d] as const)]} />;
      case "container": {
        const own = containers.filter((c) => c.con_name !== "" && (!value.target || c.target_name === value.target));
        return <SelectField key={f.name} label={f.label} value={String(v ?? "")} onValue={(x) => set(f.name, x || null)} options={[["", "Every container"], ...own.map((c) => [String(c.con_dbid), value.target ? c.con_name : c.db_pdb] as const)]} />;
      }
      case "tablespace": return (
        <div key={f.name}>
          <TextField label={f.label} value={String(v ?? "")} onValue={(x) => set(f.name, x || null)} list="run-tablespaces" required={f.required} mono help={help} />
          <datalist id="run-tablespaces">{[...new Set(tablespaces.map((t) => t.tablespace_name))].map((t) => <option key={t} value={t} />)}</datalist>
        </div>
      );
      case "choice": return <SelectField key={f.name} label={f.label} help={help} value={String(v ?? f.default)} onValue={(x) => set(f.name, x)} options={f.choices.map((c) => [c.value, c.label] as const)} />;
      case "flag": return <Check key={f.name} checked={v === true} onChange={(x) => set(f.name, x)} help={help}>{f.label}</Check>;
      case "number": return <TextField key={f.name} label={f.label} help={help} type="number" inputMode="numeric" min={f.min} max={f.max} value={v === null || v === undefined ? "" : String(v)} onValue={(x) => set(f.name, x === "" ? null : Number(x))} />;
      case "text": return <TextField key={f.name} label={f.label} help={help} required={f.required} value={String(v ?? "")} onValue={(x) => set(f.name, x || null)} />;
    }
  };
  const [pairs, rest] = [kind.params.filter((f) => f.type !== "flag"), kind.params.filter((f) => f.type === "flag")];
  return <><div className="pair">{pairs.map(field)}</div>{rest.map(field)}</>;
}

/** Ask for a kind's parameters, then start it and open the running task. */
export function RunDialog({ kind, initial, onClose, about, onStarted }: { kind: TaskKindInfo; initial?: ParamValues | undefined; onClose(): void; about?: ReactNode; onStarted?: (t: TaskInfo) => void }) {
  const [, go] = useLocation();
  const [params, setParams] = useState<ParamValues>(() => ({ ...defaultParams(kind), ...initial }));
  const run = useRun((t) => {
    onClose();
    if (onStarted) onStarted(t);
    else go(`/tasks/${t.id}`);
  });
  const missing = kind.params.some((f) => "required" in f && f.required && !params[f.name]);
  return (
    <FormDialog title={kind.title} about={about ?? kind.summary} submit={kind.group === "report" ? "Write report" : "Run"} busy={run.isPending} error={run.error?.message} disabled={missing} onSubmit={() => run.mutate({ kind: kind.kind, params })} onClose={onClose}>
      {kind.params.length > 0 && <ParamFields kind={kind} value={params} onChange={setParams} />}
    </FormDialog>
  );
}
