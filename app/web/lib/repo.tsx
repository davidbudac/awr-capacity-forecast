import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { roleAllows, type ConnectionInfo, type RepositoryStatus, type Role, type SessionInfo, type TaskInfo, type TaskKindInfo } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { api, query, Unread, useAction, useApi, type DatasetName } from "./api.ts";
import { dbDate } from "./format.ts";

interface Repo {
  session: SessionInfo;
  may(role: Role): boolean;
  connections: ConnectionInfo[];
  connection: ConnectionInfo | null;
  select(id: string): void;
  status: RepositoryStatus | undefined;
  /** How far this computer's clock is ahead of the database's wall clock, in ms. Null before the first answer. */
  ahead: number | null;
  /** One database of the fleet, or null for all of them. */
  scope: number | null;
  setScope(dbid: number | null): void;
  /** True when this person may change this repository. */
  canWrite: boolean;
}

const NONE: never[] = [];
const RepoContext = createContext<Repo | null>(null);
export function useRepo(): Repo {
  const r = useContext(RepoContext);
  if (!r) throw new Error("useRepo outside RepoProvider");
  return r;
}

const remember = (key: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    // Private windows may refuse storage; the choice then lasts as long as the page.
  }
};
const recall = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export function RepoProvider({ session, children }: { session: SessionInfo; children: ReactNode }) {
  const { data: known } = useApi<ConnectionInfo[]>(["connections"], "/connections");
  const connections = known ?? NONE;
  const [chosen, setChosen] = useState<string | null>(() => new URLSearchParams(location.search).get("connection") ?? recall("awrcap.connection"));
  const connection = connections.find((c) => c.id === chosen) ?? connections[0] ?? null;
  const [scope, setScopeState] = useState<number | null>(() => Number(recall("awrcap.scope")) || null);
  const { data: status, dataUpdatedAt } = useApi<RepositoryStatus>(["c", connection?.id, "status"], connection && `/connections/${connection.id}/status`, { refetchInterval: 60_000 });
  const ahead = status?.dbNow ? dataUpdatedAt - dbDate(status.dbNow).getTime() : null;
  const repo = useMemo<Repo>(() => {
    const role = session.user?.role ?? "viewer";
    return {
      session, connections, connection, status, ahead, scope,
      may: (need) => roleAllows(role, need),
      canWrite: roleAllows(role, "operator") && connection !== null && !connection.readOnly,
      select: (id) => {
        remember("awrcap.connection", id);
        remember("awrcap.scope", null);
        setChosen(id);
        setScopeState(null);
      },
      setScope: (dbid) => {
        remember("awrcap.scope", dbid === null ? null : String(dbid));
        setScopeState(dbid);
      },
    };
  }, [session, connections, connection, status, ahead, scope]);
  if (!known) return null;
  return <RepoContext.Provider value={repo}>{children}</RepoContext.Provider>;
}

/**
 * Rows of a dataset, narrowed to the chosen database when the rows carry a dbid. Rows that never
 * arrived throw to the page's boundary: a page without them would say "nothing is full". With
 * `optional` the caller goes on without.
 */
export function useRows<N extends DatasetName>(name: N, filters: Record<string, string | number> = {}, o: { limit?: number; enabled?: boolean; allDatabases?: boolean; optional?: boolean; columns?: readonly (keyof Rows[N] & string)[] } = {}) {
  const { connection, status, scope } = useRepo();
  const on = o.enabled !== false && connection !== null && status?.installed === true;
  const key = ["c", connection?.id, "data", name, filters, o.columns ?? null, o.limit ?? null];
  const q = useApi<Rows[N][]>(key, connection && `/connections/${connection.id}/data/${name}${query({ ...filters, limit: o.limit, columns: o.columns?.join(",") })}`, { enabled: on });
  const rows = useMemo(() => {
    const all = q.data ?? NONE;
    return scope === null || o.allDatabases ? all : all.filter((r) => !("dbid" in r) || r.dbid === scope || r.dbid === 0);
  }, [q.data, scope, o.allDatabases]);
  if (q.error && q.data === undefined && !o.optional) throw new Unread(q.error.message, key);
  return { rows, loading: connection !== null && (status === undefined || (q.isPending && on)), loaded: q.isSuccess };
}

export type Row<N extends DatasetName> = Rows[N];

/** The repository's clock, moving with ours: ages of database times are taken against it. */
export function useDbNow(): Date | null {
  const { ahead } = useRepo();
  const now = useNow(30_000);
  return ahead === null ? null : new Date(now - ahead);
}

/** This computer's clock, moving in steps of `everyMs`. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export const useTaskKinds = () => useApi<TaskKindInfo[]>(["task-kinds"], "/task-kinds", { staleTime: Infinity }).data ?? NONE;

export function useTasks(filter: { kind?: string; schedule?: string; state?: string; limit?: number } = {}) {
  const { connection } = useRepo();
  return useApi<TaskInfo[]>(["tasks", connection?.id, filter], connection && `/tasks${query({ connection: connection.id, ...filter })}`);
}

/** Start a task on the current connection. */
export function useRun(onStarted?: (t: TaskInfo) => void) {
  const { connection } = useRepo();
  return useAction((v: { kind: string; params?: Record<string, unknown> }) => api<TaskInfo>("POST", "/tasks", { connectionId: connection!.id, kind: v.kind, params: v.params ?? {} }), {
    refresh: [["tasks"]], ...(onStarted ? { onSuccess: onStarted } : { done: (t) => `Started: ${t.title}` }),
  });
}

/** The share of its limit at which a series other than CPU and tablespaces counts as full: its dates are for that day. */
export function useSeriesFull(): number {
  const { rows } = useRows("config");
  return rows.find((r) => r.cfg_name === "series_sat_pct")?.cfg_value ?? 90;
}

/** Forecast rows whose date means something: a good fit on data that still arrives. */
export const trusted = (f: { quality: string; is_current: number | string }) => f.quality === "OK" && (f.is_current === 1 || f.is_current === "Y");
export const fillDay = (f: { last_day: string | null; days_to_full: number | null }): Date | null =>
  f.last_day === null || f.days_to_full === null ? null : new Date(dbDate(f.last_day).getTime() + Math.floor(f.days_to_full) * 86_400_000);
