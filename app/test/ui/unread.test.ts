// A repository that answers but whose figures cannot be read: no page may say that all is well.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectionInfo, RepositoryStatus, TaskInfo } from "../../shared/domain.ts";
import { newApp, notBuilt } from "../support/browser.ts";

const connection: ConnectionInfo = { id: "00000000-0000-4000-8000-000000000001", name: "Fleet", connectString: "db", username: "U", schema: null, readOnly: false, hasPassword: true, createdAt: "2026-01-01T00:00:00Z" };
const status: RepositoryStatus = {
  reachable: true, error: null, schema: "U", dbName: "DB", containerName: "PDB1", dbVersion: "19.27", dbNow: "2026-01-02T03:04:05", installed: true, suiteVersion: "27.1", deployMode: "repository", hasRepo: true, hasJobs: true, invalidObjects: 0,
  lastRun: { runId: "1", status: "OK", startedAt: "2026-01-02T01:00:00", endedAt: "2026-01-02T01:05:00", asOfDay: "2026-01-01" }, lastOkRun: { runId: "1", status: "OK", startedAt: "2026-01-02T01:00:00", endedAt: "2026-01-02T01:05:00", asOfDay: "2026-01-01" }, snapshotRunId: "1", latencyMs: 2, watchError: null,
};
const install: TaskInfo = {
  id: "00000000-0000-4000-8000-000000000002", connectionId: connection.id, kind: "setup.install", title: "Install or upgrade the suite", params: {}, state: "running", trigger: "manual", scheduleId: null, actor: "admin",
  createdAt: "2026-01-02T03:00:00Z", startedAt: "2026-01-02T03:00:00Z", endedAt: null, error: null, progress: null, expectedSec: null, artifacts: [],
};

test("figures that cannot be read are never reported as good news", { skip: notBuilt }, async (t) => {
  const { page, url } = await newApp(t);
  let reads = false;
  let installing = false;
  let repository = status;
  await page.route("**/api/v1/connections", (r) => r.fulfill({ json: [connection] }));
  await page.route("**/api/v1/connections/*/status", (r) => r.fulfill({ json: repository }));
  await page.route("**/api/v1/connections/*/data/**", (r) => (reads ? r.fulfill({ json: [] }) : r.fulfill({ status: 502, json: { error: { code: "database", message: "ORA-00942: table or view does not exist" } } })));
  await page.route("**/api/v1/connections/*/jobs", (r) => (reads ? r.fulfill({ json: [] }) : r.fulfill({ status: 502, json: { error: { code: "database", message: "ORA-00942: table or view does not exist" } } })));
  await page.route("**/api/v1/connections/*/job-runs?**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/tasks?**", (r) => r.fulfill({ json: installing && r.request().url().includes("setup.install") ? [install] : [] }));
  // Every reconnect of the event stream makes the app read again.
  await page.route("**/api/v1/events", (r) => r.fulfill({ contentType: "text/event-stream", body: 'retry: 300\ndata: {"type":"hello"}\n\n' }));

  const unread = page.getByRole("heading", { name: "This page could not be read" });
  for (const path of ["/", "/runway", "/alerts", "/tablespaces", "/workload", "/anomalies", "/memory", "/models", "/targets", "/configuration"]) {
    await page.goto(url + path);
    await unread.waitFor();
    assert.doesNotMatch(await page.locator("main").innerText(), /nothing|no (critical|warning|alert)/i, path);
  }

  await page.goto(`${url}/runway`);
  await unread.waitFor();
  reads = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("heading", { name: "Nothing reaches its limit within a year" }).waitFor();

  reads = false;
  await page.getByText("These figures may be out of date").waitFor();
  assert.equal(await unread.count(), 0, "what was read stays on the screen");
  reads = true;
  await page.getByText("These figures may be out of date").waitFor({ state: "detached" });

  repository = { ...status, watchError: "ORA-00937: not a single-group group function" };
  await page.goto(`${url}/runway`);
  await page.getByText("New alerts are not delivered").waitFor();
  await page.getByRole("heading", { name: "Nothing reaches its limit within a year" }).waitFor();

  repository = { ...status, snapshotRunId: null };
  for (const path of ["/runway", "/tablespaces", "/workload", "/anomalies", "/memory"]) {
    await page.goto(url + path);
    await page.getByRole("heading", { name: "Waiting for the next refresh" }).waitFor();
  }
  await page.getByRole("link", { name: "Watch it in the control room" }).click();
  await page.getByRole("heading", { name: "No database is measured yet" }).waitFor();
  repository = { ...repository, lastOkRun: null, lastRun: null };
  await page.goto(`${url}/alerts`);
  await page.getByRole("heading", { name: "Nothing has been computed yet" }).waitFor();

  installing = true;
  await page.goto(`${url}/`);
  await page.getByRole("heading", { name: "Installing the suite" }).waitFor();
});

test("an alert is told once and opens the repository it is about", { skip: notBuilt }, async (t) => {
  const { page, url } = await newApp(t);
  const other = { ...connection, id: "00000000-0000-4000-8000-000000000009", name: "Second fleet" };
  await page.route("**/api/v1/connections", (r) => r.fulfill({ json: [connection, other] }));
  await page.route("**/api/v1/connections/*/status", (r) => r.fulfill({ json: status }));
  await page.route("**/api/v1/connections/*/data/**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/tasks?**", (r) => r.fulfill({ json: [] }));
  const alert = { type: "alert", connectionId: other.id, severity: "WARN", title: "9 warnings on CRMPRD", message: "IOPS, SESSIONS and 7 more", stateKeys: [] };
  await page.route("**/api/v1/events", (r) => r.fulfill({ contentType: "text/event-stream", body: `retry: 60000\ndata: ${JSON.stringify(alert)}\n\n` }));

  await page.goto(`${url}/models`);
  await page.getByRole("button", { name: "Fleet" }).waitFor();
  await page.getByText("9 warnings on CRMPRD").waitFor();
  await page.getByRole("button", { name: "Open alerts" }).click();
  await page.getByRole("heading", { name: "No warning is open" }).waitFor();
  await page.getByRole("button", { name: "Second fleet" }).waitFor();
});
