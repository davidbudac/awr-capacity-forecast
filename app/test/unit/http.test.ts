import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN, signedIn, tempDir, testServer, type Client } from "../support/server.ts";

const CONNECTION = { name: "Production", connectString: "db.example.com/pdb1", username: "awrcap", password: "a-db-password", schema: null, readOnly: false };
async function withRole(admin: Client, role: "viewer" | "operator"): Promise<Client> {
  await admin.call("POST", "users", { username: role, password: "long enough 1", role });
  const c = admin.other();
  assert.equal((await c.call("POST", "login", { username: role, password: "long enough 1" })).status, 204);
  return c;
}

test("the first visitor of a new local server becomes the administrator, the second does not", async (t) => {
  const c = testServer(t);
  assert.equal((await c.call("GET", "session")).body.setup, "open");
  assert.equal((await c.call("GET", "connections")).status, 401);
  assert.equal((await c.call("POST", "setup", { ...ADMIN, password: "short" })).status, 422);
  assert.equal((await c.call("POST", "setup", ADMIN)).status, 204);
  assert.deepEqual((await c.call("GET", "session")).body.user.role, "admin");
  assert.equal((await c.other().call("POST", "setup", ADMIN)).body.error.code, "already_set_up");
});
test("two first visitors at once make one administrator", async (t) => {
  const c = testServer(t);
  const answers = await Promise.all(["ann", "bob", "cy"].map((username) => c.other().call("POST", "setup", { ...ADMIN, username })));
  assert.deepEqual(answers.map((a) => a.status).sort(), [204, 409, 409]);
  assert.equal(c.services.store.userCount(), 1);
});
test("a server others can reach asks for the code in its log", async (t) => {
  assert.equal((await testServer(t, { publicUrl: "https://awr.example.com" }).call("GET", "session")).body.setup, "code", "behind a proxy");
  const c = testServer(t, { host: "0.0.0.0" });
  assert.equal((await c.call("GET", "session")).body.setup, "code");
  assert.equal((await c.call("POST", "setup", ADMIN)).body.error.code, "wrong_code");
  assert.equal((await c.call("POST", "setup", { ...ADMIN, code: c.services.auth.setupCode })).status, 204);
});
test("five wrong passwords lock the name for a minute, the right one included", async (t) => {
  const c = (await signedIn(t)).other();
  for (let i = 0; i < 5; i++) assert.equal((await c.call("POST", "login", { ...ADMIN, password: `wrong ${i}` })).status, 401);
  assert.equal((await c.call("POST", "login", ADMIN)).body.error.code, "locked");
});
test("a form of another site cannot write: the header is missing", async (t) => {
  assert.equal((await testServer(t).call("POST", "setup", ADMIN, { "x-awrcap": "" })).body.error.code, "bad_origin");
  const c = await signedIn(t);
  assert.equal((await c.other().call("POST", "login", ADMIN, { "x-awrcap": "" })).body.error.code, "bad_origin");
  assert.equal((await c.call("POST", "users", { username: "mallory", password: "long enough 1", role: "admin" }, { "x-awrcap": "" })).body.error.code, "bad_origin");
});

test("every route refuses who is not signed in, and names what it needs", async (t) => {
  const admin = await signedIn(t);
  const viewer = await withRole(admin, "viewer");
  const spec = (await admin.call("GET", "openapi.json")).body as { paths: Record<string, Record<string, { description?: string; security?: [] }>> };
  const operations = Object.entries(spec.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, o]) => ({ method: method.toUpperCase(), path: path.replace(/\{\w+\}/g, "0b6e7c1e-7a34-4a53-9d0e-0c2f6a0b7a11"), o })));
  assert.ok(operations.length > 60, `${operations.length} operations`);
  const outside = admin.other();
  for (const { method, path, o } of operations) {
    if (o.security || path.endsWith("/events")) continue;
    assert.equal((await outside.call(method, path, method === "GET" ? undefined : {})).status, 401, `${method} ${path}`);
    if (!/viewer/.test(o.description ?? "")) assert.equal((await viewer.call(method, path, method === "GET" ? undefined : {})).status, 403, `${method} ${path} as viewer`);
  }
});

