import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AlertRuleInfo } from "../../shared/domain.ts";
import { channelTypes, parseChannelConfig } from "../../server/notify/channels.ts";
import { Dispatcher, matchRule } from "../../server/notify/dispatcher.ts";
import { alertTitle, interruption, mailHtml, plainText, worst, type AlertItem, type Message } from "../../server/notify/message.ts";
import { startSink } from "../support/sink.ts";
import { signedIn, tempDir } from "../support/server.ts";

const item = (over: Partial<AlertItem> = {}): AlertItem => ({
  eventId: "20261224000100001", event: "NEW", severity: "CRIT", prevSeverity: null, target: "ECOMPRD", database: "ECOMPRD/SHOP_PDB", kind: "TBSPC_FULL", series: "AUDIT_TRAIL",
  stateKey: "TBSPC_FULL|1|2|AUDIT_TRAIL|-", message: "Tablespace AUDIT_TRAIL <full> in 17 days & counting", at: "2026-12-24T01:12:00", ...over,
});
const alerts = (...items: AlertItem[]): Message => ({ about: "alerts", title: alertTitle(items), link: "https://awr.example.com/alerts", connectionId: "c1", repository: "Production", alerts: items });
const send = (type: Parameters<typeof parseChannelConfig>[0], config: unknown, m: Message) => channelTypes.get(type)!.send(parseChannelConfig(type, config), m);

test("a title counts by severity and names at most three databases", () => {
  assert.equal(alertTitle([item(), item({ severity: "WARN", target: "CRMPRD" }), item({ event: "RESOLVED", severity: "WARN" })]), "1 critical, 1 warning, 1 resolved on CRMPRD, ECOMPRD");
  assert.equal(alertTitle([item({ severity: "WARN" }), item({ severity: "WARN" })]).split(" on ")[0], "2 warnings");
  assert.match(alertTitle(["A", "B", "C", "D"].map((target) => item({ target }))), /on 4 databases$/);
});
test("a resolved alert is not loud", () => {
  assert.equal(worst(alerts(item({ event: "RESOLVED" }))), null);
  assert.equal(worst(alerts(item({ event: "RESOLVED" }), item({ severity: "WARN" }))), "WARN");
});
test("mail escapes what the database wrote, text does not", () => {
  const m = alerts(item());
  assert.ok(mailHtml(m).includes("AUDIT_TRAIL &lt;full&gt; in 17 days &amp; counting"));
  assert.ok(plainText(m).includes("AUDIT_TRAIL <full> in 17 days & counting"));
});

const rule = (over: Partial<AlertRuleInfo> = {}): AlertRuleInfo => ({ id: "r", name: "r", enabled: true, connectionId: null, minSeverity: "WARN", events: ["NEW", "ESCALATED", "RESOLVED"], kinds: [], targets: [], includeAcked: false, channelIds: ["c"], createdAt: "", ...over });
test("which alerts a rule sends", () => {
  const cases: [string, Partial<AlertRuleInfo>, Partial<AlertItem>, boolean, boolean][] = [
    ["a critical one", {}, {}, false, true],
    ["not below its severity", { minSeverity: "CRIT" }, { severity: "WARN" }, false, false],
    ["an eased one by what it was", { minSeverity: "CRIT" }, { event: "RESOLVED", severity: "WARN", prevSeverity: "CRIT" }, false, true],
    ["not an event it leaves out", { events: ["NEW"] }, { event: "RESOLVED" }, false, false],
    ["its databases, in any case", { targets: ["ecomprd"] }, {}, false, true],
    ["not other databases", { targets: ["CRMPRD"] }, {}, false, false],
    ["not other kinds", { kinds: ["DISK_FULL"] }, {}, false, false],
    ["not acknowledged ones", {}, {}, true, false],
    ["acknowledged ones when asked", { includeAcked: true }, {}, true, true],
    ["nothing while off", { enabled: false }, {}, false, false],
    ["nothing of another repository", { connectionId: "x" }, {}, false, false],
  ];
  for (const [what, r, a, acked, want] of cases) assert.equal(matchRule(rule(r), "here", item(a), acked), want, what);
});

