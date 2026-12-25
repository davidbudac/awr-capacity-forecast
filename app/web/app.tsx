import { Component, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Link, Route, Switch, useLocation } from "wouter";
import type { SessionInfo } from "../shared/domain.ts";
import { onServerEvent, openEvents, Unread, useApi } from "./lib/api.ts";
import { RepoProvider, useRepo } from "./lib/repo.tsx";
import { Alerts } from "./pages/alerts.tsx";
import { Anomalies } from "./pages/anomalies.tsx";
import { Login, Setup } from "./pages/auth.tsx";
import { Configuration } from "./pages/configuration.tsx";
import { Gate, NotRead } from "./pages/gate.tsx";
import { Health } from "./pages/health.tsx";
import { Integrations } from "./pages/integrations.tsx";
import { Jobs } from "./pages/jobs.tsx";
import { Memory } from "./pages/memory.tsx";
import { Models } from "./pages/models.tsx";
import { Reports } from "./pages/reports.tsx";
import { Room } from "./pages/room.tsx";
import { Runway } from "./pages/runway.tsx";
import { Schedules } from "./pages/schedules.tsx";
import { SeriesPage } from "./pages/series.tsx";
import { Settings } from "./pages/settings.tsx";
import { Tablespaces } from "./pages/tablespaces.tsx";
import { Targets } from "./pages/targets.tsx";
import { TaskPage } from "./pages/task.tsx";
import { Workload } from "./pages/workload.tsx";
import { Palette } from "./palette.tsx";
import { Shell } from "./shell.tsx";
import { Button, Empty, Notice } from "./ui/kit.tsx";
import { toast } from "./ui/toast.tsx";

/** A page that throws must not take the navigation with it. */
class Boundary extends Component<{ at: string; children: ReactNode }, { error: Error | null; at: string }> {
  override state = { error: null as Error | null, at: this.props.at };
  static getDerivedStateFromError = (error: Error) => ({ error });
  static getDerivedStateFromProps = (p: { at: string }, s: { at: string }) => (p.at === s.at ? null : { error: null, at: p.at });
  override render() {
    if (this.state.error instanceof Unread) return <NotRead error={this.state.error} onRead={() => this.setState({ error: null })} />;
    return this.state.error ? <div className="page"><Notice tone="crit" action={<Button small onClick={() => location.reload()}>Reload</Button>}>This page failed to draw. {this.state.error.message}</Notice></div> : this.props.children;
  }
}

function Pages() {
  const [at, go] = useLocation();
  const { select } = useRepo();
  const [jump, setJump] = useState(false);
  useEffect(() => { window.scrollTo(0, 0); }, [at]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      setJump((o) => !o);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  /** A path of the app that may name the repository it is about. */
  const open = useEffectEvent((path: string) => {
    const to = new URL(path, location.href);
    const connection = to.searchParams.get("connection");
    if (connection) select(connection);
    go(to.pathname);
  });
  useEffect(() => {
    const close = openEvents();
    const off = onServerEvent((e) => {
      if (e.type === "alert") toast.alert(e.severity === "CRIT" ? "crit" : "warn", `${e.title}\n${e.message}`, { label: "Open alerts", run: () => open(`/alerts?connection=${e.connectionId}`) });
    });
    window.awrcap?.onNavigate(open);
    return () => {
      off();
      close();
    };
  }, []);
  return (
    <Shell onJump={() => setJump(true)}>
      <Boundary at={at}><Gate><Switch>
        <Route path="/" component={Room} />
        <Route path="/runway" component={Runway} />
        <Route path="/alerts/:tab?" component={Alerts} />
        <Route path="/workload" component={Workload} />
        <Route path="/tablespaces/:tab?" component={Tablespaces} />
        <Route path="/anomalies" component={Anomalies} />
        <Route path="/memory" component={Memory} />
        <Route path="/jobs/:tab?" component={Jobs} />
        <Route path="/tasks/:id" component={TaskPage} />
        <Route path="/models" component={Models} />
        <Route path="/targets" component={Targets} />
        <Route path="/health" component={Health} />
        <Route path="/reports" component={Reports} />
        <Route path="/schedules" component={Schedules} />
        <Route path="/integrations/:tab?" component={Integrations} />
        <Route path="/configuration/:tab?" component={Configuration} />
        <Route path="/settings/:tab?" component={Settings} />
        <Route path="/series/:kind/:dbid/:con/:series" component={SeriesPage} />
        <Route><div className="page"><Empty title="There is no such page" actions={<Link className="btn" href="/">Go to the control room</Link>} /></div></Route>
      </Switch></Gate></Boundary>
      <Palette open={jump} onClose={() => setJump(false)} />
    </Shell>
  );
}

export function App() {
  const { data: session, error } = useApi<SessionInfo>(["session"], "/session", { staleTime: Infinity });
  if (error) return <div className="page"><Notice tone="crit">{error.message}</Notice></div>;
  if (!session) return null;
  if (!session.user) return session.setup ? <Setup asksCode={session.setup === "code"} /> : <Login />;
  return <RepoProvider session={session}><Pages /></RepoProvider>;
}
