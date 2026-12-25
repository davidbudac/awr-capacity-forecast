import { ArrowRight, RotateCw } from "lucide-react";
import { notifyManager, useIsFetching } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import type { ConnectionInfo, RepositoryStatus, TaskInfo } from "../../shared/domain.ts";
import { api, queryClient, useAction, type Unread } from "../lib/api.ts";
import { useRepo, useRun, useTasks } from "../lib/repo.tsx";
import { TaskProgress } from "../shell.tsx";
import { useConnectionForm } from "../ui/connection.tsx";
import { Button, Empty, Notice, SkeletonRows } from "../ui/kit.tsx";


const OWNER = `sqlplus / as sysdba
ALTER SESSION SET CONTAINER = pdb1;
DEFINE owner_pw = <a password>
@create_owner.sql`;

/** quickstart.sh and install.sh make an owner nobody can log in as, unless they are given a password. */
const OWNER_PASSWORD = `sqlplus / as sysdba
ALTER SESSION SET CONTAINER = pdb1;
ALTER USER awrcap IDENTIFIED BY "<a password>";`;

/** The first connection. Everything after it can be done from here. */
function FirstConnection() {
  const { may } = useRepo();
  const form = useConnectionForm();
  const save = useAction(() => api<ConnectionInfo>("POST", "/connections", form.body), { quiet: true, refresh: [["connections"]], done: "Connected" });
  if (!may("admin")) return <div className="page"><Empty title="No repository is connected">An administrator connects one under Settings.</Empty></div>;
  return (
    <div className="page start">
      <div className="headline"><h1>Connect the repository</h1><p className="lead">The database schema that holds the capacity suite, or will hold it. The databases it watches are added later.</p></div>
      <div className="cols">
        <form className="panel" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
          <div className="body fields">{form.fields}{save.error && <Notice tone="crit">{save.error.message}</Notice>}</div>
          <div className="foot row"><Button busy={form.probe.isPending} disabled={!form.ready} onClick={() => form.probe.mutate(undefined)}>Test</Button><span className="grow" /><Button type="submit" kind="primary" busy={save.isPending} disabled={!form.ready}>Connect</Button></div>
        </form>
        <aside className="stack loose">
          <div className="stack"><h2>Installed with quickstart.sh?</h2><p className="soft">It makes the owner AWRCAP without a password, so nobody can log in as it (ORA-01017). Give it one as SYSDBA, then connect as it here.</p><pre className="command">{OWNER_PASSWORD}</pre></div>
          <div className="stack"><h2>Nothing installed yet?</h2><p className="soft">The suite needs a schema of its own, in a pluggable database or a non-CDB. Create the owner once as SYSDBA from the suite's directory, connect as it here, and install from the next page.</p><pre className="command">{OWNER}</pre></div>
          <div className="stack"><h2>What happens to the databases</h2><p className="soft">The suite reads AWR and writes only to its own tables in this schema. A watched database gets one read-only user.</p></div>
        </aside>
      </div>
    </div>
  );
}

function Installing({ task }: { task: TaskInfo }) {
  return (
    <div className="page"><section className="panel">
      <Empty title="Installing the suite" actions={<Link className="btn" href={`/tasks/${task.id}`}>Follow it<ArrowRight /></Link>}><p>Its views and packages are being rebuilt. The pages come back by themselves when it is done.</p><TaskProgress task={task} /></Empty>
    </section></div>
  );
}

function NotInstalled() {
  const { status, connection, may } = useRepo();
  const [, go] = useLocation();
  const run = useRun((t) => go(`/tasks/${t.id}`));
  return (
    <div className="page"><section className="panel">
      <Empty title={`${status?.schema} holds no suite yet`} actions={may("admin") && !connection?.readOnly && <Button kind="primary" busy={run.isPending} onClick={() => run.mutate({ kind: "setup.install" })}>Install it here</Button>}>
        {`The installer creates the suite's tables, views and packages in ${status?.schema} on ${status?.containerName ?? status?.dbName}. It needs a few minutes and an owner made by create_owner.sql. ${may("admin") ? "" : "An administrator can start it."}`}
      </Empty>
    </section></div>
  );
}

/** Pages that show what a refresh computed. Before one, "nothing is open" would only mean nothing was looked at. */
const COMPUTED = ["/runway", "/tablespaces", "/workload", "/anomalies", "/memory", "/series"];
/** An install empties what the pages above read, but not the alerts of the last refresh. */
const notComputed = (at: string, s: RepositoryStatus) => (within(at, "/alerts") ? s.lastOkRun === null : s.snapshotRunId === null && COMPUTED.some((p) => within(at, p)));
const within = (at: string, path: string) => at === path || (path !== "/" && at.startsWith(`${path}/`));