test("every HTTP channel sends its own shape", async (t) => {
  const sink = await startSink();
  t.after(() => sink.close());
  const body = (i: number) => JSON.parse(sink.requests[i]!.body) as any;
  const m = alerts(item(), item({ event: "RESOLVED", stateKey: "gone", series: "UNDO" }));

  await send("slack", { url: `${sink.httpUrl}/slack` }, m);
  assert.equal(body(0).attachments[0].color, "#c4262e");
  assert.ok(JSON.stringify(body(0)).includes("&lt;full&gt;"));

  await send("teams", { url: `${sink.httpUrl}/teams` }, m);
  assert.equal(body(1).attachments[0].contentType, "application/vnd.microsoft.card.adaptive");

  await send("pagerduty", { routingKey: "0123456789", url: `${sink.httpUrl}/pd` }, m);
  assert.deepEqual([body(2), body(3)].map((b) => b.event_action).sort(), ["resolve", "trigger"]);

  await send("webhook", { url: `${sink.httpUrl}/hook`, secret: "s3cret-key" }, m);
  const hook = sink.requests[4]!;
  const signed = `${hook.headers["x-awrcap-timestamp"]}.${hook.body}`;
  assert.equal(hook.headers["x-awrcap-signature"], `sha256=${createHmac("sha256", "s3cret-key").update(signed).digest("hex")}`);
});

test("an answer that is not a 2xx fails, a redirect too", async (t) => {
  const sink = await startSink();
  t.after(() => sink.close());
  for (const status of [500, 302, 404]) {
    sink.answers.push(status);
    await assert.rejects(send("slack", { url: sink.httpUrl }, alerts(item())), new RegExp(`answered ${status}`));
  }
  await assert.rejects(send("slack", { url: "http://127.0.0.1:1/" }, alerts(item())), /no connection to 127\.0\.0\.1:1/);
});

test("a mail carries the report as an attachment", async (t) => {
  const sink = await startSink();
  t.after(() => sink.close());
  const path = join(tempDir(t), "brief.html");
  writeFileSync(path, "<h1>Runway</h1>");
  const files = [{ id: "a", taskId: "t", name: "brief.html", mime: "text/html", bytes: 15, createdAt: "", path }];
  await send("email", { to: ["dba@example.com"], from: "awrcap@example.com", host: "127.0.0.1", port: sink.smtpPort, security: "none" }, { about: "report", ok: true, title: "Monday briefing", link: null, repository: "Production", detail: "Runway briefing finished.", files });
  assert.deepEqual(sink.mails[0]!.to, ["dba@example.com"]);
  assert.match(sink.mails[0]!.raw, /filename=brief\.html/);
});

test("a folder gets each file and never a path outside it", async (t) => {
  const dir = tempDir(t);
  const drop = join(dir, "drop");
  mkdirSync(drop);
  const path = join(dir, "source");
  writeFileSync(path, "x");
  await send("folder", { path: drop }, { about: "report", ok: true, title: "CSV", link: null, repository: "Production", detail: "", files: [{ id: "a", taskId: "t", name: "cap.csv", mime: "text/csv", bytes: 1, createdAt: "", path }] });
  assert.ok(readdirSync(drop, { recursive: true }).some((f) => String(f).endsWith("cap.csv")));
  assert.equal(readFileSync(path, "utf8"), "x");
});

test("PagerDuty: one incident per alert and repository, whatever the length of its key", async (t) => {
  const sink = await startSink();
  t.after(() => sink.close());
  const long = `SERIES_ANOM|1|2|${"X".repeat(300)}`;
  const key = async (m: Message) => {
    await send("pagerduty", { routingKey: "0123456789", url: sink.httpUrl }, m);
    return JSON.parse(sink.requests.at(-1)!.body).dedup_key as string;
  };
  const opened = await key(alerts(item({ stateKey: `${long}|A` })));
  assert.ok(opened.length <= 255);
  assert.equal(await key(alerts(item({ stateKey: `${long}|A`, event: "RESOLVED" }))), opened);
  assert.notEqual(await key(alerts(item({ stateKey: `${long}|B` }))), opened);
  assert.notEqual(await key({ ...alerts(item({ stateKey: `${long}|A` })), connectionId: "c2" } as Message), opened);
});

/** A server with one Slack channel, and a dispatcher that does not wait minutes between its tries. */
async function outbox(t: TestContext, retryMs = [1]) {
  const sink = await startSink();
  t.after(() => sink.close());
  const { services: { store } } = await signedIn(t);
  const channel = (name: string, path: string) => store.saveChannel(null, { name, type: "slack", enabled: true, config: { url: `${sink.httpUrl}${path}` } });
  const dispatcher = () => {
    const d = new Dispatcher(store, null, retryMs);
    t.after(() => d.stop());
    return d;
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok());
  };
  const outcomes = () => store.deliveries(20).map((d) => d.outcome).reverse();
  return { sink, store, channel, dispatcher, until, outcomes };
}

