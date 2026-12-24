import { FileSearch } from "lucide-react";
import { useState } from "react";
import { useLocation } from "wouter";
import { StackChart } from "../charts/stack.tsx";
import { bytes, day, dbDate, num, pct, plural, value } from "../lib/format.ts";
import { useRepo, useRows, useRun, type Row } from "../lib/repo.tsx";
import { Button, cx, Dot, Empty, Notice, Panel, Segmented, SkeletonRows, Status, Tag, type Tone } from "../ui/kit.tsx";
import { DataTable, ExportMenu, PageHead } from "../ui/table.tsx";

type Verdict = Row<"memory">;
const GRADE: Record<string, { name: string; tone: Tone }> = {
  UNDERSIZED: { name: "Too small", tone: "crit" }, OVERSIZED: { name: "Larger than needed", tone: "info" }, OK: { name: "Right", tone: "ok" }, INSUFFICIENT_EVIDENCE: { name: "Cannot tell yet", tone: "off" },
  THRASHING: { name: "Keeps resizing", tone: "warn" }, DRIFTING: { name: "Drifting", tone: "warn" },
};
/** The pools with a colour of their own; the small ones share the last. */
const POOLS = [{ component: "DEFAULT buffer cache", name: "buffer cache" }, { component: "shared pool", name: "shared pool" }, { component: "large pool", name: "large pool" }, { component: "In-Memory Area", name: "in-memory area" }] as const;
const KIND: Record<string, string> = { USAGE: "What was used", ADVISOR: "What Oracle's advisor says", SYMPTOM: "Signs of pressure", CONTEXT: "Worth knowing" };

/** Now and suggested on one scale: the gap between them is the change to make. */
function Sizes({ v, top }: { v: Verdict; top: number }) {
  if (v.current_bytes === null) return null;
  const w = (b: number) => `${Math.max(0.5, (b / top) * 100)}%`;
  const s = v.suggested_bytes;
  return (
    <div className="sizes" role="img" aria-label={`${v.current_size} now${s ? `, ${v.suggested_size} suggested` : ""}`}>
      <div className="bar"><i style={{ inlineSize: w(v.current_bytes) }} />{s !== null && <b className={s > v.current_bytes ? "more" : "less"} style={{ insetInlineStart: w(Math.min(s, v.current_bytes)), inlineSize: w(Math.abs(s - v.current_bytes)) }} />}</div>
      <span className="nowrap num">{bytes(v.current_bytes)}{s !== null && <span className="soft"> to {bytes(s)}</span>}</span>
    </div>
  );
}

