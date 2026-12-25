import { QueryClient, useMutation, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import type { ChangeTopic, ServerEvent } from "../../shared/domain.ts";
import type { Rows } from "../../shared/rows.ts";
import { toast } from "../ui/toast.tsx";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function api<T = void>(method: Method, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    method, headers: { "x-awrcap": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError(0, "offline", "The control center server does not answer");
  });
  if (r.status === 204) return undefined as T;
  const text = await r.text();
  if (r.ok) return JSON.parse(text) as T;
  let error = { code: "http", message: `The server answered ${r.status}` };
  try {
    error = JSON.parse(text).error ?? error;
  } catch {
    // A proxy's own error page: the status says enough.
  }
  if (r.status === 401 && error.code === "signed_out") void queryClient.invalidateQueries({ queryKey: ["session"] });
  throw new ApiError(r.status, error.code, error.message);
}

export const query = (params: Record<string, string | number | boolean | null | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000, gcTime: 15 * 60_000, refetchOnWindowFocus: false,
      retry: (n, e) => n < 2 && e instanceof ApiError && (e.status === 0 || e.status === 503),
    },
  },
});

/** Hooks with one key share one query and its path, so a hook that only waits passes `enabled: false`, never another path. */
export function useApi<T>(key: readonly unknown[], path: string | null, options: Partial<UseQueryOptions<T, ApiError>> & { enabled?: boolean } = {}) {
  return useQuery<T, ApiError>({ queryKey: key, queryFn: () => api<T>("GET", path!), ...options, enabled: path !== null && options.enabled !== false });
}

/** A page's figures never arrived. The page's boundary shows it and reads `key` again. */
export class Unread extends Error {
  readonly key: readonly unknown[];
  constructor(message: string, key: readonly unknown[]) {
    super(message);
    this.key = key;
  }
}

/** A write, with the outcome said in a toast. The error stays on the mutation for a form to show it in place. */
export function useAction<V, T = unknown>(run: (v: V) => Promise<T>, o: { done?: string | ((r: T, v: V) => string); quiet?: boolean; refresh?: readonly unknown[][]; /** Pending until the page shows the outcome: a switch must not jump back in between. */ settle?: boolean; onSuccess?: (r: T, v: V) => void } = {}) {
  return useMutation<T, ApiError, V>({
    mutationFn: run,
    onSuccess: (r, v) => {
      const read = (o.refresh ?? []).map((queryKey) => queryClient.invalidateQueries({ queryKey }));
      if (o.done) toast.done(typeof o.done === "string" ? o.done : o.done(r, v));
      o.onSuccess?.(r, v);
      return o.settle ? Promise.all(read) : undefined;
    },
    onError: (e) => {
      if (!o.quiet) toast.failed(e.message);
    },
  });
}

// ---- pushed changes -------------------------------------------------------

export type DatasetName = keyof Rows;

/** Datasets whose rows change with a topic. "run" replaces every snapshot, so it reloads them all. */
const TOPIC_DATA: Record<Exclude<ChangeTopic, "run" | "jobs">, DatasetName[]> = {
  alerts: ["alerts", "alert_states", "alert_events"],
  targets: ["targets", "collect_log", "registry", "registry_dbids", "containers"],
  models: ["models"],
  config: ["config", "config_check", "overrides", "family_rules", "disk_overrides"],
};

type Listener = (e: ServerEvent) => void;
const listeners = new Set<Listener>();
export function onServerEvent(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function apply(e: ServerEvent) {
  if (e.type === "task") {
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    queryClient.setQueryData(["task", e.task.id], e.task);
    if (e.task.scheduleId) void queryClient.invalidateQueries({ queryKey: ["schedules"] });
  } else if (e.type === "changed") {
    const at = ["c", e.connectionId];
    void queryClient.invalidateQueries({ queryKey: [...at, "status"] });
    for (const t of e.topics) {
      if (t === "run") void queryClient.invalidateQueries({ queryKey: [...at, "data"] });
      else if (t === "jobs") void queryClient.invalidateQueries({ queryKey: [...at, "jobs"] });
      else for (const d of TOPIC_DATA[t]) void queryClient.invalidateQueries({ queryKey: [...at, "data", d] });
    }
  }
  for (const l of listeners) l(e);
}

/**
 * One event stream per window, and only while it is seen: a browser opens six connections to a host at
 * most over HTTP/1.1, and forgotten tabs would use them up. EventSource reconnects by itself. What was
 * missed while there was no stream is fetched again.
 */
export function openEvents(): () => void {
  let source: EventSource | null = null;
  let missed = false;
  const close = () => {
    source?.close();
    source = null;
    missed = true;
  };
  const follow = () => {
    if (document.hidden) return close();
    if (source) return;
    source = new EventSource("/api/v1/events");
    source.onmessage = (m) => {
      const e = JSON.parse(m.data as string) as ServerEvent;
      if (e.type !== "hello") return apply(e);
      if (missed) void queryClient.invalidateQueries();
      missed = false;
    };
    source.onerror = () => {
      missed = true;
    };
  };
  follow();
  document.addEventListener("visibilitychange", follow);
  return () => {
    document.removeEventListener("visibilitychange", follow);
    close();
  };
}