function NotComputed({ status }: { status: RepositoryStatus }) {
  const { canWrite } = useRepo();
  const run = useRun();
  const refreshing = status.lastRun?.status === "RUNNING";
  return (
    <div className="page">
      <Empty title={refreshing ? "A refresh is running" : status.lastOkRun ? "Waiting for the next refresh" : "Nothing has been computed yet"}
        actions={<>{canWrite && !refreshing && <Button kind="primary" busy={run.isPending} onClick={() => run.mutate({ kind: status.hasRepo ? "op.update" : "op.refresh" })}>{status.hasRepo ? "Collect and refresh" : "Refresh"}</Button>}<Link className="btn" href="/">Watch it in the control room</Link></>}>
        {refreshing ? "It turns the collected AWR history into forecasts, anomalies and alerts. The pages fill in by themselves when it ends."
          : status.lastOkRun ? "An install rebuilds the views and clears what was computed from them. The copies, models and alert history are kept. It takes a few minutes per database."
          : "The repository is installed. A refresh turns the collected AWR history into forecasts, anomalies and alerts. It takes a few minutes per database."}
      </Empty>
    </div>
  );
}

const RETRY_MS = 15_000;

/** In place of a page whose figures never arrived. It reads them again by itself and gives the page back. */
export function NotRead({ error, onRead }: { error: Unread; onRead(): void }) {
  const busy = useIsFetching({ queryKey: error.key, exact: true }) > 0;
  const again = useCallback(async () => {
    const q = queryClient.getQueryCache().find({ queryKey: error.key });
    await Promise.resolve(q?.fetch()).then(onRead, () => {});
  }, [error, onRead]);
  useEffect(() => {
    const t = setInterval(() => void again(), RETRY_MS);
    return () => clearInterval(t);
  }, [again]);
  return (
    <div className="page"><section className="panel"><Empty title="This page could not be read" actions={<><Button kind="primary" icon={<RotateCw />} busy={busy} onClick={() => void again()}>Try again</Button><Link className="btn" href="/health">Check the repository</Link></>}>{error.message}</Empty></section></div>
  );
}

/** Figures that are on screen but could not be read again. */
function Stale() {
  const { connection } = useRepo();
  const id = connection?.id;
  const cache = queryClient.getQueryCache();
  const error = useSyncExternalStore(
    useCallback((changed) => cache.subscribe(notifyManager.batchCalls(changed)), [cache]),
    () => cache.findAll({ queryKey: ["c", id, "data"], type: "active" }).find((q) => q.state.status === "error" && q.state.data !== undefined)?.state.error ?? null,
  );
  return error && <div className="page stale"><Notice tone="crit" action={<Button small onClick={() => void queryClient.invalidateQueries({ queryKey: ["c", id] })}>Try again</Button>}>These figures may be out of date, reading them again failed. {error.message}</Notice></div>;
}

function NotWatched({ status }: { status: RepositoryStatus }) {
  return status.watchError && <div className="page stale"><Notice tone="crit">New alerts are not delivered and pages do not update by themselves, reading what changed fails. {status.watchError}</Notice></div>;
}

const FREE = ["/settings", "/integrations", "/tasks", "/jobs/tasks"];

/** Pages about a repository need one that answers. The others do not. */
export function Gate({ children }: { children: ReactNode }) {
  const [at] = useLocation();
  const { connection, status } = useRepo();
  const installing = (useTasks({ kind: "setup.install", state: "queued,running" }).data ?? [])[0];
  if (FREE.some((p) => within(at, p))) return children;
  if (!connection) return <FirstConnection />;
  if (!status) return <div className="page"><section className="panel"><SkeletonRows /></section></div>;
  if (!status.reachable) {
    return (
      <div className="page"><section className="panel"><Empty title={`${connection.name} does not answer`} actions={<><Button kind="primary" icon={<RotateCw />} onClick={() => void queryClient.invalidateQueries({ queryKey: ["c", connection.id] })}>Try again</Button><Link className="btn" href="/settings">Check the connection</Link></>}>{status.error}</Empty></section></div>
    );
  }
  if (installing) return <Installing task={installing} />;
  if (!status.installed) return <NotInstalled />;
  if (notComputed(at, status)) return <NotComputed status={status} />;
  return <><NotWatched status={status} /><Stale />{children}</>;
}