function Instance({ dbid, instance }: { dbid: number; instance: number }) {
  const all = { allDatabases: true };
  const at = { dbid, instance_number: instance };
  const verdicts = useRows("memory", at, all).rows.toSorted((a, b) => a.area_rank - b.area_rank);
  const evidence = useRows("memory_evidence", at, all);
  const components = useRows("memory_components", at, all);
  const points = useRows("memory_points", at, all);
  const [, go] = useLocation();
  const run = useRun((t) => go(`/tasks/${t.id}`));
  const [open, setOpen] = useState<string | null>(null);
  const area = open ?? verdicts.find((v) => v.actionable === "Y")?.area ?? verdicts[0]?.area ?? null;
  const v0 = verdicts[0];
  const top = Math.max(...verdicts.flatMap((v) => [v.current_bytes ?? 0, v.suggested_bytes ?? 0]), 1);
  const mine = evidence.rows.filter((e) => e.area === area);
  const pools = components.rows.filter((c) => !/ Target$/.test(c.component));
  const days = [...new Set(points.rows.map((p) => p.ts))].sort();
  const size = new Map(points.rows.map((p) => [`${p.component}|${p.ts}`, p.bytes ?? 0]));
  const layer = (name: string, color: string, of: readonly { component: string }[]) => ({ name, color, values: days.map((d) => of.reduce((a, c) => a + (size.get(`${c.component}|${d}`) ?? 0), 0)) });
  const layers = [
    ...POOLS.map((p, i) => layer(p.name, `var(--cat-${i + 1})`, pools.filter((c) => c.component === p.component))),
    layer("other pools", "var(--cat-5)", pools.filter((c) => !POOLS.some((p) => p.component === c.component))),
  ].filter((l) => l.values.some((v) => v > 0));
  const picked = verdicts.find((v) => v.area === area);
  if (!v0) return null;
  return (
    <>
      <Panel flush title={`${v0.db_pdb.replace(/ \/ .*| CDB\$ROOT/, "")}, instance ${instance}`} about={v0.window_start ? `${v0.mem_mode ?? ""}, judged on ${plural(Math.round(v0.n_days ?? 0), "day")} from ${day(v0.window_start)} to ${day(v0.window_end)}` : (v0.mem_mode ?? "")}
        actions={<Button small icon={<FileSearch />} busy={run.isPending} onClick={() => run.mutate({ kind: "drill.memory", params: { target: String(dbid), instance } })}>Drill down</Button>}>
        <ul className="areas">
          {verdicts.map((v) => (
            <li key={v.area} data-on={v.area === area || undefined}>
              <button onClick={() => setOpen(v.area)} aria-pressed={v.area === area}>
                <span className="title"><span className="strong">{v.area_label}</span><Status tone={GRADE[v.grade]?.tone ?? "off"}>{GRADE[v.grade]?.name ?? v.grade}</Status></span>
                <Sizes v={v} top={top} />
                <span className="soft why">{v.headline}</span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="cols even">
        <Panel title={picked ? `Why: ${picked.area_label}` : "Evidence"} flush actions={picked?.suggested_param && <Tag tone="info"><span className="mono">{picked.suggested_param}</span></Tag>}>
          {evidence.loading ? <SkeletonRows /> : mine.length === 0 ? <Empty title="No evidence was collected">{picked?.reason_text}</Empty> : (
            <div className="evidence">
              {picked && (picked.exceeds_host_ram === "Y" || picked.exceeds_sga === "Y" || picked.exceeds_sga_max === "Y") && <Notice tone="warn">{picked.exceeds_host_ram === "Y" ? "The suggestion is more than this host has to give." : picked.exceeds_sga === "Y" ? "The suggestion does not fit into sga_target." : "The suggestion is above sga_max_size: raising it takes a restart."}</Notice>}
              {["SYMPTOM", "ADVISOR", "USAGE", "CONTEXT"].map((k) => { const own = mine.filter((e) => e.kind === k); return own.length > 0 && (
                <div key={k}><h3>{KIND[k]}</h3><ul>{own.map((e) => <li key={e.signal}><Dot tone={e.direction === "PRESSURE" || e.direction === "GROW" ? "warn" : e.direction === "SLACK" || e.direction === "SHRINK" ? "info" : "off"} /><span className="grow">{e.evidence_text ?? e.signal}</span>{e.value !== null && <span className="num nowrap muted">{value(e.value, e.unit)}</span>}</li>)}</ul></div>
              ); })}
            </div>
          )}
        </Panel>
        <Panel title="Where the SGA goes" flush>
          {points.loading ? <SkeletonRows /> : days.length < 2 ? <Empty title="No component history yet" /> : <div style={{ padding: "0 20px 8px" }}><StackChart unit="BYTES" days={days.map(dbDate)} layers={layers} total="SGA pools" /></div>}
          {pools.length > 0 && <DataTable rows={pools} rowKey={(c) => c.component} page={6} cols={[
            { id: "c", head: "Component", className: "name", cell: (c) => c.component }, { id: "now", head: "Now", num: true, className: "nowrap", cell: (c) => bytes(c.current_bytes) }, { id: "of", head: "Share", num: true, cell: (c) => pct(c.pct_of_total) },
            { id: "range", head: "Range", num: true, className: "nowrap soft", cell: (c) => (c.min_bytes === c.max_bytes ? "steady" : `${bytes(c.min_bytes)} to ${bytes(c.max_bytes)}`) }, { id: "ops", head: "Resizes", num: true, cell: (c) => num(c.n_ops ?? 0) },
          ]} />}
        </Panel>
      </div>
    </>
  );
}

export function Memory() {
  const { scope } = useRepo();
  const memory = useRows("memory");
  const names = useRows("containers");
  const [chosen, setChosen] = useState<string>("");
  const places = [...new Map(memory.rows.map((v) => [`${v.dbid}|${v.instance_number}`, v])).entries()];
  const key = places.some(([k]) => k === chosen) ? chosen : (places.toSorted(([, a], [, b]) => Number(memory.rows.some((v) => v.dbid === b.dbid && v.actionable === "Y")) - Number(memory.rows.some((v) => v.dbid === a.dbid && v.actionable === "Y")))[0]?.[0] ?? "");
  const [dbid, instance] = key.split("|").map(Number);
  const act = memory.rows.filter((v) => v.actionable === "Y").length;
  const label = (k: string) => { const [d, i] = k.split("|").map(Number); return `${names.rows.find((c) => c.dbid === d)?.target_name ?? d}${places.filter(([p]) => p.startsWith(`${d}|`)).length > 1 ? ` ${i}` : ""}`; };
  return (
    <div className="page">
      <PageHead title="Memory" lead={memory.loading ? "\u00a0" : `SGA and PGA sizes judged by what the instance did, not by a rule of thumb. ${act ? `${plural(act, "size")} should change${scope === null && places.length > 1 ? " across these databases" : ""}.` : "Nothing should change."}`} actions={<ExportMenu sets={[["memory", "Verdicts"], ["memory_evidence", "Evidence"], ["memory_components", "Components"]]} />} />
      {memory.loading || names.loading ? <section className="panel"><SkeletonRows n={7} h={30} /></section> : places.length === 0 ? <section className="panel"><Empty title="No memory history yet">The verdicts need the memory views of AWR. The reader's grants from target/prepare.sql include them.</Empty></section> : <>
        {places.length > 1 && <div className="toolbar"><Segmented label="Database" value={key} onChange={setChosen} options={places.map(([k]) => [k, <span key={k} className={cx("row")}>{memory.rows.some((v) => `${v.dbid}|${v.instance_number}` === k && v.actionable === "Y") && <Dot tone="warn" />}{label(k)}</span>] as const)} /></div>}
        <Instance key={key} dbid={dbid!} instance={instance!} />
      </>}
    </div>
  );
}
