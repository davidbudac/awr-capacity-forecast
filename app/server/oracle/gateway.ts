import oracledb, { type BindParameters, type Connection, type Pool } from "oracledb";
import type { ConnectionSecret, Store } from "../store/store.ts";
import { AppError, notFound, oracleMessage } from "../errors.ts";

export type Row = Record<string, string | number | null>;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * AWR times are the measured database's wall clock and carry no zone, so a DATE leaves here as
 * `YYYY-MM-DDTHH:MM:SS` with no suffix. The process runs with TZ=UTC (main.ts), which makes the
 * driver's Date hold exactly those fields.
 */
export function wallClock(d: Date | null): string | null {
  if (d === null) return null;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

const DATES = new Set<unknown>([oracledb.DB_TYPE_DATE, oracledb.DB_TYPE_TIMESTAMP, oracledb.DB_TYPE_TIMESTAMP_LTZ, oracledb.DB_TYPE_TIMESTAMP_TZ]);

/** Run and event ids have 17 and more digits, past what a JS number holds exactly. */
const LONG_ID = /(^|_)(RUN_ID|EVENT_ID)$|^RUN_(THEN|NOW)$/;

function fetchTypeHandler(meta: { dbType?: unknown; name: string }) {
  if (LONG_ID.test(meta.name)) return { type: oracledb.STRING };
  if (DATES.has(meta.dbType)) return { converter: wallClock as (v: unknown) => unknown };
  if (meta.dbType === oracledb.DB_TYPE_CLOB) return { type: oracledb.STRING };
  return undefined;
}

export interface Session {
  query(sql: string, binds?: BindParameters): Promise<Row[]>;
  /** One row, or null. */
  one(sql: string, binds?: BindParameters): Promise<Row | null>;
  exec(sql: string, binds?: BindParameters): Promise<{ rowsAffected: number; out: Record<string, unknown> }>;
  /** A PL/SQL call; returns what it printed with DBMS_OUTPUT. */
  call(plsql: string, binds?: BindParameters): Promise<{ output: string[]; out: Record<string, unknown> }>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  raw: Connection;
}

const lower = (row: Record<string, unknown>): Row => {
  const out: Row = {};
  for (const k in row) out[k.toLowerCase()] = row[k] as string | number | null;
  return out;
};

async function drainOutput(c: Connection): Promise<string[]> {
  const lines: string[] = [];
  for (;;) {
    const r = await c.execute<never>("BEGIN DBMS_OUTPUT.GET_LINES(:lines, :n); END;", {
      lines: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 32767, maxArraySize: 1000 },
      n: { dir: oracledb.BIND_INOUT, type: oracledb.NUMBER, val: 1000 },
    } as BindParameters);
    const out = r.outBinds as unknown as { lines: (string | null)[]; n: number };
    lines.push(...out.lines.slice(0, out.n).map((l) => l ?? ""));
    if (out.n < 1000) return lines;
  }
}

function session(c: Connection): Session {
  const exec: Session["exec"] = async (sql, binds = {}) => {
    const r = await c.execute(sql, binds);
    return { rowsAffected: r.rowsAffected ?? 0, out: (r.outBinds ?? {}) as Record<string, unknown> };
  };
  const query: Session["query"] = async (sql, binds = {}) => {
    const r = await c.execute<Record<string, unknown>>(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchArraySize: 1000, fetchTypeHandler } as oracledb.ExecuteOptions);
    return (r.rows ?? []).map(lower);
  };
  return {
    raw: c,
    query,
    one: async (sql, binds) => (await query(sql, binds))[0] ?? null,
    exec,
    call: async (plsql, binds) => {
      await c.execute("BEGIN DBMS_OUTPUT.ENABLE(NULL); END;");
      const { out } = await exec(plsql, binds);
      return { output: await drainOutput(c), out };
    },
    commit: () => c.commit(),
    rollback: () => c.rollback(),
  };
}

export interface ConnectSettings {
  connectString: string;
  username: string;
  password: string | null;
  schema: string | null;
}

const SCHEMA_NAME = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;
const NETWORK_ERRORS = /NJS-(500|501|503|510|511|512|515|518|521|530|040|076)|ORA-(12(1[5-9]|[2-6]\d)\d|03113|03114|03135|01033|01034|01089|01090|00028)/;

