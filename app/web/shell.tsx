import { Activity, Bell, Cable, CalendarClock, ChartGantt, ChartScatter, ChartSpline, Check, ChevronsUpDown, FileText, HardDrive, LoaderCircle, LogOut, Menu as MenuIcon, MemoryStick, Monitor, Moon, RefreshCw, Search, Server, Settings, SlidersHorizontal, Stethoscope, Sun, Waypoints, Workflow } from "lucide-react";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { isDone, type TaskInfo } from "../shared/domain.ts";
import { api, queryClient, useAction } from "./lib/api.ts";
import { ago, dbDate, duration } from "./lib/format.ts";
import { useDbNow, useRepo, useRows, useRun, useTasks } from "./lib/repo.tsx";
import { setTheme, useTheme, type Theme } from "./lib/theme.ts";
import { Mark } from "./ui/mark.tsx";
import { Button, cx, IconButton, Menu, MenuItem, MenuSeparator, MenuTitle, Meter, Tip } from "./ui/kit.tsx";

export interface NavEntry {
  path: string;
  label: string;
  icon: ComponentType;
  /** Words people may type for it in the command palette. */
  words: string;
  /** Its rows belong to databases, so the database picker narrows them. */
  scoped?: true;
}
export const NAV: { title: string | null; items: NavEntry[] }[] = [
  { title: null, items: [
    { path: "/", label: "Control room", icon: Waypoints, words: "overview home board running switches collect refresh pipeline" },
    { path: "/runway", label: "Runway", icon: ChartGantt, words: "days to full deadlines limits forecast", scoped: true },
    { path: "/alerts", label: "Alerts", icon: Bell, words: "acknowledge open events", scoped: true },
  ] },
  { title: "Capacity", items: [
    { path: "/tablespaces", label: "Tablespaces", icon: HardDrive, words: "disk shared family storage growth", scoped: true },
    { path: "/workload", label: "Workload", icon: Activity, words: "cpu sessions processes redo iops temp undo asm", scoped: true },
    { path: "/anomalies", label: "Anomalies", icon: ChartScatter, words: "noise spikes shifts", scoped: true },
    { path: "/memory", label: "Memory", icon: MemoryStick, words: "sga pga buffer cache shared pool advisor", scoped: true },
  ] },
  { title: "Operations", items: [
    { path: "/jobs", label: "Jobs", icon: Workflow, words: "scheduler nightly collect task history runs" },
    { path: "/models", label: "Models", icon: ChartSpline, words: "ml esm train backtest oml", scoped: true },
    { path: "/targets", label: "Targets", icon: Server, words: "databases links collect fleet" },
    { path: "/health", label: "Health", icon: Stethoscope, words: "doctor check privileges" },
  ] },
  { title: "Delivery", items: [
    { path: "/reports", label: "Reports", icon: FileText, words: "html briefing text csv drill" },
    { path: "/schedules", label: "Schedules", icon: CalendarClock, words: "cron recurring" },
    { path: "/integrations", label: "Integrations", icon: Cable, words: "email slack teams pagerduty webhook prometheus calendar api rules channels" },
  ] },
  { title: "Setup", items: [
    { path: "/configuration", label: "Configuration", icon: SlidersHorizontal, words: "knobs thresholds overrides families" },
    { path: "/settings", label: "Settings", icon: Settings, words: "connections users tokens audit" },
  ] },
];

const active = (at: string, path: string) => (path === "/" ? at === "/" : at === path || at.startsWith(`${path}/`));

