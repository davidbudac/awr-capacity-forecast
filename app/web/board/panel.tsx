import { useMemo } from "react";
import { useRepo, useRows } from "../lib/repo.tsx";
import { plural } from "../lib/format.ts";
import { cx } from "../ui/kit.tsx";
import { isAcked, RANK, WINDOWS, windowOf, windowState, type Lit, type State } from "./windows.ts";

const SMALL = 7;

export function AlertPanel({ states, lit, onLit }: { states: readonly State[]; lit: Lit | null; onLit(l: Lit | null): void }) {
  const { scope } = useRepo();
  const { rows: containers } = useRows("containers");
  const live = useMemo(() => states.filter((a) => a.state !== "RESOLVED"), [states]);
  const databases = [...new Map(containers.map((c) => [c.dbid, c.target_name])).entries()].map(([dbid, name]) => ({ dbid, name, own: live.filter((a) => a.dbid === dbid) }))
    .sort((a, b) => Math.min(9, ...a.own.map((x) => RANK[x.cur_severity]!)) - Math.min(9, ...b.own.map((x) => RANK[x.cur_severity]!)) || b.own.length - a.own.length || a.name.localeCompare(b.name));
  const small = databases.length > SMALL;
  const shown = small ? databases.filter((d) => d.own.length > 0) : databases;
  const quiet = databases.length - shown.length;
  const toggle = (l: Lit) => onLit(lit && lit.dbid === l.dbid && lit.window === l.window ? null : l);
  return (
    <div className={cx("board panel-board", small && "small")} role="group" aria-label="Alerts by database and condition">
      {small && <div className="heads" aria-hidden><span />{WINDOWS.map((w) => <span key={w.id}>{w.name}</span>)}</div>}
      {shown.map((d) => {
        const open = d.own.filter((a) => !isAcked(a)).length;
        return (
          <div className="unit" key={d.dbid}>
            <button className={cx("plate", scope !== null && "still")} aria-pressed={lit?.dbid === d.dbid && lit.window === null} onClick={() => toggle({ dbid: d.dbid, window: null })}><b className="truncate">{d.name}</b><span>{open ? `${open} open` : d.own.length ? "All acknowledged" : "Quiet"}</span></button>
            {WINDOWS.map((w) => {
              const s = windowState(d.own.filter((a) => windowOf(a.kind) === w.id));
              const says = s.tone === "off" ? "nothing open" : `${s.count} ${s.acked ? "acknowledged" : { crit: "critical or less", warn: "warning or less", info: "to know" }[s.tone]}`;
              return <button key={w.id} className={cx("window", s.tone, s.acked && "acked")} disabled={s.tone === "off"} aria-pressed={lit?.dbid === d.dbid && lit.window === w.id} aria-label={`${w.name} on ${d.name}: ${says}`} onClick={() => toggle({ dbid: d.dbid, window: w.id })}><b>{s.tone === "off" ? "" : s.count}</b><span>{w.name}</span></button>;
            })}
          </div>
        );
      })}
      {quiet > 0 && <p className="quiet">{plural(quiet, "more database")} without an alert</p>}
    </div>
  );
}
