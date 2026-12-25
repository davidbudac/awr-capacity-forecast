import { getConnInfo } from "@hono/node-server/conninfo";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ROLES, type ServerEvent } from "../../../shared/domain.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashPassword, randomToken } from "../../secrets.ts";
import type { Services } from "../../services.ts";
import { route, type Route } from "../route.ts";

export const id = z.object({ id: z.uuid() });
const username = z.string().trim().regex(/^[A-Za-z0-9._@-]{2,64}$/, "use 2 to 64 letters, digits, dots, dashes or @");
const password = z.string().min(10, "use at least 10 characters").max(200);

export const DEFAULT_RETENTION_DAYS = 90;
export const retentionDays = (store: Services["store"]) => Number(store.setting("task_retention_days") ?? DEFAULT_RETENTION_DAYS);

export function systemRoutes({ config, store, bus, auth }: Services): Route[] {
  const tag = "Session";
  const admin = "Administration";
  const lastAdmin = (userId: string) => {
    if (!store.users().some((u) => u.role === "admin" && u.id !== userId)) throw new AppError(409, "last_admin", "this is the only administrator: make another one first");
  };
  return [
    route({ method: "get", path: "/session", role: "anyone", tag, summary: "Who is signed in", handle: ({ c }) => auth.session(c) }),
    route({
      method: "post", path: "/setup", role: "anyone", tag, summary: "Create the first administrator", body: z.object({ username, password, code: z.string().default("") }),
      handle: async ({ c, body }) => {
        await auth.setup(c, body.username, body.password, body.code);
      },
    }),
    route({
      method: "post", path: "/login", role: "anyone", tag, summary: "Sign in", body: z.object({ username: z.string(), password: z.string() }),
      handle: async ({ c, body }) => {
        await auth.login(c, body.username, body.password, getConnInfo(c).remote.address ?? "");
      },
    }),
    route({ method: "post", path: "/logout", role: "viewer", tag, summary: "Sign out", handle: ({ c }) => auth.logout(c) }),
    route({
      method: "post", path: "/session/password", role: "viewer", tag, summary: "Change your own password", body: z.object({ current: z.string(), next: password }),
      handle: async ({ c, body, actor }) => {
        if (!actor.userId) throw new AppError(403, "forbidden", "a token has no password");
        await auth.login(c, actor.name, body.current, "password change");
        store.setUserPassword(actor.userId, await hashPassword(body.next));
        await auth.login(c, actor.name, body.next, "password change");
      },
    }),
    route({
      method: "get", path: "/events", role: "viewer", tag: "Events", answers: "text/event-stream", summary: "Task progress, data changes and new alerts as they happen (server-sent events)",
      handle: ({ c }) => streamSSE(c, async (stream) => {
        const waiting: ServerEvent[] = [{ type: "hello" }];
        let wake: () => void = () => {};
        const off = bus.subscribe((e) => {
          waiting.push(e);
          wake();
        });
        stream.onAbort(() => {
          off();
          wake();
        });
        // Asked again each time something is sent: a sign-out, a removed user or a revoked token ends the stream.
        while (!stream.aborted && auth.actor(c)) {
          for (const e of waiting.splice(0)) await stream.writeSSE({ data: JSON.stringify(e) });
          if (waiting.length) continue;
          // A comment every 25 s keeps proxies from closing a quiet stream.
          const quiet = await new Promise<boolean>((resolve) => {
            const t = setTimeout(() => resolve(true), 25_000);
            wake = () => {
              clearTimeout(t);
              resolve(false);
            };
          });
          if (quiet && !stream.aborted) await stream.write(": still here\n\n");
        }
        off();
      }),
    }),

    route({
      method: "get", path: "/about", role: "viewer", tag: admin, summary: "Version and where this server keeps things",
      handle: ({ actor }) => ({ version: config.version, publicUrl: config.publicUrl, ...(actor.role === "admin" ? { dataDir: config.dataDir, suiteRoot: config.suiteRoot, node: process.version, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() } : {}) }),
    }),
    route({ method: "get", path: "/users", role: "admin", tag: admin, summary: "List users", handle: () => store.users() }),
    route({
      method: "post", path: "/users", role: "admin", tag: admin, summary: "Add a user", body: z.object({ username, password, role: z.enum(ROLES) }),
      handle: async ({ body, actor }) => {
        if (store.userForLogin(body.username)) throw new AppError(409, "exists", `there is a user ${body.username} already`);
        const u = store.createUser(body.username, await hashPassword(body.password), body.role);
        store.addAudit(actor.name, "user added", null, `${u.username}, ${u.role}`);
        return u;
      },
    }),
    route({
      method: "patch", path: "/users/:id", role: "admin", tag: admin, summary: "Change a user's role or password", params: id,
      body: z.object({ role: z.enum(ROLES).optional(), password: password.optional() }),
      handle: async ({ params, body, actor }) => {
        const u = store.users().find((x) => x.id === params.id);
        if (!u) throw notFound("this user");
        if (body.role && body.role !== "admin" && u.role === "admin") lastAdmin(u.id);
        if (body.role) store.setUserRole(u.id, body.role);
        if (body.password) store.setUserPassword(u.id, await hashPassword(body.password));
        store.addAudit(actor.name, "user changed", null, `${u.username}${body.role ? `, role ${body.role}` : ""}${body.password ? ", new password" : ""}`);
      },
    }),
    route({
      method: "delete", path: "/users/:id", role: "admin", tag: admin, summary: "Remove a user", params: id,
      handle: ({ params, actor }) => {
        const u = store.users().find((x) => x.id === params.id);
        if (!u) throw notFound("this user");
        if (u.role === "admin") lastAdmin(u.id);
        store.deleteUser(u.id);
        store.addAudit(actor.name, "user removed", null, u.username);
      },
    }),
    route({ method: "get", path: "/tokens", role: "admin", tag: admin, summary: "List API tokens", handle: () => store.tokens() }),
    route({
      method: "post", path: "/tokens", role: "admin", tag: admin, summary: "Create an API token; the answer is the only time its value is shown",
      body: z.object({ name: z.string().trim().min(1).max(80), role: z.enum(ROLES), days: z.number().int().min(1).max(3650).nullable().default(null) }),
      handle: ({ body, actor }) => {
        const value = `awrcap_${randomToken(24)}`;
        const token = store.createToken(body.name, value, body.role, actor.name, body.days === null ? null : new Date(Date.now() + body.days * 86_400_000).toISOString());
        store.addAudit(actor.name, "token created", null, `${token.name}, ${token.role}`);
        return { token, value };
      },
    }),
    route({
      method: "delete", path: "/tokens/:id", role: "admin", tag: admin, summary: "Revoke an API token", params: id,
      handle: ({ params, actor }) => {
        store.deleteToken(params.id);
        store.addAudit(actor.name, "token revoked", null, params.id);
      },
    }),
    route({ method: "get", path: "/settings", role: "admin", tag: admin, summary: "App settings", handle: () => ({ taskRetentionDays: retentionDays(store) }) }),
    route({
      method: "put", path: "/settings", role: "admin", tag: admin, summary: "Change app settings", body: z.object({ taskRetentionDays: z.number().int().min(1).max(3650) }),
      handle: ({ body, actor }) => {
        store.setSetting("task_retention_days", String(body.taskRetentionDays));
        store.addAudit(actor.name, "settings changed", null, `task history kept ${body.taskRetentionDays} days`);
      },
    }),
    route({
      method: "get", path: "/audit", role: "admin", tag: admin, summary: "Who changed what",
      query: z.object({ before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }),
      handle: ({ query }) => store.audit(query.limit, query.before),
    }),
  ];
}
