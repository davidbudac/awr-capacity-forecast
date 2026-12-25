import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import type {
  AlertEventType, AlertRuleInfo, ArtifactInfo, AuditEntry, ChannelType, ConnectionInfo, DeliveryInfo, Role,
  ScheduleInfo, Severity, TaskInfo, TaskLogLine, TaskState, TokenInfo, UserInfo,
} from "../../shared/domain.ts";
import type { Message } from "../notify/message.ts";
import { hashToken, type SecretBox } from "../secrets.ts";
import { Database, nowIso } from "./db.ts";

export interface ConnectionSecret extends ConnectionInfo {
  password: string | null;
}
export interface ConnectionInput {
  name: string;
  connectString: string;
  username: string;
  /** undefined keeps the stored one. */
  password?: string | undefined;
  schema: string | null;
  readOnly: boolean;
}
export type StoredTask = Omit<TaskInfo, "progress" | "expectedSec" | "artifacts"> & { dbJob: string | null };
export type StoredSchedule = Omit<ScheduleInfo, "nextRunAt" | "lastTask">;
export interface StoredArtifact extends ArtifactInfo {
  path: string;
}
/** One message on its way to one channel. It leaves the outbox when the channel took it, or when the app gives up. */
export interface Waiting {
  id: number; channelId: string; message: Message; source: DeliveryInfo["source"]; sourceName: string; tries: number; createdAt: string; dueAt: string;
}
export interface StoredChannel {
  id: string; name: string; type: ChannelType; enabled: boolean; config: Record<string, unknown>;
  createdAt: string; lastOkAt: string | null; lastError: string | null;
}

const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(v: unknown) => JSON.parse(String(v)) as T;
const bit = (v: boolean) => (v ? 1 : 0);

/** Everything the app itself remembers. The repository database stays the only home of the suite's data. */
export class Store {
  readonly db: Database;
  readonly #box: SecretBox;
  constructor(db: Database, box: SecretBox) {
    this.db = db;
    this.#box = box;
  }

