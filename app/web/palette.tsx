import { Command } from "cmdk";
import { CornerDownLeft, Database, HardDrive, LineChart, Play } from "lucide-react";
import { useState } from "react";
import { useLocation } from "wouter";
import { useRepo, useRows, useRun, useTaskKinds } from "./lib/repo.tsx";
import { seriesName } from "../shared/series.ts";
import { setTheme, useTheme } from "./lib/theme.ts";
import { seriesPath } from "./lib/words.ts";
import { NAV, THEMES } from "./shell.tsx";
import { RunDialog } from "./ui/run.tsx";

/** Every word typed must start a word of the entry, or at least be in it. Loose letters in order match too much here. */
function match(value: string, search: string, keywords: string[] = []): number {
  const name = value.toLowerCase();
  const all = `${name} ${keywords.join(" ").toLowerCase()}`;
  let score = 1;
  for (const w of search.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = (s: string) => (s.startsWith(w) || /[\s_.]/.test(s[s.indexOf(w) - 1] ?? "") ? 1 : 0.5);
    if (name.includes(w)) score *= at(name);
    else if (all.includes(w)) score *= 0.4 * at(all);
    else return 0;
  }
  return score;
}

/** Everything a page or a button can do, by name. */
export function Palette({ open, onClose }: { open: boolean; onClose(): void }) {
  const [, go] = useLocation();
  const { may, canWrite, connections, connection, select, setScope, scope } = useRepo();
  const kinds = useTaskKinds();
  const [q, setQ] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const { rows: fits } = useRows("fit", {}, { enabled: open, optional: true });
  const { rows: containers } = useRows("containers", {}, { allDatabases: true, optional: true });
  const theme = useTheme();
  const run = useRun((t) => go(`/tasks/${t.id}`));
  const close = () => { setQ(""); onClose(); };
  const then = (f: () => void) => () => { close(); f(); };
  const kind = kinds.find((k) => k.kind === asking);
  const databases = [...new Map(containers.map((c) => [c.dbid, c.target_name])).entries()];
  const writes = new Set(["operation", "model", "setup"]);
  return (
    <>
      <Command.Dialog open={open} onOpenChange={(o) => { if (!o) close(); }} label="Search and commands" filter={match} overlayClassName="overlay" contentClassName="palette" loop>
        <Command.Input value={q} onValueChange={setQ} placeholder="Page, tablespace, report or action" />
        <Command.List>
          <Command.Empty>Nothing matches</Command.Empty>
          <Command.Group heading="Go to">
            {NAV.flatMap((g) => g.items).map(({ path, label, icon: Icon, words }) => <Command.Item key={path} value={`${label} page`} keywords={words.split(" ")} onSelect={then(() => go(path))}><Icon />{label}</Command.Item>)}
          </Command.Group>
          <Command.Group heading="Run">
            {kinds.filter((k) => may(k.role) && (canWrite || !writes.has(k.group))).map((k) => <Command.Item key={k.kind} value={`${k.title} run`} keywords={[k.kind, k.group]} onSelect={then(() => (k.params.length || k.kind === "model.drop_all" ? setAsking(k.kind) : run.mutate({ kind: k.kind })))}><Play />{k.title}</Command.Item>)}
          </Command.Group>
          {(databases.length > 1 || connections.length > 1) && (
            <Command.Group heading="Look at">
              {scope !== null && <Command.Item value="All databases" onSelect={then(() => setScope(null))}><Database />All databases</Command.Item>}
              {databases.length > 1 && databases.filter(([d]) => d !== scope).map(([d, n]) => <Command.Item key={d} value={`${n} database`} onSelect={then(() => setScope(d))}><Database />{n}</Command.Item>)}
              {connections.filter((c) => c.id !== connection?.id).map((c) => <Command.Item key={c.id} value={`${c.name} repository`} onSelect={then(() => select(c.id))}><Database />{c.name}<span className="muted">repository</span></Command.Item>)}
            </Command.Group>
          )}
          {q.length > 1 && (
            <Command.Group heading="Series">
              {fits.map((f) => <Command.Item key={`${f.kind}${f.dbid}${f.con_dbid}${f.series}`} value={`${seriesName(f.kind, f.series)} ${f.db_name} ${f.con_name} ${f.series}`} onSelect={then(() => go(seriesPath(f)))}>{f.kind === "TBSPC" ? <HardDrive /> : <LineChart />}{seriesName(f.kind, f.series)}<span className="muted">{f.db_name}, {f.con_name}</span></Command.Item>)}
            </Command.Group>
          )}
          <Command.Group heading="Theme">
            {THEMES.filter(([t]) => t !== theme).map(([t, label, icon]) => <Command.Item key={t} value={`${label} theme`} onSelect={then(() => setTheme(t))}>{icon}{label}</Command.Item>)}
          </Command.Group>
        </Command.List>
        <div className="hint"><CornerDownLeft /> to open, Esc to close</div>
      </Command.Dialog>
      {kind && <RunDialog kind={kind} onClose={() => setAsking(null)} />}
    </>
  );
}
