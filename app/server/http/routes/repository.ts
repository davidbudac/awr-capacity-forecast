import { z } from "zod";
import { AppError, notFound } from "../../errors.ts";
import { DATASETS, isDataset, readDataset, type DatasetName } from "../../oracle/datasets.ts";
import type { Row, Session } from "../../oracle/gateway.ts";
import * as ops from "../../oracle/operations.ts";
import { jobRuns, listJobs, previewInterval, probeStatus, runJobNow, setJobEnabled, setJobInterval, setKnobs, stopJob, SUITE_JOBS } from "../../oracle/repository.ts";
import type { Services } from "../../services.ts";
import type { ChangeTopic, ConnectionInfo } from "../../../shared/domain.ts";
import type { Actor } from "../auth.ts";
import { route, type Route } from "../route.ts";
import { id } from "./system.ts";

const connectionBody = z.object({
  name: z.string().trim().min(1).max(60), connectString: z.string().trim().min(1).max(2000), username: z.string().trim().min(1).max(130),
  password: z.string().min(1).max(200).optional(), schema: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_$#]*$/, "is not a schema name").nullable().default(null), readOnly: z.boolean().default(false),
});
const targetName = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{0,29}$/, "a letter, then letters, digits or _ (30 at most)");
const dbid = z.number().int().nonnegative();
const note = z.string().trim().max(200).nullable().default(null);
const positive = (max: number) => z.number().positive().max(max).nullable().default(null);

