import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { z } from "zod";
import { roleAllows, TASK_STATES } from "../../../shared/domain.ts";
import { AppError, notFound } from "../../errors.ts";
import { nextRuns } from "../../scheduler.ts";
import type { Services } from "../../services.ts";
import { findKind, kindInfo, parseParams, taskKinds } from "../../tasks/kinds.ts";
import type { Actor } from "../auth.ts";
import { route, type Route } from "../route.ts";
import { id } from "./system.ts";

const params = z.record(z.string(), z.unknown()).default({});

export function workRoutes({ store, runner, scheduler }: Services): Route[] {
  const tag = "Tasks";
  const sched = "Schedules";
  const mayRun = (kind: string, actor: Actor) => {
    const k = findKind(kind);
    if (!roleAllows(actor.role, k.role)) throw new AppError(403, "forbidden", `${k.title} needs the ${k.role} role`);
    return k;
  };
  const scheduleBody = z.object({
    name: z.string().trim().min(1).max(100), enabled: z.boolean().default(true), cron: z.string().trim().min(9).max(100), timezone: z.string().max(60), connectionId: z.uuid(),
    kind: z.string(), params, channelIds: z.array(z.uuid()).max(20).default([]), keep: z.number().int().min(1).max(1000).nullable().default(null),
  });
  const checkSchedule = (b: z.output<typeof scheduleBody>, actor: Actor) => {
    const k = mayRun(b.kind, actor);
    if (!k.schedulable) throw new AppError(422, "not_schedulable", `${k.title} cannot be scheduled`);
    if (!store.connection(b.connectionId)) throw notFound("this connection");
    nextRuns(b.cron, b.timezone, 1);
    return { ...b, params: parseParams(k, b.params) };
  };
  return [
    route({ method: "get", path: "/task-kinds", role: "viewer", tag, summary: "Everything the app can run, with its parameters", handle: () => [...taskKinds.values()].map(kindInfo) }),
    route({
      method: "get", path: "/tasks", role: "viewer", tag, summary: "Task history, newest first",
      query: z.object({
        connection: z.uuid().optional(), kind: z.string().optional().describe("a kind, or a prefix with *: report.*"), schedule: z.uuid().optional(),
        state: z.string().optional().describe("comma list"), before: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(50),
      }),
      handle: ({ query }) => store.tasks({
        connectionId: query.connection, kind: query.kind, scheduleId: query.schedule, before: query.before, limit: query.limit,
        states: query.state?.split(",").map((s) => z.enum(TASK_STATES).parse(s)),
      }).map((t) => runner.toInfo(t)),
    }),
    route({
      method: "post", path: "/tasks", role: "viewer", tag, summary: "Run something now", body: z.object({ connectionId: z.uuid(), kind: z.string(), params }),
      handle: ({ body, actor }) => {
        mayRun(body.kind, actor);
        const t = runner.submit({ ...body, trigger: actor.via === "token" ? "api" : "manual", actor: actor.name });
        store.addAudit(actor.name, "task started", body.connectionId, t.title);
        return t;
      },
    }),
    route({ method: "get", path: "/tasks/:id", role: "viewer", tag, summary: "One task", params: id, handle: ({ params: p }) => runner.info(p.id) }),
    route({
      method: "get", path: "/tasks/:id/log", role: "viewer", tag, summary: "What a task printed", params: id, query: z.object({ after: z.coerce.number().int().default(-1) }),
      handle: ({ params: p, query }) => store.taskLog(p.id, query.after),
    }),
    route({
      method: "post", path: "/tasks/:id/cancel", role: "viewer", tag, summary: "Stop a task", params: id,
      handle: async ({ params: p, actor }) => {
        const t = runner.info(p.id);
        if (t.actor !== actor.name && !roleAllows(actor.role, "operator")) throw new AppError(403, "forbidden", "stopping someone else's task needs the operator role");
        store.addAudit(actor.name, "task stopped", t.connectionId, t.title);
        return runner.cancel(p.id);
      },
    }),
    route({
      method: "delete", path: "/tasks/:id", role: "operator", tag, summary: "Delete a finished task with its files", params: id,
      handle: async ({ params: p }) => {
        await runner.remove(p.id);
      },
    }),
    route({
      method: "get", path: "/artifacts/:id", role: "viewer", tag, summary: "A file a task wrote", answers: "the file", params: id, query: z.object({ download: z.stringbool().default(false) }),
      handle: ({ params: p, query, c }) => {
        const a = store.artifact(p.id);
        if (!a) throw notFound("this file");
        return c.body(Readable.toWeb(createReadStream(a.path)) as ReadableStream, 200, {
          "content-type": a.mime.startsWith("text/") ? `${a.mime}; charset=utf-8` : a.mime, "content-length": String(a.bytes),
          "content-disposition": `${query.download ? "attachment" : "inline"}; filename="${a.name}"`,
          // A report is a page of its own: its scripts run without this app's origin, cookies or API.
          "content-security-policy": "sandbox allow-scripts allow-popups allow-downloads allow-modals", "cache-control": "private, max-age=31536000, immutable",
        });
      },
    }),

    route({ method: "get", path: "/schedules", role: "viewer", tag: sched, summary: "List schedules", handle: () => store.schedules().map((s) => scheduler.info(s)) }),
    route({
      method: "get", path: "/schedule-preview", role: "viewer", tag: sched, summary: "The next runs of a cron expression",
      query: z.object({ cron: z.string(), timezone: z.string(), n: z.coerce.number().int().min(1).max(200).default(5) }),
      handle: ({ query }) => nextRuns(query.cron, query.timezone, query.n).map((d) => d.toISOString()),
    }),
    route({
      method: "post", path: "/schedules", role: "operator", tag: sched, summary: "Schedule a report or an operation", body: scheduleBody,
      handle: ({ body, actor }) => {
        const sid = store.saveSchedule(null, { ...checkSchedule(body, actor), createdBy: actor.name });
        scheduler.reload();
        store.addAudit(actor.name, "schedule added", body.connectionId, body.name);
        return scheduler.info(store.schedule(sid)!);
      },
    }),
    route({
      method: "put", path: "/schedules/:id", role: "operator", tag: sched, summary: "Change a schedule", params: id, body: scheduleBody,
      handle: ({ params: p, body, actor }) => {
        const have = store.schedule(p.id);
        if (!have) throw notFound("this schedule");
        store.saveSchedule(p.id, { ...checkSchedule(body, actor), createdBy: have.createdBy });
        scheduler.reload();
        store.addAudit(actor.name, "schedule changed", body.connectionId, body.name);
        return scheduler.info(store.schedule(p.id)!);
      },
    }),
    route({
      method: "delete", path: "/schedules/:id", role: "operator", tag: sched, summary: "Delete a schedule; its reports stay in the history", params: id,
      handle: ({ params: p, actor }) => {
        const s = store.schedule(p.id);
        if (!s) throw notFound("this schedule");
        store.deleteSchedule(p.id);
        scheduler.reload();
        store.addAudit(actor.name, "schedule deleted", s.connectionId, s.name);
      },
    }),
    route({
      method: "post", path: "/schedules/:id/run", role: "operator", tag: sched, summary: "Run a schedule now, deliveries included", params: id,
      handle: ({ params: p, actor }) => {
        const t = scheduler.fire(p.id, actor.name);
        if (!t) throw notFound("this schedule");
        return t;
      },
    }),
  ];
}
