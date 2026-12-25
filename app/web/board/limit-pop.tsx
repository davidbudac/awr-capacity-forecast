import { ArrowRight, SlidersHorizontal } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { Link } from "wouter";
import { dbDate, day, gib, inDays, pct, perDay, plural, value } from "../lib/format.ts";
import { seriesName } from "../../shared/series.ts";
import { trusted, useRepo, useRows, type Row } from "../lib/repo.tsx";
import { quality, RELIABILITY, seriesPath } from "../lib/words.ts";
import { DiskDialog, OverrideDialog } from "../pages/setup-forms.tsx";
import { Button, Pop } from "../ui/kit.tsx";

type Facts = (readonly [string, ReactNode] | false | null | undefined)[];

/** Something with a limit, opened in place: how long it lasts, and the way to change that limit. */
function LimitPop({ trigger, title, about, facts, path, go, change, dialog }: { trigger: ReactElement; title: string; about: string; facts: Facts; path: string; go: string; change: string | null; dialog(close: () => void): ReactNode }) {
  const { canWrite } = useRepo();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  return (
    <>
      <Pop open={open} onOpenChange={setOpen} trigger={trigger} title={title} about={about}
        foot={<>{canWrite && change && <Button small icon={<SlidersHorizontal />} onClick={() => { setOpen(false); setEdit(true); }}>{change}</Button>}<Link className="btn small primary" href={path}>{go}<ArrowRight /></Link></>}>
        <dl className="facts">{facts.filter((f) => !!f).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </Pop>
      {edit && dialog(() => setEdit(false))}
    </>
  );
}

const when = (lastDay: string | null, days: number) => `${lastDay ? `${day(new Date(dbDate(lastDay).getTime() + Math.floor(days) * 86_400_000))}, ` : ""}${inDays(days)}`;

export function FitPop({ fit, database, trigger }: { fit: Row<"fit">; database: string; trigger: ReactElement }) {
  const track = useRows("track", {}, { optional: true });
  const past = track.rows.find((t) => t.kind === fit.kind && t.dbid === fit.dbid && t.con_dbid === fit.con_dbid && t.series === fit.series);
  const dated = trusted(fit) && fit.days_to_full !== null;
  return (
    <LimitPop trigger={trigger} title={seriesName(fit.kind, fit.series)} about={`${database}, ${fit.con_name}`} path={seriesPath(fit)} go="Open the forecast" change={fit.kind === "TBSPC" ? "Change its limit" : null}
      dialog={(close) => <OverrideDialog seed={{ dbid: fit.dbid, con_dbid: fit.con_dbid, tablespace_name: fit.series }} onClose={close} />}
      facts={[
        ["Now", fit.kind !== "TBSPC" ? pct(fit.pct) : fit.limit_value === null ? value(fit.value, fit.unit) : `${value(fit.value, fit.unit)} of ${value(fit.limit_value, fit.unit)}`],
        fit.slope_per_day !== null && fit.quality !== "FLAT" && ["Grows a day", perDay(fit.slope_per_day, fit.unit)],
        dated && ["Expected full", when(fit.last_day, fit.days_to_full!)],
        dated && fit.days_to_full_lo !== null && Math.floor(fit.days_to_full_lo) < Math.floor(fit.days_to_full!) && ["At worst", when(fit.last_day, fit.days_to_full_lo)],
        dated && !!fit.need_gib_90 && ["To last 90 days", `Add ${gib(Math.ceil(fit.need_gib_90))}${fit.add_by_day ? ` by ${day(fit.add_by_day)}` : ""}`],
        !dated && ["Forecast", quality(fit.quality).name],
        past && past.reliability !== "UNKNOWN" && ["Past forecasts", RELIABILITY[past.reliability]?.name ?? past.reliability],
      ]} />
  );
}

export function DiskPop({ disk, database, trigger }: { disk: Row<"disks">; database: string; trigger: ReactElement }) {
  return (
    <LimitPop trigger={trigger} title={`Disk ${disk.disk_name}`} about={`${database}, shared by all its tablespaces`} path="/tablespaces/disks" go="Open the disk" change="Set free space" dialog={(close) => <DiskDialog dbid={disk.dbid} database={database} onClose={close} />}
      facts={[
        ["Free", gib(disk.disk_free_gb)],
        ["Growing on it", plural(disk.n_growing ?? 0, "tablespace")],
        disk.disk_dtf !== null && ["Expected full", when(disk.newest_day, disk.disk_dtf)],
        disk.disk_dtf !== null && disk.disk_dtf_worst !== null && Math.floor(disk.disk_dtf_worst) < Math.floor(disk.disk_dtf) && ["At worst", when(disk.newest_day, disk.disk_dtf_worst)],
      ]} />
  );
}
