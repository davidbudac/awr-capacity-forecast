/**
 * Asks a running control center everything it can read from its repositories: every statement of the
 * server meets a real Oracle here, the unit tests have none.
 *
 *   node dev/live_check.ts <address> <api token> [connection name]
 */
import type { ConnectionInfo, RepositoryStatus } from "../shared/domain.ts";

const [base, token, only] = process.argv.slice(2);
if (!base || !token) throw new Error("usage: node dev/live_check.ts <address> <api token> [connection name]");

const AT_ONCE = 4;
type Check = { name: string; run(): Promise<string | null> };

async function read(path: string): Promise<Response> {
  const r = await fetch(new URL(path, base), { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`);
  return r;
}
const json = async <T>(path: string) => (await read(`/api/v1${path}`)).json() as Promise<T>;
const rows = async (path: string) => `${(await json<unknown[]>(path)).length} rows`;

const connections = (await json<ConnectionInfo[]>("/connections")).filter((c) => !only || c.name === only);
if (!connections.length) throw new Error(only ? `no connection is named ${only}` : "no connection");
const datasets = await json<{ name: string }[]>("/datasets");

const checks: Check[] = [];
for (const c of connections) {
  const at = `/connections/${c.id}`;
  const status = await json<RepositoryStatus>(`${at}/status?fresh=true`);
  checks.push({ name: `${c.name} status`, run: async () => {
    if (!status.reachable) throw new Error(status.error ?? "unreachable");
    if (status.watchError) throw new Error(status.watchError);
    return status.installed ? `suite ${status.suiteVersion}` : "not installed";
  } });
  if (!status.installed) continue;
  for (const d of datasets) checks.push({ name: `${c.name} ${d.name}`, run: () => rows(`${at}/data/${d.name}?limit=500`) });
  checks.push({ name: `${c.name} jobs`, run: () => rows(`${at}/jobs`) }, { name: `${c.name} job runs`, run: () => rows(`${at}/job-runs`) },
    { name: `${c.name} next runs`, run: async () => JSON.stringify(await json(`${at}/interval-preview?interval=${encodeURIComponent("FREQ=DAILY;BYHOUR=1")}`)).slice(0, 60) },
    { name: `${c.name} calendar`, run: async () => `${(await (await read(`/calendar.ics?connection=${c.id}`)).text()).split("BEGIN:VEVENT").length - 1} dates` },
    { name: `${c.name} metrics`, run: async () => {
      const lines = (await (await read("/metrics")).text()).split("\n").filter((l) => l.includes(`repository="${c.name}"`));
      for (const m of ["repository_up", "repository_watched"]) if (!lines.some((l) => l.startsWith(`awrcap_${m}{`) && l.endsWith(" 1"))) throw new Error(`${m} is not 1`);
      return `${lines.length} samples`;
    } });
}

let failed = 0;
const queue = checks[Symbol.iterator]();
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (const check of queue) {
    const t0 = performance.now();
    const [mark, text] = await check.run().then((v) => ["OK  ", v], (e: Error) => ["FAIL", e.message]);
    if (mark === "FAIL") failed++;
    console.log(`${mark} ${check.name.padEnd(48)} ${String(Math.round(performance.now() - t0)).padStart(6)} ms  ${text}`);
  }
}));
console.log(failed ? `${failed} of ${checks.length} failed` : `all ${checks.length} passed`);
process.exitCode = failed ? 1 : 0;