test("a password never leaves: not in lists, not in the store file", async (t) => {
  const c = await signedIn(t);
  await c.call("POST", "connections", CONNECTION);
  await c.call("POST", "channels", { name: "Mail", type: "email", config: { to: ["a@example.com"], from: "b@example.com", host: "smtp.example.com", port: 587, password: "a-mail-password", user: "u" } });
  const seen = JSON.stringify([(await c.call("GET", "connections")).body, (await c.call("GET", "channels")).body, (await c.call("GET", "audit")).body]);
  assert.ok(!/a-db-password|a-mail-password/.test(seen));
  assert.deepEqual((await c.call("GET", "channels")).body[0].secretsSet, ["password"]);
  const rows = JSON.stringify([c.services.store.db.all("SELECT * FROM connections"), c.services.store.db.all("SELECT * FROM channels")]);
  assert.ok(!/a-db-password|a-mail-password/.test(rows));
});
test("an empty secret keeps the stored one, and is asked for when it would go somewhere else", async (t) => {
  const c = await signedIn(t);
  const cases = [
    { type: "webhook", config: { url: "https://ops.example.com/h", secret: "keep-me" }, secret: "secret", keeps: { authorization: "Bearer x" }, moves: { url: "https://evil.example.com/h" } },
    { type: "pagerduty", config: { routingKey: "keep-me-too" }, secret: "routingKey", keeps: {}, moves: { url: "https://evil.example.com/h" } },
    { type: "email", config: { to: ["a@example.com"], from: "b@example.com", host: "smtp.example.com", port: 587, user: "u", password: "keep-me" }, secret: "password", keeps: { to: ["c@example.com"] }, moves: { host: "evil.example.com" } },
  ];
  for (const { type, config, secret, keeps, moves } of cases) {
    const { body: ch } = await c.call("POST", "channels", { name: type, type, config });
    const edit = (more: object) => c.call("PUT", `channels/${ch.id}`, { name: type, enabled: true, config: { ...config, [secret]: "", ...more } });
    assert.equal((await edit(keeps)).status, 200, type);
    assert.equal(c.services.store.channel(ch.id)!.config[secret], (config as Record<string, unknown>)[secret], type);
    assert.equal((await edit(moves)).body.error.code, "secret_needed", type);
    assert.equal((await edit({ ...moves, authorization: null, [secret]: "a-new-secret" })).status, 200, type);
    assert.equal(c.services.store.channel(ch.id)!.config.authorization || "", "", type);
  }
});
test("a stored password is tried and kept only for the address and user it was entered for", async (t) => {
  const c = await signedIn(t);
  const { body: made } = await c.call("POST", "connections", CONNECTION);
  const { password: _, ...rest } = CONNECTION;
  for (const other of [{ connectString: "evil.example.com/pdb1" }, { username: "system" }]) {
    assert.equal((await c.call("POST", "connections/test", { ...rest, ...other, id: made.id })).body.error.code, "password_needed");
    assert.equal((await c.call("PUT", `connections/${made.id}`, { ...rest, ...other })).body.error.code, "password_needed");
  }
  assert.equal((await c.call("PUT", `connections/${made.id}`, { ...rest, name: "Prod" })).status, 200);
});
test("a connection in use keeps its settings, a new repository starts at its present", async (t) => {
  const c = await signedIn(t);
  const { store } = c.services;
  const { body: made } = await c.call("POST", "connections", CONNECTION);
  store.setAlertCursor(made.id, "42");
  const task = store.createTask({ connectionId: made.id, kind: "op.refresh", title: "Refresh", params: {}, trigger: "manual", scheduleId: null, actor: "admin" });
  const put = (more: object) => c.call("PUT", `connections/${made.id}`, { ...CONNECTION, password: undefined, ...more });
  assert.equal((await put({ readOnly: true })).body.error.code, "running");
  assert.equal((await put({ schema: "OTHER" })).body.error.code, "running");
  assert.equal((await put({ name: "Prod" })).status, 200);
  store.endTask(task.id, "ok", null);
  assert.equal((await put({ readOnly: true })).status, 200);
  assert.equal(store.alertCursor(made.id), "42");
  assert.equal((await put({ schema: "OTHER" })).status, 200);
  assert.equal(store.alertCursor(made.id), null);
});
test("only the suite's own jobs can be touched", async (t) => {
  const c = await signedIn(t);
  const { body: made } = await c.call("POST", "connections", CONNECTION);
  for (const verb of ["run", "stop", "enable", "disable"]) assert.equal((await c.call("POST", `connections/${made.id}/jobs/CAPACITY_BILLING/${verb}`)).status, 422, verb);
});
test("an event stream ends with the token it was opened with", async (t) => {
  const c = await signedIn(t);
  const { body } = await c.call("POST", "tokens", { name: "Watcher", role: "viewer" });
  const stream = await c.open("events", { authorization: `Bearer ${body.value}` });
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /hello/);
  await c.call("DELETE", `tokens/${body.token.id}`);
  c.services.bus.emit({ type: "changed", connectionId: "x", topics: ["run"] });
  assert.equal((await reader.read()).done, true);
});

