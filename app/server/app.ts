import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { AppError, oracleMessage } from "./errors.ts";
import { EventBus } from "./events.ts";
import { fillCalendar, metrics } from "./feeds.ts";
import { Auth } from "./http/auth.ts";
import { mount, openApi } from "./http/route.ts";
import { deliveryRoutes } from "./http/routes/delivery.ts";
import { repositoryRoutes } from "./http/routes/repository.ts";
import { retentionDays, systemRoutes } from "./http/routes/system.ts";
import { workRoutes } from "./http/routes/work.ts";
import { Dispatcher } from "./notify/dispatcher.ts";
import { OracleGateway } from "./oracle/gateway.ts";
import { Poller } from "./poller.ts";
import { Scheduler } from "./scheduler.ts";
import { SecretBox } from "./secrets.ts";
import type { Services } from "./services.ts";
import { runScript } from "./sqlplus/index.ts";
import { Database } from "./store/db.ts";
import { Store } from "./store/store.ts";
import { TaskRunner } from "./tasks/runner.ts";

const API = "/api/v1";

export function createServices(config: Config): Services {
  const store = new Store(new Database(config.dataDir), SecretBox.open(config.dataDir, config.secretKey));
  const db = new OracleGateway(store);
  const bus = new EventBus();
  const runner = new TaskRunner({ store, db, bus, dataDir: config.dataDir, suiteRoot: config.suiteRoot, runScript });
  const dispatcher = new Dispatcher(store, config.publicUrl);
  const scheduler = new Scheduler(store, runner, dispatcher, bus);
  const poller = new Poller(store, db, bus, dispatcher);
  return { config, store, db, bus, runner, dispatcher, scheduler, poller, auth: new Auth(store, config) };
}

export function createHttp(sv: Services): Hono {
  const { config, auth } = sv;
  const app = new Hono();
  app.onError((e, c) => {
    if (e instanceof AppError) return c.json({ error: { code: e.code, message: e.message } }, e.status);
    console.error(e);
    return c.json({ error: { code: "internal", message: oracleMessage(e) } }, 500);
  });
  app.use(compress());
  app.use(async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "same-origin");
    if (!c.res.headers.has("content-security-policy")) {
      c.header("content-security-policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
    }
  });

  const routes = [...systemRoutes(sv), ...repositoryRoutes(sv), ...workRoutes(sv), ...deliveryRoutes(sv)];
  mount(app, API, routes, auth);
  const spec = openApi(routes, API, config.version);
  app.get(`${API}/openapi.json`, (c) => {
    auth.require(c, "viewer");
    return c.json(spec);
  });
  app.all(`${API}/*`, () => {
    throw new AppError(404, "not_found", "there is no such API address");
  });

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/metrics", async (c) => {
    auth.require(c, "viewer");
    return c.text(await metrics(sv), 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
  });
  // Calendar programs cannot send a header, so this one address takes an API token in its query.
  app.get("/calendar.ics", async (c) => {
    const token = c.req.query("token");
    if (token ? !auth.byToken(token) : !auth.actor(c)) throw new AppError(401, "signed_out", "add ?token= with an API token");
    const days = Math.min(3650, Math.max(1, Number(c.req.query("days") ?? 365) || 365));
    return c.body(await fillCalendar(sv, c.req.query("connection") ?? null, days), 200, { "content-type": "text/calendar; charset=utf-8" });
  });
  app.get("/desktop", (c) => {
    auth.desktop(c, c.req.query("token") ?? "");
    return c.redirect("/");
  });

  if (config.webRoot) {
    // Absolute: Electron opens no file inside its package through a path with "..".
    const root = config.webRoot;
    const index = join(config.webRoot, "index.html");
    app.use("/assets/*", serveStatic({ root, onFound: (_p, c) => { c.header("cache-control", "public, max-age=31536000, immutable"); } }));
    app.get("/assets/*", () => {
      throw new AppError(404, "not_found", "there is no such file in this version of the app");
    });
    app.use("*", serveStatic({ root }));
    // Read each time: an upgrade replaces it, and the assets it names, under a running server.
    app.get("*", async (c) => c.html(await readFile(index, "utf8"), 200, { "cache-control": "no-cache" }));
  }
  return app;
}

export interface RunningApp {
  url: string;
  services: Services;
  close(): Promise<void>;
}

export async function start(config: Config): Promise<RunningApp> {
  const services = createServices(config);
  const app = createHttp(services);
  const server = await new Promise<ServerType>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => resolve(s));
    s.on("error", reject);
  });
  const { port } = server.address() as AddressInfo;
  services.dispatcher.start();
  services.runner.resume();
  services.scheduler.reload();
  services.poller.start();
  const prune = () => void services.runner.prune(retentionDays(services.store));
  const daily = setInterval(prune, 6 * 3600_000);
  prune();
  return {
    url: `http://${config.host.includes(":") ? `[${config.host}]` : config.host}:${port}`,
    services,
    async close() {
      clearInterval(daily);
      services.poller.stop();
      await services.dispatcher.stop();
      services.scheduler.stop();
      server.close();
      if ("closeAllConnections" in server) server.closeAllConnections();
      await services.runner.close();
      await services.db.close();
      services.store.db.close();
    },
  };
}
