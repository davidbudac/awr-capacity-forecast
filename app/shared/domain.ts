/** Types both sides of the HTTP API share. Dates are ISO strings; database wall-clock times carry no zone. */

export const ROLES = ["viewer", "operator", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const roleRank: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const roleAllows = (have: Role, need: Role) => roleRank[have] >= roleRank[need];

export const SEVERITIES = ["CRIT", "WARN", "INFO"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const ALERT_EVENTS = ["NEW", "ESCALATED", "DEESCALATED", "REOPENED", "RECURRED", "RESOLVED"] as const;
export type AlertEventType = (typeof ALERT_EVENTS)[number];

export const TASK_STATES = ["queued", "running", "ok", "failed", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const isDone = (s: TaskState) => s === "ok" || s === "failed" || s === "cancelled";

export interface SessionInfo {
  user: { id: string; username: string; role: Role } | null;
  /** A new server waits for its first administrator; one that others can reach asks for the code in its log. */
  setup: "open" | "code" | null;
  desktop: boolean;
  version: string;
}

export interface ConnectionInfo {
  id: string;
  name: string;
  connectString: string;
  username: string;
  schema: string | null;
  readOnly: boolean;
  hasPassword: boolean;
  createdAt: string;
}

/** What the server learned about a repository the last time it probed it. */
export interface RefreshRun {
  runId: string;
  /** CAP_RUN's own status (RUNNING, OK, FAILED), or STOPPED: it was ended from outside and its row never closed. */
  status: string;
  startedAt: string;
  endedAt: string | null;
  asOfDay: string;
}
export interface RepositoryStatus {
  reachable: boolean;
  error: string | null;
  schema: string | null;
  dbName: string | null;
  containerName: string | null;
  dbVersion: string | null;
  dbNow: string | null;
  installed: boolean;
  suiteVersion: string | null;
  deployMode: "repository" | "fixture" | "unknown" | null;
  hasRepo: boolean;
  hasJobs: boolean;
  invalidObjects: number;
  lastRun: RefreshRun | null;
  lastOkRun: RefreshRun | null;
  snapshotRunId: string | null;
  latencyMs: number | null;
  /** The repository answers, but its new alerts and changes could not be read. */
  watchError: string | null;
}

export interface TaskInfo {
  id: string;
  connectionId: string | null;
  kind: string;
  title: string;
  params: Record<string, unknown>;
  state: TaskState;
  trigger: "manual" | "schedule" | "api";
  scheduleId: string | null;
  actor: string;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  progress: { done: number; total: number | null; label: string } | null;
  /** Median duration of earlier runs of this kind here, to tell a long run from a stuck one. */
  expectedSec: number | null;
  artifacts: ArtifactInfo[];
}

export interface ArtifactInfo {
  id: string;
  taskId: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: string;
}

export interface TaskLogLine {
  seq: number;
  at: string;
  text: string;
}

export type ParamField =
  | { name: string; label: string; type: "number"; default: number | null; min?: number; max?: number; help?: string }
  | { name: string; label: string; type: "text"; default: string | null; help?: string; required?: boolean }
  | { name: string; label: string; type: "choice"; default: string; choices: { value: string; label: string }[]; help?: string }
  | { name: string; label: string; type: "flag"; default: boolean; help?: string }
  | { name: string; label: string; type: "target" | "container" | "tablespace"; default: null; required?: boolean; help?: string };

export type TaskGroup = "report" | "drill" | "health" | "export" | "operation" | "model" | "setup";

export interface TaskKindInfo {
  kind: string;
  group: TaskGroup;
  title: string;
  summary: string;
  runs: "script" | "database-job";
  role: Role;
  needsRepo: boolean;
  schedulable: boolean;
  params: ParamField[];
}

/** One field of a channel's settings form. */
export interface ChannelField {
  name: string;
  label: string;
  type: "text" | "number" | "secret" | "flag" | "choice" | "list";
  required: boolean;
  placeholder?: string;
  choices?: string[];
  help?: string;
}
export interface ChannelTypeInfo {
  type: ChannelType;
  label: string;
  about: string;
  attaches: boolean;
  fields: ChannelField[];
}

export interface ScheduleInfo {
  id: string;
  name: string;
  enabled: boolean;
  cron: string;
  timezone: string;
  connectionId: string;
  kind: string;
  params: Record<string, unknown>;
  channelIds: string[];
  keep: number | null;
  createdBy: string;
  createdAt: string;
  nextRunAt: string | null;
  lastTask: { id: string; state: TaskState; endedAt: string | null } | null;
}

export const CHANNEL_TYPES = ["email", "slack", "teams", "pagerduty", "webhook", "folder"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export interface ChannelInfo {
  id: string;
  name: string;
  type: ChannelType;
  enabled: boolean;
  /** Secret values are never sent back; they read as an empty string and `secretsSet` names them. */
  config: Record<string, unknown>;
  secretsSet: string[];
  createdAt: string;
  lastOkAt: string | null;
  lastError: string | null;
  /** Messages it has not taken yet. */
  waiting: number;
}

export interface AlertRuleInfo {
  id: string;
  name: string;
  enabled: boolean;
  connectionId: string | null;
  minSeverity: Severity;
  events: AlertEventType[];
  kinds: string[];
  targets: string[];
  includeAcked: boolean;
  channelIds: string[];
  createdAt: string;
}

export interface DeliveryInfo {
  id: number;
  at: string;
  channelId: string | null;
  channelName: string;
  source: "rule" | "schedule" | "test";
  sourceName: string;
  outcome: "delivered" | "retrying" | "failed";
  summary: string;
  error: string | null;
}

export interface UserInfo {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface TokenInfo {
  id: string;
  name: string;
  role: Role;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  connectionId: string | null;
  detail: string;
}

export interface JobInfo {
  jobName: string;
  enabled: boolean;
  state: string;
  repeatInterval: string | null;
  nextRunAt: string | null;
  lastStartAt: string | null;
  lastDurationSec: number | null;
  maxRunSec: number | null;
  runCount: number;
  failureCount: number;
  comments: string | null;
  running: { startedAt: string | null; elapsedSec: number } | null;
}

export interface JobRun {
  logId: number;
  jobName: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  error: string | null;
  output: string | null;
}

/** Pushed over /api/v1/events. */
export type ServerEvent =
  | { type: "task"; task: TaskInfo }
  | { type: "task-log"; taskId: string; lines: TaskLogLine[] }
  | { type: "changed"; connectionId: string; topics: ChangeTopic[] }
  /** One for everything a refresh raised: resolved, eased, acknowledged alerts and notes stay quiet. */
  | { type: "alert"; connectionId: string; severity: Severity; title: string; message: string; stateKeys: string[] }
  | { type: "hello" };

export type ChangeTopic = "run" | "alerts" | "jobs" | "targets" | "models" | "config";
