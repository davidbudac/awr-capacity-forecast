import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Role } from "../../shared/domain.ts";
import { AppError } from "../errors.ts";
import type { Actor, Auth } from "./auth.ts";

type Shape = z.ZodObject | undefined;
type Out<S> = S extends z.ZodType ? z.output<S> : Record<never, never>;

export interface RouteContext<P, Q, B> {
  params: P;
  query: Q;
  body: B;
  actor: Actor;
  c: Context;
}

/** One API operation. The same declaration checks the caller, parses the input and writes the OpenAPI document. */
export interface Route {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  role: Role | "anyone";
  tag: string;
  summary: string;
  params?: z.ZodObject | undefined;
  query?: z.ZodObject | undefined;
  body?: z.ZodType | undefined;
  /** What a non-JSON answer is. */
  answers?: string | undefined;
  handle(ctx: RouteContext<any, any, any>): unknown;
}

export function route<P extends Shape = undefined, Q extends Shape = undefined, B extends z.ZodType | undefined = undefined>(
  r: Omit<Route, "params" | "query" | "body" | "handle"> & { params?: P; query?: Q; body?: B; handle(ctx: RouteContext<Out<P>, Out<Q>, B extends z.ZodType ? z.output<B> : undefined>): unknown },
): Route {
  return r as Route;
}

function parse(schema: z.ZodType, value: unknown, where: string): unknown {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new AppError(422, "bad_input", r.error.issues.map((i) => `${i.path.join(".") || where}: ${i.message}`).join("\n"));
}

const ANONYMOUS: Actor = { name: "", role: "viewer", userId: null, via: "session" };

export function mount(app: Hono, base: string, routes: readonly Route[], auth: Auth): void {
  for (const r of routes) {
    app.on(r.method.toUpperCase(), base + r.path, async (c) => {
      if (r.role === "anyone") auth.sameSite(c);
      const actor = r.role === "anyone" ? ANONYMOUS : auth.require(c, r.role);
      const params = r.params ? parse(r.params, c.req.param(), "address") : {};
      const query = r.query ? parse(r.query, c.req.query(), "query") : {};
      let body: unknown;
      if (r.body) {
        const raw = await c.req.json().catch(() => {
          throw new AppError(400, "bad_json", "the request body is not JSON");
        });
        body = parse(r.body, raw, "body");
      }
      const out = await r.handle({ params, query, body, actor, c });
      if (out instanceof Response) return out;
      return out === undefined ? c.body(null, 204) : c.json(out as object);
    });
  }
}

export function openApi(routes: readonly Route[], base: string, version: string): object {
  const paths: Record<string, Record<string, unknown>> = {};
  const inputs = (schema: z.ZodObject | undefined, where: "path" | "query") => {
    if (!schema) return [];
    const js = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as { properties?: Record<string, { description?: string }>; required?: string[] };
    return Object.entries(js.properties ?? {}).map(([name, s]) => ({
      name, in: where, required: where === "path" || (js.required?.includes(name) ?? false), schema: s, ...(s.description ? { description: s.description } : {}),
    }));
  };
  for (const r of routes) {
    const path = base + r.path.replace(/:(\w+)/g, "{$1}");
    (paths[path] ??= {})[r.method] = {
      tags: [r.tag], summary: r.summary,
      ...(r.role === "anyone" ? { security: [] } : { description: `Needs the ${r.role} role.` }),
      parameters: [...inputs(r.params, "path"), ...inputs(r.query, "query")],
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: z.toJSONSchema(r.body, { io: "input", unrepresentable: "any" }) } } } } : {}),
      responses: {
        200: { description: r.answers ?? "JSON", content: { [r.answers ?? "application/json"]: {} } },
        "4XX": { description: "What is wrong, in words", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "AWR Capacity Control Center", version, description: "Create a token under Settings, API tokens, and send it as `Authorization: Bearer <token>`." },
    security: [{ token: [] }],
    components: {
      securitySchemes: { token: { type: "http", scheme: "bearer" } },
      schemas: { Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] } }, required: ["error"] } },
    },
    paths,
  };
}
