import { Play } from "lucide-react";
import { useState } from "react";
import { day, dbDate, DASH, pct, plural } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { useDbNow, useRepo, useRows, useRun, useTaskKinds, type Row } from "../lib/repo.tsx";
import { seriesPath } from "../lib/words.ts";
import { Button, cx, Empty, FormDialog, Menu, MenuItem, Notice, Panel, SearchBox, Segmented, SkeletonRows, Status, Tip } from "../ui/kit.tsx";
import { DataTable, ExportMenu, Named, PageHead, type Col } from "../ui/table.tsx";
import { RunDialog } from "../ui/run.tsx";
import { TaskTable } from "./jobs.tsx";
import { useTasks } from "../lib/repo.tsx";

interface Line {
  model: Row<"models"> | null;
  back: Row<"backtest"> | null;
  kind: string;
  dbid: number;
  con_dbid: number;
  series: string;
}

/** The registry files the DB CPU models under a kind of their own; every other view calls them CPU. */
const kindIn = (k: string) => (k === "DBCPU" ? "CPU" : k);

/** Two errors on one scale: the shorter bar forecast the held-back days better. A broken bar goes past the scale. */
function Duel({ regr, esm, top }: { regr: number | null; esm: number | null; top: number }) {
  if (regr === null && esm === null) return <span className="muted">not measured</span>;
  const bar = (v: number | null, c: string, name: string) => (
    <div className="duel-line"><span className="muted">{name}</span><span className="bar">{v !== null && <i className={cx(c, v === Math.min(regr ?? Infinity, esm ?? Infinity) && "best", v > top && "past")} style={{ inlineSize: `${Math.max(1.5, Math.min(100, (v / top) * 100))}%` }} />}</span><span className="num" title={v !== null && v >= 1000 ? pct(v) : undefined}>{v !== null && v >= 1000 ? ">999%" : pct(v, 1)}</span></div>
  );
  return <div className="duel">{bar(regr, "regr", "regression")}{bar(esm, "esm", "model")}</div>;
}

type Side = "model" | "even" | "regr";
type Show = "all" | "bad" | Side;
const SIDES: readonly { id: Side; name: string }[] = [{ id: "model", name: "The model is better" }, { id: "even", name: "About even" }, { id: "regr", name: "The regression is better" }];

/** The match so far: each side takes the room its wins earn. A side is a filter of the list below. */
function Score({ sides, show, onShow }: { sides: readonly { id: Side; name: string; n: number }[]; show: Show; onShow(side: Side): void }) {
  return (
    <div className="board-frame bleed"><div className="board score" role="group" aria-label="Who forecast the held-back days better">
      {sides.map((s) => (
        <button key={s.id} type="button" className={cx("side", s.id)} style={{ flexGrow: Math.max(s.n, 0.001) }} aria-pressed={show === s.id} disabled={s.n === 0} onClick={() => onShow(s.id)}>
          <strong>{s.n}</strong><span>{s.name}</span>
        </button>
      ))}
    </div></div>
  );
}