test("a failed delivery is tried until it arrives, and the history says so once each way", async (t) => {
  const { sink, store, channel, dispatcher, until, outcomes } = await outbox(t);
  const ops = channel("Ops", "/ops");
  const d = dispatcher();
  sink.answers.push(503, 503, 503, 200);
  d.queue([ops], alerts(item()), "rule", "night");
  assert.equal(store.waiting(ops), 1);
  d.start();
  await until(() => store.waiting(ops) === 0);
  assert.equal(sink.requests.length, 4);
  assert.deepEqual(outcomes(), ["retrying", "delivered"]);
  assert.equal(store.channel(ops)!.lastError, null);
});
test("a message the channel refuses is not sent again and does not hold up the next", async (t) => {
  const { sink, store, channel, dispatcher, until, outcomes } = await outbox(t, [60_000]);
  const ops = channel("Ops", "/ops");
  const d = dispatcher();
  sink.answers.push(400, 200);
  d.queue([ops], alerts(item()), "rule", "night");
  d.queue([ops], alerts(item({ event: "RESOLVED" })), "rule", "night");
  d.start();
  await until(() => store.waiting(ops) === 0);
  assert.deepEqual(outcomes(), ["failed", "delivered"]);
  assert.match(store.deliveries(20).at(-1)!.error!, /answered 400/);
});
test("a restart sends what is left, in order, and nothing twice", async (t) => {
  const { sink, store, channel, dispatcher, until } = await outbox(t);
  const [up, down] = [channel("Up", "/up"), channel("Down", "/down")];
  const first = dispatcher();
  store.saveAlertRule(null, { name: "all", enabled: true, connectionId: null, minSeverity: "INFO", events: ["NEW", "RESOLVED"], kinds: [], targets: [], includeAcked: false, channelIds: [up, down] });
  store.saveChannel(down, { name: "Down", type: "slack", enabled: true, config: { url: "http://127.0.0.1:1/" } });
  const repository = { id: "c1", name: "Production" };
  first.queueAlerts(repository, [{ item: item(), acked: false }]);
  first.start();
  await until(() => store.waiting(up) === 0);
  await first.stop();
  first.queueAlerts(repository, [{ item: item({ event: "RESOLVED" }), acked: false }]);
  assert.deepEqual([store.waiting(up), store.waiting(down)], [1, 2]);

  store.saveChannel(down, { name: "Down", type: "slack", enabled: true, config: { url: `${sink.httpUrl}/down` } });
  store.dueNow(down);
  dispatcher().start();
  await until(() => store.waiting(up) + store.waiting(down) === 0);
  const got = (path: string) => sink.requests.filter((r) => r.path === path).map((r) => /RESOLVED|resolved/.test(r.body) ? "resolved" : "new");
  assert.deepEqual([got("/up"), got("/down")], [["new", "resolved"], ["new", "resolved"]]);
});
test("a channel that is switched off gets nothing, also not later", async (t) => {
  const { store, channel, dispatcher, until, outcomes } = await outbox(t);
  const ops = channel("Ops", "/ops");
  const d = dispatcher();
  d.queue([ops], alerts(item()), "rule", "night");
  store.saveChannel(ops, { ...store.channel(ops)!, enabled: false });
  d.queue([ops], alerts(item()), "rule", "night");
  assert.equal(store.waiting(ops), 1);
  d.start();
  await until(() => store.waiting(ops) === 0);
  assert.deepEqual(outcomes(), []);
});

test("a refresh interrupts once, whatever it raised, and not for good news", () => {
  assert.equal(interruption([item({ event: "RESOLVED" }), item({ event: "DEESCALATED" }), item({ severity: "INFO" })]), null);
  assert.deepEqual([interruption([item({ message: "full in 12 days" }), item({ event: "RESOLVED" })])].map((i) => [i!.title, i!.message]), [[`${item().target}: ${item().series}`, "full in 12 days"]]);
  const many = interruption(["E", "D", "C", "B", "A"].map((series) => item({ series, severity: series === "E" ? "CRIT" : "WARN" })))!;
  assert.deepEqual([many.severity, many.title, many.message, many.stateKeys.length], ["CRIT", `1 critical, 4 warnings on ${item().target}`, "E, A, B and 2 more", 5]);
});