/** The one door to Oracle: a small pool per connection, every session labelled the way the suite labels its own. */
export class OracleGateway {
  readonly #store: Store;
  readonly #pools = new Map<string, Promise<Pool>>();
  constructor(store: Store) {
    this.#store = store;
  }

  #settings(id: string): ConnectionSecret {
    const c = this.#store.connectionSecret(id);
    if (!c) throw notFound("this connection");
    if (c.password === null) throw new AppError(409, "no_password", `connection ${c.name} has no password: edit it and enter one`);
    return c;
  }

  #pool(id: string): Promise<Pool> {
    let p = this.#pools.get(id);
    if (!p) {
      const s = this.#settings(id);
      p = oracledb.createPool({
        user: s.username, password: s.password!, connectString: s.connectString,
        poolMin: 0, poolMax: 6, poolIncrement: 1, poolTimeout: 120, poolPingInterval: 30, queueTimeout: 60_000,
        connectTimeout: 15, transportConnectTimeout: 10, stmtCacheSize: 60,
        sessionCallback: (conn: Connection, _tag: string, done: (e?: Error) => void) => {
          prepare(conn, s.schema).then(() => done(), done);
        },
      } as oracledb.PoolAttributes);
      p.catch(() => this.#pools.delete(id));
      this.#pools.set(id, p);
    }
    return p;
  }

  /** A pooled session. Whatever `fn` leaves uncommitted is rolled back. */
  async use<T>(id: string, action: string, fn: (s: Session) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
    let c: Connection | undefined;
    try {
      c = await (await this.#pool(id)).getConnection();
      c.module = "AWRCAP/control_center";
      c.action = action.slice(0, 64);
      c.callTimeout = opts.timeoutMs ?? 60_000;
      return await fn(session(c));
    } catch (e) {
      throw this.explain(e);
    } finally {
      if (c) {
        await c.rollback().catch(() => {});
        await c.close().catch(() => {});
      }
    }
  }

  /** A session of its own, for script runs that change session state. The caller closes it. */
  async dedicated(id: string, action: string): Promise<Connection> {
    const c = await this.openRaw(this.#settings(id));
    c.module = "AWRCAP/control_center";
    c.action = action.slice(0, 64);
    return c;
  }

  async openRaw(s: ConnectSettings): Promise<Connection> {
    let c: Connection | undefined;
    try {
      c = await oracledb.getConnection({
        user: s.username, password: s.password ?? "", connectString: s.connectString, connectTimeout: 15, transportConnectTimeout: 10,
      } as oracledb.ConnectionAttributes);
      await prepare(c, s.schema);
      return c;
    } catch (e) {
      await c?.close().catch(() => {});
      throw this.explain(e);
    }
  }

  /** Try settings that are not saved yet. */
  async probe<T>(s: ConnectSettings, fn: (s: Session) => Promise<T>): Promise<T> {
    const c = await this.openRaw(s);
    try {
      return await fn(session(c));
    } catch (e) {
      throw this.explain(e);
    } finally {
      await c.close().catch(() => {});
    }
  }

  async forget(id: string): Promise<void> {
    const p = this.#pools.get(id);
    this.#pools.delete(id);
    await p?.then((pool) => pool.close(0)).catch(() => {});
  }

  async close(): Promise<void> {
    await Promise.all([...this.#pools.keys()].map((id) => this.forget(id)));
  }

  explain(e: unknown): Error {
    if (e instanceof AppError) return e;
    const message = oracleMessage(e);
    if (/ORA-01017|ORA-28000|ORA-28001/.test(message)) return new AppError(502, "login_failed", message);
    if (NETWORK_ERRORS.test(message)) return new AppError(503, "unreachable", message);
    if (/NJS-123|DPI-1067|ORA-03136/.test(message)) return new AppError(503, "timeout", "the database did not answer in time");
    if (/^ORA-20\d{3}:/.test(message)) return new AppError(422, "suite_error", message.replace(/^ORA-20\d{3}: /, ""));
    if (/^ORA-\d+/.test(message)) return new AppError(502, "oracle_error", message);
    return e instanceof Error ? e : new Error(message);
  }
}

async function prepare(c: Connection, schema: string | null): Promise<void> {
  if (schema) {
    if (!SCHEMA_NAME.test(schema)) throw new AppError(422, "bad_schema", `${schema} is not a schema name`);
    await c.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${schema.toUpperCase()}`);
  }
}