export function Models() {
  const { canWrite, may, scope } = useRepo();
  const now = useDbNow();
  const models = useRows("models");
  const backtest = useRows("backtest");
  const cfg = useRows("config");
  const names = useRows("containers");
  const kinds = useTaskKinds();
  const tasks = useTasks({ kind: "model.*", limit: 8 });
  const [dialog, setDialog] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [show, setShow] = useState<Show>("all");
  const drop = useRun();
  const maxAge = cfg.rows.find((k) => k.cfg_name === "esm_max_age_days")?.cfg_value ?? 7;
  const where = new Map(names.rows.map((c) => [`${c.dbid}|${c.con_dbid}`, c]));
  const lines = new Map<string, Line>();
  for (const m of models.rows.filter((x) => x.purpose === "FORECAST")) lines.set(`${kindIn(m.series_kind)}|${m.dbid}|${m.con_dbid}|${m.series_key}`, { model: m, back: null, kind: kindIn(m.series_kind), dbid: m.dbid, con_dbid: m.con_dbid, series: m.series_key });
  for (const b of backtest.rows) {
    const k = `${b.series_kind}|${b.dbid}|${b.con_dbid}|${b.series_key}`;
    const have = lines.get(k);
    if (have) have.back = b;
    else if (b.esm_mape !== null) lines.set(k, { model: null, back: b, kind: b.series_kind, dbid: b.dbid, con_dbid: b.con_dbid, series: b.series_key });
  }
  const age = (m: Row<"models"> | null) => (m?.trained_through && now ? Math.max(0, Math.floor((now.getTime() - dbDate(m.trained_through).getTime()) / 86_400_000)) : null);
  const bad = (l: Line) => l.model?.status === "FAILED" || (age(l.model) ?? 0) > maxAge;
  const all = [...lines.values()];
  const tie = cfg.rows.find((k) => k.cfg_name === "esm_auto_tie_pct")?.cfg_value ?? 0.25;
  const verdict = (l: Line): "model" | "regr" | "even" | null => {
    if (typeof l.back?.regr_mape !== "number" || typeof l.back.esm_mape !== "number") return null;
    const gain = l.back.regr_mape - l.back.esm_mape;
    return Math.abs(gain) < tie ? "even" : gain > 0 ? "model" : "regr";
  };
  const place = (l: Line) => { const c = where.get(`${l.dbid}|${l.con_dbid}`); return c ? (scope === null ? `${c.target_name}, ${c.con_name}` : c.con_name) : ""; };
  const rows = all.filter((l) => (show === "all" || (show === "bad" ? bad(l) : verdict(l) === show)) && (text === "" || `${l.series} ${place(l)}`.toLowerCase().includes(text.toLowerCase())));
  const errors = all.flatMap((l) => [l.back?.regr_mape, l.back?.esm_mape]).filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
  const usual = 2 * (errors[Math.floor(errors.length * 0.9)] ?? 1);
  const top = Math.min(100, Math.max(1, errors.findLast((v) => v <= usual) ?? 1));
  const kindOf = (k: string) => kinds.find((x) => x.kind === k);
  const failed = all.filter((l) => l.model?.status === "FAILED").length;
  const measured = all.filter((l) => verdict(l) !== null).length;
  const wins = (side: Side) => all.filter((l) => verdict(l) === side).length;
  const cols: Col<Line>[] = [
    { id: "name", head: "Series", className: "name", sort: (l) => l.series, cell: (l) => <Named href={seriesPath(l)} name={seriesName(l.kind, l.series)} where={place(l)} /> },
    { id: "state", head: "Model", sort: (l) => (l.model?.status === "FAILED" ? 0 : (age(l.model) ?? 999) > maxAge ? 1 : 2), cell: (l) => l.model === null ? <span className="muted">none</span> : l.model.status === "FAILED" ? <Tip text={l.model.last_error}><span><Status tone="crit">Failed</Status></span></Tip> : (age(l.model) ?? 0) > maxAge ? <Tip text={`Its data ends more than ${plural(maxAge, "day")} back, so nothing uses it any more`}><span><Status tone="warn">Too old</Status></span></Tip> : <Status tone="ok">In use</Status> },
    { id: "trained", head: "Trained", className: "nowrap", sort: (l) => l.model?.trained_at, first: "desc", cell: (l) => day(l.model?.trained_at) },
    { id: "type", head: "Season", className: "soft", cell: (l) => (l.model?.model_type ? (/ADDW|WINTER|SEASON/.test(l.model.model_type) ? "weekly" : "none") : DASH) },
    { id: "duel", head: "Error on days held back", sort: (l) => (l.back ? Math.max(l.back.regr_mape ?? 0, l.back.esm_mape ?? 0) : null), first: "desc", cell: (l) => <Duel regr={l.back?.regr_mape ?? null} esm={l.back?.esm_mape ?? null} top={top} /> },
    { id: "better", head: "Better", sort: verdict, cell: (l) => { const v = verdict(l); return v === "model" ? "Model" : v === "regr" ? "Regression" : <span className="muted">{v ? "About even" : DASH}</span>; } },
  ];
  return (
    <div className="page">
      <PageHead title={measured > 0 ? `Models win ${wins("model")}, regression ${wins("regr")}` : "Models"} lead="Exponential smoothing models trained inside the database, each measured against the plain regression on days neither has seen."
        actions={<>
          <ExportMenu sets={[["models", "Models"], ["backtest", "Backtest"], ["esm_compare", "Forecasts side by side"]]} />
          {canWrite && <Menu trigger={<Button kind="primary" icon={<Play />}>Train</Button>}>
            {kinds.filter((k) => k.group === "model" && k.kind !== "model.drop_all" && may(k.role)).map((k) => <MenuItem key={k.kind} onSelect={() => setDialog(k.kind)}>{k.title}</MenuItem>)}
            {may("admin") && <MenuItem danger onSelect={() => setDialog("model.drop_all")}>Drop all models</MenuItem>}
          </Menu>}
        </>} />
      {failed > 0 && <Notice tone="warn">{plural(failed, "model")} failed to train. The one from before stays in use until it is too old.</Notice>}
      {models.loading || backtest.loading ? <section className="panel"><SkeletonRows n={10} h={30} /></section> : all.length === 0 ? (
        <section className="panel"><Empty title="No model is trained" actions={canWrite && <Button kind="primary" icon={<Play />} onClick={() => setDialog("model.train_all")}>Train all models</Button>}>Every forecast works without one: the regression needs no training. Models add a second opinion that knows about weekly seasons. They want at least 120 days of history.</Empty></section>
      ) : <>
        {measured > 0 && <Score sides={SIDES.map((s) => ({ ...s, n: wins(s.id) }))} show={show} onShow={(v) => setShow(show === v ? "all" : v)} />}
        <div className="toolbar">
          <SearchBox value={text} onChange={setText} placeholder="Find a series" width={260} />
          <Segmented label="Show" value={show} onChange={setShow} options={[["all", `All ${all.length}`], ["bad", "Failed or too old"]]} />
        </div>
        <section className="panel"><DataTable rows={rows} cols={cols} rowKey={(l) => `${l.kind}|${l.dbid}|${l.con_dbid}|${l.series}`} href={seriesPath} page={50} sorted={["duel", "desc"]} empty={<Empty title="No model matches" />} /></section>
      </>}
      {(tasks.data?.length ?? 0) > 0 && <Panel title="Training runs" flush><TaskTable tasks={tasks.data!} empty="" /></Panel>}
      {dialog && dialog !== "model.drop_all" && kindOf(dialog) && <RunDialog kind={kindOf(dialog)!} onClose={() => setDialog(null)} />}
      {dialog === "model.drop_all" && <FormDialog danger title="Drop all models" about={`${plural(models.rows.length, "model")} of every database in this repository are deleted. Forecasts go on with the regression. Training builds them again.`} submit="Drop all models" busy={drop.isPending} error={drop.error?.message} onSubmit={() => drop.mutate({ kind: "model.drop_all" }, { onSuccess: () => setDialog(null) })} onClose={() => setDialog(null)} />}
    </div>
  );
}