function Sidebar({ open, onNavigate }: { open: boolean; onNavigate(): void }) {
  const [at] = useLocation();
  const { rows: alerts } = useRows("alerts", {}, { optional: true });
  const crit = alerts.filter((a) => a.severity === "CRIT").length;
  const warn = alerts.filter((a) => a.severity === "WARN").length;
  return (
    <aside className="sidebar" data-open={open || undefined}>
      <Link href="/" className="brand" onClick={onNavigate}><Mark />AWR Capacity</Link>
      {NAV.map((g) => (
        <nav key={g.title ?? ""} className="nav" aria-label={g.title ?? "Main"}>
          {g.title && <div className="title">{g.title}</div>}
          {g.items.map(({ path, label, icon: Icon }) => (
            <Link key={path} href={path} onClick={onNavigate} aria-current={active(at, path) ? "page" : undefined}>
              <Icon />{label}
              {path === "/alerts" && crit + warn > 0 && <span className={cx("count", crit ? "crit" : "warn")} aria-label={`${crit} critical, ${warn} warnings`}>{crit || warn}</span>}
            </Link>
          ))}
        </nav>
      ))}
      {at !== "/" && <div className="bottom"><RunningTasks onNavigate={onNavigate} /></div>}
    </aside>
  );
}

/** Seconds a task has been going, ticking while it runs. */
export function useElapsed(t: TaskInfo | null | undefined): number | null {
  const [now, setNow] = useState(Date.now());
  const running = t?.state === "running";
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [running]);
  if (!t?.startedAt) return null;
  return Math.max(0, ((t.endedAt ? Date.parse(t.endedAt) : now) - Date.parse(t.startedAt)) / 1000);
}

export function TaskProgress({ task }: { task: TaskInfo }) {
  const sec = useElapsed(task);
  if (isDone(task.state)) return null;
  const share = sec !== null && task.expectedSec ? Math.min(96, (sec / task.expectedSec) * 100) : null;
  return (
    <div className="stack" style={{ gap: 5 }}>
      {share !== null && <Meter value={share} tone="run" label={`About ${Math.round(share)}% done`} />}
      <span className="muted tiny">
        {task.state === "queued" ? "Waiting for its turn" : `${duration(sec)}${task.expectedSec ? ` of about ${duration(task.expectedSec)}` : ""}${task.progress ? `, ${task.progress.done} ${task.progress.label}` : ""}`}
      </span>
    </div>
  );
}

function RunningTasks({ onNavigate }: { onNavigate(): void }) {
  const { data = [] } = useTasks({ state: "queued,running", limit: 20 });
  const first = data.find((t) => t.state === "running") ?? data[0];
  if (!first) return null;
  return (
    <div className="running">
      <Link className="card" href={`/tasks/${first.id}`} onClick={onNavigate}>
        <span className="row"><LoaderCircle className={first.state === "running" ? "spin" : ""} /><span className="truncate strong">{first.title}</span></span>
        <TaskProgress task={first} />
      </Link>
      {data.length > 1 && <Link className="more" href="/jobs/tasks" onClick={onNavigate}>{data.length - 1} more in the queue</Link>}
    </div>
  );
}

function ConnectionPicker() {
  const { connections, connection, select } = useRepo();
  if (!connection) return null;
  const name = <><span className="truncate">{connection.name}</span>{connection.readOnly && <span className="tag hide-small" title="Nothing in this repository can be changed or started from here">Read-only</span>}</>;
  if (connections.length === 1) return <span className="picker" style={{ cursor: "default" }}>{name}</span>;
  return (
    <Menu align="start" trigger={<button className="picker">{name}<ChevronsUpDown /></button>}>
      <MenuTitle>Repositories</MenuTitle>
      {connections.map((c) => <MenuItem key={c.id} onSelect={() => select(c.id)} after={c.id === connection.id && <Check />}>{c.name}</MenuItem>)}
    </Menu>
  );
}

