// The control room over a small repository made up here: what runs lights up, and the switches on the lines work.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectionInfo, JobInfo, RepositoryStatus, TaskInfo } from "../../shared/domain.ts";
import { newApp, notBuilt } from "../support/browser.ts";

const db = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 19);
const MIN = 60_000;
const connection: ConnectionInfo = { id: "00000000-0000-4000-8000-000000000001", name: "Fleet", connectString: "db", username: "U", schema: null, readOnly: false, hasPassword: true, createdAt: "2026-01-01T00:00:00Z" };

test("the board shows what runs and its switches reach the repository", { skip: notBuilt }, async (t) => {
  const { page, url, faults } = await newApp(t);
  const on: Record<string, boolean> = { CRMPRD: true, DWHPRD: true };
  const jobs = new Map<string, JobInfo>(["CAP_COLLECT_JOB", "CAP_NIGHTLY_JOB"].map((jobName, i) => [jobName, {
    jobName, enabled: true, state: "SCHEDULED", repeatInterval: i ? "FREQ=DAILY;BYHOUR=1;BYMINUTE=0;BYSECOND=0" : "FREQ=HOURLY;BYMINUTE=5;BYSECOND=0", nextRunAt: db((i + 1) * 40 * MIN), lastStartAt: null, lastDurationSec: null,
    maxRunSec: null, runCount: 3, failureCount: 0, comments: null, running: null,
  }]));
  let tasks: TaskInfo[] = [];
  const asked: string[] = [];
  const done = { runId: "1", status: "OK", startedAt: db(-90 * MIN), endedAt: db(-80 * MIN), asOfDay: "2026-01-01" } as const;
  const status = (): RepositoryStatus => ({
    reachable: true, error: null, schema: "U", dbName: "DB", containerName: "PDB1", dbVersion: "19.27", dbNow: db(0), installed: true, suiteVersion: "27.1", deployMode: "repository", hasRepo: true, hasJobs: true, invalidObjects: 0,
    lastRun: done, lastOkRun: done, snapshotRunId: "1", latencyMs: 2, watchError: null,
  });
  const targets = () => Object.entries(on).map(([target_name, enabled], i) => ({ target_name, dbid: i + 1, db_name: target_name, host_name: "db.example.com", enabled: enabled ? "Y" : "N", newest_snap: db(-20 * MIN), is_stale: "N", last_ok_at: db(-15 * MIN), last_error: null, last_error_at: null, n_gaps: 0, collect_state: enabled ? "OK" : "DISABLED" }));
  await page.route("**/api/v1/connections", (r) => r.fulfill({ json: [connection] }));
  await page.route("**/api/v1/connections/*/status", (r) => r.fulfill({ json: status() }));
  await page.route("**/api/v1/connections/*/data/**", (r) => r.fulfill({ json: r.request().url().includes("/data/targets") ? targets() : [] }));
  await page.route("**/api/v1/connections/*/jobs", (r) => r.fulfill({ json: [...jobs.values()] }));
  await page.route("**/api/v1/connections/*/job-runs?**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/connections/*/interval-preview?**", (r) => r.fulfill({ json: [db(40 * MIN)] }));
  await page.route("**/api/v1/connections/*/targets/*", (r) => {
    const name = r.request().url().split("/").at(-1)!;
    on[name] = r.request().postDataJSON().enabled;
    asked.push(`${name} ${on[name]}`);
    return r.fulfill({ json: {} });
  });
  await page.route("**/api/v1/connections/*/jobs/*/*", (r) => {
    const [job, verb] = r.request().url().split("/").slice(-2) as [string, string];
    jobs.set(job, { ...jobs.get(job)!, enabled: verb === "enable", nextRunAt: verb === "enable" ? db(MIN) : null });
    asked.push(`${job} ${verb}`);
    return r.fulfill({ json: {} });
  });
  await page.route("**/api/v1/tasks?**", (r) => r.fulfill({ json: r.request().url().includes("kind=") ? [] : tasks }));
  await page.route("**/api/v1/tasks/*/log**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/tasks", (r) => {
    const { kind, params } = r.request().postDataJSON();
    const task: TaskInfo = { id: "00000000-0000-4000-8000-000000000002", connectionId: connection.id, kind, title: "Refresh", params, state: "running", trigger: "manual", scheduleId: null, actor: "admin", createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), endedAt: null, error: null, progress: null, expectedSec: 300, artifacts: [] };
    tasks = [task];
    asked.push(`start ${kind}`);
    return r.fulfill({ status: 201, json: task });
  });
  await page.route("**/api/v1/tasks/*/cancel", (r) => { tasks = []; asked.push("cancel"); return r.fulfill({ json: {} }); });

  const board = page.getByRole("region", { name: "What runs where" });
  const title = (name: string | RegExp) => page.getByRole("heading", { level: 1, name }).waitFor();
  for (const [width, plate] of [[1440, "wide"], [390, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${url}/`);
    await title("All quiet");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, plate);
    asked.length = 0;

    const line = board.getByRole("switch", { name: "Collect DWHPRD" });
    await line.click();
    await board.getByRole("button", { name: /^DWHPRD\s*Paused/ }).waitFor();
    assert.equal(await line.getAttribute("aria-checked"), "false");
    await line.click();
    await board.getByRole("button", { name: /^DWHPRD\s*Data from \d+ min ago/ }).waitFor();

    const nightly = board.getByRole("switch", { name: "Nightly run by itself" });
    await nightly.click();
    await board.getByRole("button", { name: /Switched off/ }).waitFor();
    await nightly.click();
    await board.getByRole("button", { name: /Switched off/ }).waitFor({ state: "detached" });

    await board.getByRole("button", { name: "Run now: Refresh" }).click();
    await title("Refreshing");
    await board.locator(".node.live").waitFor();
    await board.getByRole("button", { name: "Stop: Refresh" }).click();
    await title("All quiet");
    assert.deepEqual(asked, ["DWHPRD false", "DWHPRD true", "CAP_NIGHTLY_JOB disable", "CAP_NIGHTLY_JOB enable", "start op.refresh", "cancel"], plate);
  }
  assert.deepEqual(faults, []);
});