  // connections
  #connection = (r: any): ConnectionInfo => ({
    id: r.id, name: r.name, connectString: r.connect_string, username: r.username, schema: r.schema_name,
    readOnly: r.read_only === 1, hasPassword: r.password_enc !== null, createdAt: r.created_at,
  });
  connections(): ConnectionInfo[] {
    return this.db.all("SELECT * FROM connections ORDER BY name").map(this.#connection);
  }
  connection(id: string): ConnectionInfo | null {
    const r = this.db.get("SELECT * FROM connections WHERE id = ?", id);
    return r ? this.#connection(r) : null;
  }
  connectionSecret(id: string): ConnectionSecret | null {
    const r = this.db.get("SELECT * FROM connections WHERE id = ?", id);
    return r ? { ...this.#connection(r), password: r.password_enc === null ? null : this.#box.open(String(r.password_enc)) } : null;
  }
  saveConnection(id: string | null, c: ConnectionInput): string {
    const enc = c.password === undefined ? null : this.#box.seal(c.password);
    if (id === null) {
      const nid = randomUUID();
      this.db.run("INSERT INTO connections VALUES (?,?,?,?,?,?,?,?)", nid, c.name, c.connectString, c.username, enc, c.schema, bit(c.readOnly), nowIso());
      return nid;
    }
    this.db.run(
      "UPDATE connections SET name=?, connect_string=?, username=?, password_enc=COALESCE(?, password_enc), schema_name=?, read_only=? WHERE id=?",
      c.name, c.connectString, c.username, enc, c.schema, bit(c.readOnly), id);
    return id;
  }
  deleteConnection(id: string) {
    this.db.run("DELETE FROM connections WHERE id = ?", id);
  }

  // users, sessions, tokens
  #user = (r: any): UserInfo => ({ id: r.id, username: r.username, role: r.role, createdAt: r.created_at, lastLoginAt: r.last_login_at });
  users(): UserInfo[] {
    return this.db.all("SELECT * FROM users ORDER BY username").map(this.#user);
  }
  userCount(): number {
    return Number(this.db.get("SELECT COUNT(*) AS n FROM users")!.n);
  }
  userForLogin(username: string): (UserInfo & { passwordHash: string }) | null {
    const r = this.db.get("SELECT * FROM users WHERE username = ?", username);
    return r ? { ...this.#user(r), passwordHash: String(r.password_hash) } : null;
  }
  createUser(username: string, passwordHash: string, role: Role): UserInfo {
    const id = randomUUID();
    this.db.run("INSERT INTO users VALUES (?,?,?,?,?,NULL)", id, username, passwordHash, role, nowIso());
    return this.#user(this.db.get("SELECT * FROM users WHERE id = ?", id));
  }
  /** The administrator a new server starts with. Null when somebody was faster. */
  createFirstUser(username: string, passwordHash: string): UserInfo | null {
    return this.db.transaction(() => (this.userCount() ? null : this.createUser(username, passwordHash, "admin")));
  }
  setUserRole(id: string, role: Role) {
    this.db.run("UPDATE users SET role = ? WHERE id = ?", role, id);
  }
  setUserPassword(id: string, passwordHash: string) {
    this.db.transaction(() => {
      this.db.run("UPDATE users SET password_hash = ? WHERE id = ?", passwordHash, id);
      this.db.run("DELETE FROM sessions WHERE user_id = ?", id);
    });
  }
  deleteUser(id: string) {
    this.db.run("DELETE FROM users WHERE id = ?", id);
  }
  openSession(userId: string, token: string, ttlHours: number) {
    const now = Date.now();
    this.db.run("DELETE FROM sessions WHERE expires_at < ?", nowIso());
    this.db.run("INSERT INTO sessions VALUES (?,?,?,?)", hashToken(token), userId, nowIso(), new Date(now + ttlHours * 3600_000).toISOString());
    this.db.run("UPDATE users SET last_login_at = ? WHERE id = ?", nowIso(), userId);
  }
  sessionUser(token: string): UserInfo | null {
    const r = this.db.get("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?", hashToken(token), nowIso());
    return r ? this.#user(r) : null;
  }
  closeSession(token: string) {
    this.db.run("DELETE FROM sessions WHERE id_hash = ?", hashToken(token));
  }
  #token = (r: any): TokenInfo => ({
    id: r.id, name: r.name, role: r.role, createdBy: r.created_by, createdAt: r.created_at, lastUsedAt: r.last_used_at, expiresAt: r.expires_at,
  });
  tokens(): TokenInfo[] {
    return this.db.all("SELECT * FROM api_tokens ORDER BY created_at DESC").map(this.#token);
  }
  createToken(name: string, token: string, role: Role, by: string, expiresAt: string | null): TokenInfo {
    const id = randomUUID();
    this.db.run("INSERT INTO api_tokens VALUES (?,?,?,?,?,?,NULL,?)", id, name, hashToken(token), role, by, nowIso(), expiresAt);
    return this.#token(this.db.get("SELECT * FROM api_tokens WHERE id = ?", id));
  }
  tokenByValue(token: string): TokenInfo | null {
    const r = this.db.get("SELECT * FROM api_tokens WHERE token_hash = ? AND (expires_at IS NULL OR expires_at > ?)", hashToken(token), nowIso());
    if (!r) return null;
    const now = nowIso();
    if (String(r.last_used_at ?? "").slice(0, 16) !== now.slice(0, 16)) this.db.run("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", now, r.id!);
    return this.#token(r);
  }
  deleteToken(id: string) {
    this.db.run("DELETE FROM api_tokens WHERE id = ?", id);
  }

  // tasks
  #task = (r: any): StoredTask => ({
    id: r.id, connectionId: r.connection_id, kind: r.kind, title: r.title, params: parse(r.params), state: r.state, trigger: r.trigger,
    scheduleId: r.schedule_id, actor: r.actor, createdAt: r.created_at, startedAt: r.started_at, endedAt: r.ended_at, error: r.error, dbJob: r.db_job,
  });
  createTask(t: Pick<StoredTask, "connectionId" | "kind" | "title" | "params" | "trigger" | "scheduleId" | "actor">): StoredTask {
    const id = randomUUID();
    this.db.run(
      "INSERT INTO tasks (id, connection_id, kind, title, params, state, trigger, schedule_id, actor, created_at) VALUES (?,?,?,?,?,'queued',?,?,?,?)",
      id, t.connectionId, t.kind, t.title, json(t.params), t.trigger, t.scheduleId, t.actor, nowIso());
    return this.task(id)!;
  }
  task(id: string): StoredTask | null {
    const r = this.db.get("SELECT * FROM tasks WHERE id = ?", id);
    return r ? this.#task(r) : null;
  }
  tasks(f: { connectionId?: string | undefined; kind?: string | undefined; scheduleId?: string | undefined; states?: TaskState[] | undefined; limit: number; before?: string | undefined }): StoredTask[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const add = (sql: string, ...v: (string | number)[]) => { where.push(sql); args.push(...v); };
    if (f.connectionId) add("connection_id = ?", f.connectionId);
    if (f.kind) f.kind.endsWith("*") ? add("kind LIKE ?", f.kind.slice(0, -1) + "%") : add("kind = ?", f.kind);
    if (f.scheduleId) add("schedule_id = ?", f.scheduleId);
    if (f.states?.length) add(`state IN (${f.states.map(() => "?").join(",")})`, ...f.states);
    if (f.before) add("created_at < ?", f.before);
    // rowid: tasks of one millisecond stay in the order they were created.
    return this.db.all(`SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...args, f.limit).map(this.#task);
  }
  startTask(id: string) {
    this.db.run("UPDATE tasks SET state = 'running', started_at = ? WHERE id = ?", nowIso(), id);
  }
  setTaskJob(id: string, dbJob: string) {
    this.db.run("UPDATE tasks SET db_job = ? WHERE id = ?", dbJob, id);
  }
  endTask(id: string, state: "ok" | "failed" | "cancelled", error: string | null) {
    this.db.run("UPDATE tasks SET state = ?, error = ?, ended_at = ? WHERE id = ?", state, error, nowIso(), id);
  }
  /** Median duration of the newest successful runs of a kind on a connection. */
  usualSeconds(connectionId: string | null, kind: string): number | null {
    const secs = this.db.all<{ s: number }>(
      `SELECT (julianday(ended_at) - julianday(started_at)) * 86400 AS s FROM tasks
       WHERE connection_id IS ? AND kind = ? AND state = 'ok' ORDER BY created_at DESC LIMIT 7`, connectionId, kind).map((r) => r.s).sort((a, b) => a - b);
    return secs.length ? Math.round(secs[Math.floor(secs.length / 2)]!) : null;
  }
  deleteTask(id: string) {
    this.db.run("DELETE FROM tasks WHERE id = ?", id);
  }
  appendLog(taskId: string, first: number, texts: readonly string[]): TaskLogLine[] {
    const at = nowIso();
    return this.db.transaction(() => texts.map((text, i) => {
      this.db.run("INSERT INTO task_log VALUES (?,?,?,?)", taskId, first + i, at, text);
      return { seq: first + i, at, text };
    }));
  }
  taskLog(taskId: string, after = -1): TaskLogLine[] {
    return this.db.all<TaskLogLine>("SELECT seq, at, text FROM task_log WHERE task_id = ? AND seq > ? ORDER BY seq", taskId, after);
  }
  /** A file's path is kept relative to the data directory, so the directory can move. */
  #artifact = (r: any): StoredArtifact => ({ id: r.id, taskId: r.task_id, name: r.name, mime: r.mime, path: join(this.db.dataDir, r.path), bytes: r.bytes, createdAt: r.created_at });
  addArtifact(a: Omit<StoredArtifact, "id" | "createdAt">): StoredArtifact {
    const id = randomUUID();
    this.db.run("INSERT INTO artifacts VALUES (?,?,?,?,?,?,?)", id, a.taskId, a.name, a.mime, relative(this.db.dataDir, a.path).replaceAll("\\", "/"), a.bytes, nowIso());
    return this.artifact(id)!;
  }
  artifact(id: string): StoredArtifact | null {
    const r = this.db.get("SELECT * FROM artifacts WHERE id = ?", id);
    return r ? this.#artifact(r) : null;
  }
  artifacts(taskId: string): StoredArtifact[] {
    return this.db.all("SELECT * FROM artifacts WHERE task_id = ? ORDER BY name", taskId).map(this.#artifact);
  }

  // schedules
  #schedule = (r: any): StoredSchedule => ({
    id: r.id, name: r.name, enabled: r.enabled === 1, cron: r.cron, timezone: r.timezone, connectionId: r.connection_id, kind: r.kind,
    params: parse(r.params), channelIds: parse(r.channel_ids), keep: r.keep, createdBy: r.created_by, createdAt: r.created_at,
  });
  schedules(): StoredSchedule[] {
    return this.db.all("SELECT * FROM schedules ORDER BY name").map(this.#schedule);
  }
  schedule(id: string): StoredSchedule | null {
    const r = this.db.get("SELECT * FROM schedules WHERE id = ?", id);
    return r ? this.#schedule(r) : null;
  }
  saveSchedule(id: string | null, s: Omit<StoredSchedule, "id" | "createdAt">): string {
    const nid = id ?? randomUUID();
    this.db.run(
      `INSERT INTO schedules VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET name=excluded.name, enabled=excluded.enabled, cron=excluded.cron, timezone=excluded.timezone,
         connection_id=excluded.connection_id, kind=excluded.kind, params=excluded.params, channel_ids=excluded.channel_ids, keep=excluded.keep`,
      nid, s.name, bit(s.enabled), s.cron, s.timezone, s.connectionId, s.kind, json(s.params), json(s.channelIds), s.keep, s.createdBy, nowIso());
    return nid;
  }
  deleteSchedule(id: string) {
    this.db.run("DELETE FROM schedules WHERE id = ?", id);
  }

  // channels
  #channel = (r: any): StoredChannel => ({
    id: r.id, name: r.name, type: r.type, enabled: r.enabled === 1, config: parse(this.#box.open(r.config_enc)),
    createdAt: r.created_at, lastOkAt: r.last_ok_at, lastError: r.last_error,
  });
  channels(): StoredChannel[] {
    return this.db.all("SELECT * FROM channels ORDER BY name").map(this.#channel);
  }
  channel(id: string): StoredChannel | null {
    const r = this.db.get("SELECT * FROM channels WHERE id = ?", id);
    return r ? this.#channel(r) : null;
  }
  saveChannel(id: string | null, c: Pick<StoredChannel, "name" | "type" | "enabled" | "config">): string {
    const nid = id ?? randomUUID();
    this.db.run(
      `INSERT INTO channels (id, name, type, enabled, config_enc, created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET name=excluded.name, enabled=excluded.enabled, config_enc=excluded.config_enc`,
      nid, c.name, c.type, bit(c.enabled), this.#box.seal(json(c.config)), nowIso());
    return nid;
  }
  noteChannel(id: string, error: string | null) {
    if (error === null) this.db.run("UPDATE channels SET last_ok_at = ?, last_error = NULL WHERE id = ?", nowIso(), id);
    else this.db.run("UPDATE channels SET last_error = ? WHERE id = ?", error, id);
  }
  deleteChannel(id: string) {
    this.db.run("DELETE FROM channels WHERE id = ?", id);
  }

  // alert rules
  #rule = (r: any): AlertRuleInfo => ({
    id: r.id, name: r.name, enabled: r.enabled === 1, connectionId: r.connection_id, minSeverity: r.min_severity as Severity,
    events: parse<AlertEventType[]>(r.events), kinds: parse(r.kinds), targets: parse(r.targets), includeAcked: r.include_acked === 1,
    channelIds: parse(r.channel_ids), createdAt: r.created_at,
  });
  alertRules(): AlertRuleInfo[] {
    return this.db.all("SELECT * FROM alert_rules ORDER BY name").map(this.#rule);
  }
  saveAlertRule(id: string | null, r: Omit<AlertRuleInfo, "id" | "createdAt">): string {
    const nid = id ?? randomUUID();
    this.db.run(
      `INSERT INTO alert_rules VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET name=excluded.name, enabled=excluded.enabled, connection_id=excluded.connection_id, min_severity=excluded.min_severity,
         events=excluded.events, kinds=excluded.kinds, targets=excluded.targets, include_acked=excluded.include_acked, channel_ids=excluded.channel_ids`,
      nid, r.name, bit(r.enabled), r.connectionId, r.minSeverity, json(r.events), json(r.kinds), json(r.targets), bit(r.includeAcked), json(r.channelIds), nowIso());
    return nid;
  }
  deleteAlertRule(id: string) {
    this.db.run("DELETE FROM alert_rules WHERE id = ?", id);
  }
  alertCursor(connectionId: string): string | null {
    const r = this.db.get("SELECT last_event_id AS n FROM alert_cursor WHERE connection_id = ?", connectionId);
    return r ? String(r.n) : null;
  }
  setAlertCursor(connectionId: string, eventId: string) {
    this.db.run("INSERT INTO alert_cursor VALUES (?,?) ON CONFLICT (connection_id) DO UPDATE SET last_event_id = excluded.last_event_id", connectionId, eventId);
  }

  clearAlertCursor(connectionId: string) {
    this.db.run("DELETE FROM alert_cursor WHERE connection_id = ?", connectionId);
  }

  setting(key: string): string | null {
    const r = this.db.get("SELECT value FROM settings WHERE key = ?", key);
    return r ? String(r.value) : null;
  }
  setSetting(key: string, value: string) {
    this.db.run("INSERT INTO settings VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  // the outbox
  enqueue(channelId: string, message: Message, source: DeliveryInfo["source"], sourceName: string) {
    const now = nowIso();
    this.db.run("INSERT INTO outbox (channel_id, message, source, source_name, tries, created_at, due_at) VALUES (?,?,?,?,0,?,?)", channelId, json(message), source, sourceName, now, now);
  }
  /** The oldest message of every channel: a channel gets its messages in order, so a resolve never overtakes its trigger. */
  heads(): Waiting[] {
    return this.db.all<any>("SELECT * FROM outbox WHERE id IN (SELECT MIN(id) FROM outbox GROUP BY channel_id) ORDER BY due_at").map((r) => ({
      id: r.id, channelId: r.channel_id, message: parse<Message>(r.message), source: r.source, sourceName: r.source_name, tries: r.tries, createdAt: r.created_at, dueAt: r.due_at,
    }));
  }
  waiting(channelId: string): number {
    return Number(this.db.get("SELECT COUNT(*) AS n FROM outbox WHERE channel_id = ?", channelId)!.n);
  }
  postpone(id: number, dueAt: Date) {
    this.db.run("UPDATE outbox SET tries = tries + 1, due_at = ? WHERE id = ?", dueAt.toISOString(), id);
  }
  dequeue(id: number) {
    this.db.run("DELETE FROM outbox WHERE id = ?", id);
  }
  dueNow(channelId: string) {
    this.db.run("UPDATE outbox SET due_at = ? WHERE channel_id = ?", nowIso(), channelId);
  }

  // deliveries and audit
  addDelivery(d: Omit<DeliveryInfo, "id" | "at">) {
    this.db.run("INSERT INTO deliveries (at, channel_id, channel_name, source, source_name, outcome, summary, error) VALUES (?,?,?,?,?,?,?,?)",
      nowIso(), d.channelId, d.channelName, d.source, d.sourceName, d.outcome, d.summary, d.error);
  }
  deliveries(limit: number): DeliveryInfo[] {
    return this.db.all<any>("SELECT * FROM deliveries ORDER BY id DESC LIMIT ?", limit).map((r) => ({
      id: r.id, at: r.at, channelId: r.channel_id, channelName: r.channel_name, source: r.source, sourceName: r.source_name, outcome: r.outcome,
      summary: r.summary, error: r.error,
    }));
  }
  addAudit(actor: string, action: string, connectionId: string | null, detail: string) {
    this.db.run("INSERT INTO audit (at, actor, action, connection_id, detail) VALUES (?,?,?,?,?)", nowIso(), actor, action, connectionId, detail);
  }
  audit(limit: number, before?: number): AuditEntry[] {
    return this.db.all<any>("SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?", before ?? Number.MAX_SAFE_INTEGER, limit).map((r) => ({
      id: r.id, at: r.at, actor: r.actor, action: r.action, connectionId: r.connection_id, detail: r.detail,
    }));
  }
}