test("the last administrator cannot be removed or demoted", async (t) => {
  const c = await signedIn(t);
  const me = (await c.call("GET", "users")).body[0];
  assert.equal((await c.call("DELETE", `users/${me.id}`)).body.error.code, "last_admin");
  assert.equal((await c.call("PATCH", `users/${me.id}`, { role: "viewer" })).body.error.code, "last_admin");
});

test("a token works until it is revoked and is shown once", async (t) => {
  const c = await signedIn(t);
  const { body } = await c.call("POST", "tokens", { name: "Grafana", role: "viewer" });
  const auth = { authorization: `Bearer ${body.value}` };
  assert.equal((await c.other().call("GET", "task-kinds", undefined, auth)).status, 200);
  assert.equal((await c.other().call("GET", "users", undefined, auth)).status, 403);
  assert.equal((await c.other().call("GET", "/calendar.ics?token=wrong")).status, 401);
  assert.ok(!JSON.stringify((await c.call("GET", "tokens")).body).includes(body.value));
  await c.call("DELETE", `tokens/${body.token.id}`);
  assert.equal((await c.other().call("GET", "task-kinds", undefined, auth)).status, 401);
});

test("a schedule is checked before it is kept", async (t) => {
  const c = await signedIn(t);
  const { body: connection } = await c.call("POST", "connections", CONNECTION);
  const schedule = { name: "Monday briefing", enabled: true, cron: "0 7 * * 1", timezone: "Europe/Prague", connectionId: connection.id, kind: "report.brief", params: {}, channelIds: [], keep: 5 };
  assert.equal((await c.call("POST", "schedules", { ...schedule, cron: "0 7 * *" })).status, 422);
  assert.equal((await c.call("POST", "schedules", { ...schedule, kind: "op.purge" })).status, 422);
  assert.equal((await c.call("POST", "schedules", { ...schedule, params: { topN: -1 } })).status, 422);
  const { body } = await c.call("POST", "schedules", schedule);
  t.after(() => c.services.scheduler.stop());
  assert.ok(Date.parse(body.nextRunAt) > Date.now());
  assert.equal((await c.call("GET", "schedules")).body.length, 1);
});

test("a read-only connection starts no job and changes nothing", async (t) => {
  const c = await signedIn(t);
  const { body: connection } = await c.call("POST", "connections", { ...CONNECTION, readOnly: true });
  assert.equal((await c.call("POST", "tasks", { connectionId: connection.id, kind: "op.refresh" })).body.error.code, "read_only");
  assert.equal((await c.call("PATCH", `connections/${connection.id}/config`, { values: { dtf_warn: 60 } })).body.error.code, "read_only");
});

test("an address that does not exist is a JSON 404", async (t) => {
  const c = await signedIn(t);
  assert.deepEqual([(await c.call("GET", "nothing")).status, (await c.call("GET", "nothing")).body.error.code], [404, "not_found"]);
});
test("the desktop door opens only for the shell's token", async (t) => {
  const c = testServer(t, { desktopToken: "shell-token" });
  assert.equal((await c.call("GET", "/desktop?token=guess")).status, 403);
  assert.equal((await c.call("GET", "/desktop?token=shell-token")).status, 302);
  assert.equal((await c.call("GET", "session")).body.user.role, "admin");
  assert.equal((await testServer(t).call("GET", "/desktop?token=")).status, 403);
});
test("an upgrade under a running server: pages come from the new build, assets of the old one are gone", async (t) => {
  const webRoot = tempDir(t);
  mkdirSync(join(webRoot, "assets"));
  const build = (n: number) => {
    writeFileSync(join(webRoot, "index.html"), `<script src="/assets/index-${n}.js"></script>`);
    writeFileSync(join(webRoot, "assets", `index-${n}.js`), "");
  };
  build(1);
  const c = testServer(t, { webRoot });
  assert.match((await c.call("GET", "/alerts")).body, /index-1/);
  rmSync(join(webRoot, "assets", "index-1.js"));
  build(2);
  assert.match((await c.call("GET", "/alerts")).body, /index-2/);
  assert.deepEqual([(await c.call("GET", "/assets/index-2.js")).status, (await c.call("GET", "/assets/index-1.js")).status], [200, 404]);
});