const csvCell = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : typeof v === "number" ? String(v) : /[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
function toCsv(rows: readonly Row[]): string {
  if (!rows[0]) return "";
  const cols = Object.keys(rows[0]);
  return `${cols.join(",")}\n${rows.map((r) => cols.map((c) => csvCell(r[c])).join(",")).join("\n")}\n`;
}

export function repositoryRoutes({ store, db, poller, bus, runner }: Services): Route[] {
  const conn = "Connections";
  const tag = "Repository";
  /** Every write to a repository: refuses a read-only connection, records who did it, tells the open pages. */
  const change = async <T,>(cid: string, actor: Actor, action: string, detail: string, topics: ChangeTopic[], fn: (s: Session) => Promise<T>, timeoutMs = 60_000): Promise<T> => {
    const c = store.connection(cid);
    if (!c) throw notFound("this connection");
    if (c.readOnly) throw new AppError(403, "read_only", `connection ${c.name} is read-only`);
    const out = await db.use(cid, action, fn, { timeoutMs });
    store.addAudit(actor.name, action, cid, detail);
    bus.emit({ type: "changed", connectionId: cid, topics });
    return out;
  };
  /** A stored password goes only to the address and user it was entered for. */
  const storedPasswordFits = (have: ConnectionInfo, to: Pick<ConnectionInfo, "connectString" | "username">) => {
    if (have.connectString !== to.connectString || have.username !== to.username) throw new AppError(422, "password_needed", "enter the password again for the new address or user");
  };
  const gone = (what: string) => (found: boolean) => {
    if (!found) throw notFound(what);
  };
  const job = z.object({ id: z.uuid(), job: z.enum(SUITE_JOBS) });
  const target = z.object({ id: z.uuid(), name: targetName });
  // Work over a database link: the far side may be slow to answer.
  const LINK_MS = 5 * 60_000;

  return [
    route({ method: "get", path: "/connections", role: "viewer", tag: conn, summary: "List repository connections", handle: () => store.connections() }),
    route({
      method: "post", path: "/connections/test", role: "admin", tag: conn, summary: "Try connection settings without saving them", body: connectionBody.extend({ id: z.uuid().optional() }),
      handle: async ({ body }) => {
        const have = body.password === undefined && body.id ? store.connectionSecret(body.id) : null;
        if (have) storedPasswordFits(have, body);
        return db.probe({ connectString: body.connectString, username: body.username, password: body.password ?? have?.password ?? null, schema: body.schema }, probeStatus);
      },
    }),
    route({
      method: "post", path: "/connections", role: "admin", tag: conn, summary: "Add a repository connection", body: connectionBody,
      handle: ({ body, actor }) => {
        if (store.connections().some((c) => c.name === body.name)) throw new AppError(409, "exists", `there is a connection ${body.name} already`);
        const cid = store.saveConnection(null, body);
        store.addAudit(actor.name, "connection added", cid, `${body.name}: ${body.username}@${body.connectString}`);
        void poller.look(cid);
        return store.connection(cid);
      },
    }),
    route({
      method: "put", path: "/connections/:id", role: "admin", tag: conn, summary: "Change a connection; leave the password out to keep it", params: id, body: connectionBody,
      handle: async ({ params, body, actor }) => {
        const have = store.connection(params.id);
        if (!have) throw notFound("this connection");
        if (body.password === undefined) storedPasswordFits(have, body);
        const moved = have.connectString !== body.connectString || have.username !== body.username || have.schema !== body.schema;
        // Its sessions close and its rights change, so nothing may be running on it.
        const reopened = moved || body.password !== undefined || have.readOnly !== body.readOnly;
        if (reopened && runner.active(have.id)) throw new AppError(409, "running", "tasks still run on this connection: wait for them or cancel them first");
        store.saveConnection(params.id, body);
        if (moved) store.clearAlertCursor(have.id);
        if (reopened) {
          await db.forget(params.id);
          poller.forget(params.id);
          void poller.look(params.id);
        }
        store.addAudit(actor.name, "connection changed", params.id, `${body.name}: ${body.username}@${body.connectString}`);
        return store.connection(params.id);
      },
    }),
    route({
      method: "delete", path: "/connections/:id", role: "admin", tag: conn, summary: "Forget a connection; the repository itself is not touched", params: id,
      handle: async ({ params, actor }) => {
        const c = store.connection(params.id);
        if (!c) throw notFound("this connection");
        if (runner.active(c.id)) throw new AppError(409, "running", "tasks still run on this connection");
        await db.forget(c.id);
        poller.forget(c.id);
        store.deleteConnection(c.id);
        store.addAudit(actor.name, "connection removed", null, c.name);
      },
    }),
    route({
      method: "get", path: "/connections/:id/status", role: "viewer", tag: conn, summary: "Reachable, installed, refreshed", params: id,
      query: z.object({ fresh: z.stringbool().default(false) }),
      handle: ({ params, query }) => {
        if (!store.connection(params.id)) throw notFound("this connection");
        return poller.status(params.id, query.fresh ? 0 : 15_000);
      },
    }),

    route({
      method: "get", path: "/datasets", role: "viewer", tag, summary: "What data there is, and what it can be filtered by",
      handle: () => Object.entries(DATASETS).map(([name, d]) => ({ name, group: d.group, about: d.about, view: d.view, snapshot: d.snapshot, filters: d.filters })),
    }),
    route({
      method: "get", path: "/connections/:id/data/:dataset", role: "viewer", tag, answers: "application/json, text/csv or application/x-ndjson",
      summary: "Rows of a dataset. Any other query parameter is a filter on one of its columns.",
      params: z.object({ id: z.uuid(), dataset: z.string() }),
      query: z.looseObject({
        source: z.enum(["snapshot", "live"]).default("snapshot").describe("snapshot: the last refresh; live: evaluate the view now"),
        columns: z.string().optional().describe("only these columns, comma-separated"),
        format: z.enum(["json", "csv", "ndjson"]).default("json"), limit: z.coerce.number().int().min(1).max(200_000).default(20_000),
      }),
      handle: async ({ params, query, c }) => {
        if (!isDataset(params.dataset)) throw notFound(`dataset ${params.dataset}`);
        const { source, format, limit, columns, ...filters } = query;
        const name: DatasetName = params.dataset;
        const rows = await db.use(params.id, `data ${name}`, (s) => readDataset(s, name, { filters: filters as Record<string, string>, source, limit, columns: columns ? columns.split(",").map((x) => x.trim()) : [] }), { timeoutMs: source === "live" ? 10 * 60_000 : 60_000 });
        if (format === "json") return rows;
        const [body, mime] = format === "csv" ? [toCsv(rows), "text/csv"] : [rows.map((r) => `${JSON.stringify(r)}\n`).join(""), "application/x-ndjson"];
        return c.body(body, 200, { "content-type": `${mime}; charset=utf-8`, "content-disposition": `attachment; filename="${name}.${format}"` });
      },
    }),

    route({ method: "get", path: "/connections/:id/jobs", role: "viewer", tag: "Jobs", summary: "Scheduler jobs of the suite", params: id, handle: ({ params }) => db.use(params.id, "jobs", listJobs) }),
    route({
      method: "get", path: "/connections/:id/job-runs", role: "viewer", tag: "Jobs", summary: "Run history of the scheduler jobs", params: id,
      query: z.object({ job: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(60) }),
      handle: ({ params, query }) => db.use(params.id, "job runs", (s) => jobRuns(s, query.job ?? null, query.limit)),
    }),
    ...(["enable", "disable", "run", "stop"] as const).map((verb) => route({
      method: "post", path: `/connections/:id/jobs/:job/${verb}`, role: "operator", tag: "Jobs", summary: { enable: "Enable a job", disable: "Disable a job", run: "Run a job now", stop: "Stop a running job" }[verb], params: job,
      handle: async ({ params, actor }) => {
        await change(params.id, actor, `job ${verb}`, params.job, ["jobs"], (s) => (verb === "run" ? runJobNow(s, params.job) : verb === "stop" ? stopJob(s, params.job) : setJobEnabled(s, params.job, verb === "enable")));
      },
    })),
    route({
      method: "put", path: "/connections/:id/jobs/:job/interval", role: "operator", tag: "Jobs", summary: "Change when a job runs (DBMS_SCHEDULER calendar syntax)", params: job, body: z.object({ interval: z.string().trim().min(3).max(500) }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "job rescheduled", `${params.job}: ${body.interval}`, ["jobs"], (s) => setJobInterval(s, params.job, body.interval));
      },
    }),
    route({
      method: "get", path: "/connections/:id/interval-preview", role: "viewer", tag: "Jobs", summary: "The next runs a calendar expression gives", params: id,
      query: z.object({ interval: z.string().min(1).max(500), n: z.coerce.number().int().min(1).max(200).default(5) }),
      handle: ({ params, query }) => db.use(params.id, "interval preview", (s) => previewInterval(s, query.interval, query.n)),
    }),

    route({
      method: "patch", path: "/connections/:id/config", role: "operator", tag: "Configuration", summary: "Set knobs; null resets one to its default. A value outside its range changes nothing.", params: id,
      body: z.object({ values: z.record(z.string().regex(/^[a-z0-9_]+$/), z.number().nullable()) }),
      handle: async ({ params, body, actor }) => {
        const detail = Object.entries(body.values).map(([k, v]) => `${k} = ${v ?? "default"}`).join(", ");
        await change(params.id, actor, "configuration changed", detail, ["config"], (s) => setKnobs(s, body.values));
      },
    }),
    route({
      method: "put", path: "/connections/:id/overrides", role: "operator", tag: "Configuration", summary: "Set a tablespace's ceiling, thresholds or exclusion", params: id,
      body: z.object({
        dbid: dbid.default(0), con_dbid: dbid.default(0), tablespace_name: z.string().trim().min(1).max(30), limit_bytes: positive(1e18), exclude: z.boolean().default(false), note,
        dtf_warn: positive(36500), dtf_crit: positive(36500), nearfull_warn_pct: positive(100), nearfull_crit_pct: positive(100),
      }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "tablespace override saved", body.tablespace_name.toUpperCase(), ["config"], (s) => ops.saveOverride(s, body));
      },
    }),
    route({
      method: "delete", path: "/connections/:id/overrides", role: "operator", tag: "Configuration", summary: "Remove a tablespace override", params: id,
      query: z.object({ dbid: z.coerce.number(), con_dbid: z.coerce.number(), tablespace_name: z.string() }),
      handle: async ({ params, query, actor }) => gone("this override")(await change(params.id, actor, "tablespace override removed", query.tablespace_name, ["config"], (s) => ops.deleteOverride(s, query))),
    }),
    route({
      method: "put", path: "/connections/:id/family-rules", role: "operator", tag: "Configuration", summary: "Put tablespaces into a family by a regular expression", params: id,
      body: z.object({
        dbid: dbid.default(0), con_dbid: dbid.default(0), name_regex: z.string().min(1).max(200), family_name: z.string().trim().min(1).max(60).nullable().default(null), exclude: z.boolean().default(false), note,
      }).refine((f) => f.exclude || f.family_name, { path: ["family_name"], message: "name the family, or exclude the tablespaces" }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "family rule saved", `${body.name_regex}: ${body.exclude ? "no family" : body.family_name}`, ["config"], (s) => ops.saveFamilyRule(s, body));
      },
    }),
    route({
      method: "delete", path: "/connections/:id/family-rules", role: "operator", tag: "Configuration", summary: "Remove a family rule", params: id,
      query: z.object({ dbid: z.coerce.number(), con_dbid: z.coerce.number(), name_regex: z.string() }),
      handle: async ({ params, query, actor }) => gone("this rule")(await change(params.id, actor, "family rule removed", query.name_regex, ["config"], (s) => ops.deleteFamilyRule(s, query))),
    }),
    route({
      method: "put", path: "/connections/:id/disks", role: "operator", tag: "Configuration", summary: "Give the free space of the disk a database's datafiles share", params: id,
      body: z.object({ dbid: dbid.default(0), disk_name: z.string().trim().min(1).max(30).default("DATAFILES"), free_gb: z.number().nonnegative().max(1e9).nullable().default(null), note }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "disk saved", `${body.disk_name}: ${body.free_gb === null ? "derived" : `${body.free_gb} GiB free`}`, ["config"], (s) => ops.saveDisk(s, body));
      },
    }),
    route({
      method: "delete", path: "/connections/:id/disks/:dbid", role: "operator", tag: "Configuration", summary: "Go back to the free space derived from the live ceilings", params: z.object({ id: z.uuid(), dbid: z.coerce.number() }),
      handle: async ({ params, actor }) => gone("this disk")(await change(params.id, actor, "disk removed", String(params.dbid), ["config"], (s) => ops.deleteDisk(s, params.dbid))),
    }),

    route({
      method: "post", path: "/connections/:id/alerts/ack", role: "operator", tag: "Alerts", summary: "Acknowledge alerts, for some days or until they resolve", params: id,
      body: z.object({ keys: z.array(z.string().min(1).max(400)).min(1).max(200), days: z.number().positive().max(3650).nullable().default(null), note: z.string().trim().max(400).nullable().default(null) }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "alerts acknowledged", `${body.keys.length === 1 ? body.keys[0] : `${body.keys.length} alerts`}${body.note ? `: ${body.note}` : ""}`, ["alerts"], async (s) => {
          for (const key of body.keys) await ops.ackAlert(s, { key, days: body.days, note: body.note, by: actor.name });
        });
      },
    }),
    route({
      method: "post", path: "/connections/:id/alerts/unack", role: "operator", tag: "Alerts", summary: "Take acknowledgements back", params: id, body: z.object({ keys: z.array(z.string().min(1).max(400)).min(1).max(200) }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "acknowledgements removed", body.keys.length === 1 ? body.keys[0]! : `${body.keys.length} alerts`, ["alerts"], async (s) => {
          for (const key of body.keys) await ops.unackAlert(s, key);
        });
      },
    }),

    route({
      method: "post", path: "/connections/:id/targets", role: "admin", tag: "Targets", summary: "Register a database to measure", params: id,
      body: z.intersection(z.object({ name: targetName }), z.discriminatedUnion("via", [
        z.object({ via: z.literal("login"), connect: z.string().trim().min(1).max(2000), user: z.string().trim().min(1).max(130), password: z.string().min(1).max(200), globalName: z.string().trim().max(128).nullable().default(null) }),
        z.object({ via: z.literal("link"), dbLink: z.string().trim().min(1).max(128) }),
      ])),
      handle: async ({ params, body, actor }) => ({ output: await change(params.id, actor, "target added", body.name, ["targets"], (s) => ops.addTarget(s, body), LINK_MS) }),
    }),
    route({
      method: "post", path: "/connections/:id/targets/:name/ping", role: "viewer", tag: "Targets", summary: "Does the target answer, can its reader read, when does its password expire", params: target,
      handle: ({ params }) => db.use(params.id, "ping target", (s) => ops.pingTarget(s, params.name), { timeoutMs: LINK_MS }),
    }),
    route({
      method: "patch", path: "/connections/:id/targets/:name", role: "operator", tag: "Targets", summary: "Pause or resume collection", params: target, body: z.object({ enabled: z.boolean() }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, body.enabled ? "target resumed" : "target paused", params.name, ["targets"], (s) => ops.setTargetEnabled(s, params.name, body.enabled));
      },
    }),
    route({
      method: "put", path: "/connections/:id/targets/:name/password", role: "admin", tag: "Targets", summary: "The reader has a new password", params: target, body: z.object({ password: z.string().min(1).max(200) }),
      handle: async ({ params, body, actor }) => {
        await change(params.id, actor, "target password changed", params.name, ["targets"], (s) => ops.setTargetPassword(s, params.name, body.password), LINK_MS);
      },
    }),
    route({
      method: "put", path: "/connections/:id/targets/:name/address", role: "admin", tag: "Targets", summary: "The target moved: same database, new address", params: target,
      body: z.object({ connect: z.string().trim().min(1).max(2000), password: z.string().min(1).max(200), globalName: z.string().trim().max(128).nullable().default(null) }),
      handle: async ({ params, body, actor }) => ({
        output: await change(params.id, actor, "target moved", `${params.name}: ${body.connect}`, ["targets"], (s) => ops.moveTarget(s, params.name, body.connect, body.password, body.globalName), LINK_MS),
      }),
    }),
    route({
      method: "post", path: "/connections/:id/targets/:name/rewind", role: "admin", tag: "Targets", summary: "The target's snapshots went back: delete copies above a snapshot and collect again from there", params: target,
      body: z.object({ dbid, snapId: z.number().int().nonnegative() }),
      handle: async ({ params, body, actor }) => ({
        output: await change(params.id, actor, "target rewound", `${params.name} to snapshot ${body.snapId}`, ["targets"], (s) => ops.rewindTarget(s, params.name, body.dbid, body.snapId), LINK_MS),
      }),
    }),
    route({
      method: "delete", path: "/connections/:id/targets/:name", role: "admin", tag: "Targets", summary: "Forget a target and delete its copies. They cannot be pulled again once its AWR has aged out.", params: target,
      query: z.object({ confirm: z.string(), dbid: z.coerce.number().int().optional().describe("release only this DBID of the target") }),
      handle: async ({ params, query, actor }) => {
        if (query.confirm !== params.name) throw new AppError(422, "not_confirmed", "send the target's name as confirm");
        return { output: await change(params.id, actor, "target removed", `${params.name}${query.dbid ? `, only DBID ${query.dbid}` : ""}`, ["targets", "alerts"], (s) => ops.removeTarget(s, params.name, query.dbid ?? null), 30 * 60_000) };
      },
    }),
  ];
}
