import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";

/** Append only: a shipped entry never changes, a new version adds one. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE connections (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, connect_string TEXT NOT NULL, username TEXT NOT NULL,
     password_enc TEXT, schema_name TEXT, read_only INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL) STRICT;
   CREATE TABLE users (
     id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL,
     created_at TEXT NOT NULL, last_login_at TEXT) STRICT;
   CREATE TABLE sessions (
     id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
     created_at TEXT NOT NULL, expires_at TEXT NOT NULL) STRICT;
   CREATE TABLE api_tokens (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL, created_by TEXT NOT NULL,
     created_at TEXT NOT NULL, last_used_at TEXT, expires_at TEXT) STRICT;
   CREATE TABLE schedules (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, cron TEXT NOT NULL, timezone TEXT NOT NULL,
     connection_id TEXT NOT NULL REFERENCES connections ON DELETE CASCADE, kind TEXT NOT NULL, params TEXT NOT NULL,
     channel_ids TEXT NOT NULL, keep INTEGER, created_by TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY, connection_id TEXT REFERENCES connections ON DELETE SET NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
     params TEXT NOT NULL, state TEXT NOT NULL, trigger TEXT NOT NULL, schedule_id TEXT, actor TEXT NOT NULL,
     created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, error TEXT, db_job TEXT) STRICT;
   CREATE INDEX tasks_created ON tasks (created_at DESC);
   CREATE INDEX tasks_schedule ON tasks (schedule_id, created_at DESC);
   CREATE TABLE task_log (
     task_id TEXT NOT NULL REFERENCES tasks ON DELETE CASCADE, seq INTEGER NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL,
     PRIMARY KEY (task_id, seq)) STRICT, WITHOUT ROWID;
   CREATE TABLE artifacts (
     id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks ON DELETE CASCADE, name TEXT NOT NULL, mime TEXT NOT NULL,
     path TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL) STRICT;
   CREATE INDEX artifacts_task ON artifacts (task_id);
   CREATE TABLE channels (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL, enabled INTEGER NOT NULL, config_enc TEXT NOT NULL,
     created_at TEXT NOT NULL, last_ok_at TEXT, last_error TEXT) STRICT;
   CREATE TABLE alert_rules (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, connection_id TEXT REFERENCES connections ON DELETE CASCADE,
     min_severity TEXT NOT NULL, events TEXT NOT NULL, kinds TEXT NOT NULL, targets TEXT NOT NULL,
     include_acked INTEGER NOT NULL, channel_ids TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
   CREATE TABLE alert_cursor (
     connection_id TEXT PRIMARY KEY REFERENCES connections ON DELETE CASCADE, last_event_id TEXT NOT NULL) STRICT;
   CREATE TABLE deliveries (
     id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, channel_id TEXT, channel_name TEXT NOT NULL, source TEXT NOT NULL,
     source_name TEXT NOT NULL, outcome TEXT NOT NULL, summary TEXT NOT NULL, error TEXT) STRICT;
   CREATE TABLE outbox (
     id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE, message TEXT NOT NULL,
     source TEXT NOT NULL, source_name TEXT NOT NULL, tries INTEGER NOT NULL, created_at TEXT NOT NULL, due_at TEXT NOT NULL) STRICT;
   CREATE INDEX outbox_channel ON outbox (channel_id, id);
   CREATE TABLE audit (
     id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
     connection_id TEXT, detail TEXT NOT NULL) STRICT;
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`,
  // Files were stored with their full path, which a moved data directory leaves behind.
  `UPDATE artifacts SET path = 'tasks/' || replace(substr(path, instr(path, task_id)), '\\', '/');`,
];

type Row = Record<string, string | number | null>;

/** Thin typed wrapper over node:sqlite: prepared statements are cached by their text. */
export class Database {
  readonly dataDir: string;
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = join(dataDir, "control-center.db");
    // SQLite gives its journal files the mode of this one, and it creates it readable to all.
    closeSync(openSync(file, "a", 0o600));
    chmodSync(file, 0o600);
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    const { user_version: have } = this.#db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (have > MIGRATIONS.length) throw new Error("this data directory was written by a newer version of the app");
    for (let v = have; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.#db.exec(MIGRATIONS[v]!);
        this.#db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  #prepare(sql: string): StatementSync {
    let st = this.#statements.get(sql);
    if (!st) this.#statements.set(sql, (st = this.#db.prepare(sql)));
    return st;
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.#prepare(sql).all(...args) as T[];
  }
  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.#prepare(sql).get(...args) as T | undefined;
  }
  run(sql: string, ...args: SQLInputValue[]): { changes: number; lastId: number } {
    const r = this.#prepare(sql).run(...args);
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }
  transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  close() {
    this.#statements.clear();
    this.#db.close();
  }
}

export const nowIso = () => new Date().toISOString();