function ScopePicker() {
  const { scope, setScope } = useRepo();
  const { rows } = useRows("containers", {}, { allDatabases: true, optional: true });
  const targets = [...new Map(rows.map((r) => [r.dbid, r.target_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  useEffect(() => {
    if (scope !== null && targets.length > 0 && !targets.some(([d]) => d === scope)) setScope(null);
  });
  if (targets.length < 2) return targets[0] ? <><span className="slash hide-small">/</span><span className="picker hide-small" style={{ cursor: "default" }}>{targets[0][1]}</span></> : null;
  const name = targets.find(([d]) => d === scope)?.[1] ?? "All databases";
  return (
    <>
      <span className="slash hide-small">/</span>
      <Menu align="start" trigger={<button className="picker"><span className="truncate">{name}</span><ChevronsUpDown /></button>}>
        <MenuItem onSelect={() => setScope(null)} after={scope === null && <Check />}>All databases</MenuItem>
        <MenuSeparator />
        {targets.map(([d, t]) => <MenuItem key={d} onSelect={() => setScope(d)} after={d === scope && <Check />}>{t}</MenuItem>)}
      </Menu>
    </>
  );
}

function Freshness() {
  const { status, canWrite } = useRepo();
  const now = useDbNow();
  const run = useRun();
  const { data: busy = [] } = useTasks({ state: "queued,running", limit: 20 });
  if (!status?.installed) return null;
  const last = status.lastOkRun;
  const refreshing = status.lastRun?.status === "RUNNING" || busy.some((t) => t.kind === "op.refresh" || t.kind === "op.update");
  const age = last && now ? now.getTime() - dbDate(last.endedAt ?? last.startedAt).getTime() : null;
  return (
    <span className="row">
      <Tip side="bottom" text={last ? `Every page shows refresh run ${last.runId}` : "Nothing has been computed yet"}>
        <span className={cx("small hide-small nowrap", age !== null && age > 36 * 3600_000 ? "t-warn" : "muted")}>{refreshing ? "Refreshing" : last ? `Refreshed ${ago(age)}` : "Never refreshed"}</span>
      </Tip>
      {canWrite && <IconButton label={status.hasRepo ? "Collect and refresh now" : "Refresh now"} disabled={refreshing || run.isPending} onClick={() => run.mutate({ kind: status.hasRepo ? "op.update" : "op.refresh" })}><RefreshCw className={refreshing ? "spin" : ""} /></IconButton>}
    </span>
  );
}

export const THEMES: [Theme, string, ReactNode][] = [["system", "Match the system", <Monitor key="m" />], ["light", "Light", <Sun key="s" />], ["dark", "Dark", <Moon key="d" />]];

function PersonMenu() {
  const { session } = useRepo();
  const theme = useTheme();
  const [, go] = useLocation();
  const logout = useAction(() => api("POST", "/logout"), { onSuccess: () => { queryClient.clear(); location.assign("/"); } });
  const name = session.user?.username ?? "";
  return (
    <Menu trigger={<button className="avatar" aria-label={`Signed in as ${name}`}>{session.desktop ? <Settings size={16} /> : name.slice(0, 2)}</button>}>
      {!session.desktop && <MenuTitle>{name}, {session.user?.role}</MenuTitle>}
      {THEMES.map(([t, label, icon]) => <MenuItem key={t} icon={icon} onSelect={() => setTheme(t)} after={theme === t && <Check />}>{label}</MenuItem>)}
      <MenuSeparator />
      <MenuItem icon={<Settings />} onSelect={() => go("/settings")}>Settings</MenuItem>
      {!session.desktop && <MenuItem icon={<LogOut />} onSelect={() => logout.mutate(undefined)}>Sign out</MenuItem>}
    </Menu>
  );
}

export function Shell({ onJump, children }: { onJump(): void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [at] = useLocation();
  const scoped = at.startsWith("/series/") || NAV.some((g) => g.items.some((i) => i.scoped && active(at, i.path)));
  const mac = /Mac/.test(navigator.platform);
  return (
    <div className="shell">
      <Sidebar open={open} onNavigate={() => setOpen(false)} />
      {open && <div className="overlay only-small" style={{ zIndex: 60 }} onClick={() => setOpen(false)} />}
      <div>
        <header className="topbar">
          <Button className="only-small" kind="quiet" icon={<MenuIcon />} aria-label="Menu" onClick={() => setOpen(true)} />
          <ConnectionPicker />
          {scoped && <ScopePicker />}
          <span className="grow" />
          <Freshness />
          <button className="jump" onClick={onJump} aria-label="Search and commands"><Search /><span>Search or run</span><kbd className="kbd">{mac ? "⌘K" : "Ctrl K"}</kbd></button>
          <PersonMenu />
        </header>
        <main id="main">{children}</main>
      </div>
    </div>
  );
}
