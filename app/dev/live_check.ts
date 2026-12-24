/**
 * Asks a running control center everything it can read from its repositories: every statement of the
 * server meets a real Oracle here, the unit tests have none. With --writes it also changes the named
 * repository, one thing at a time, and puts each back; that needs an operator's token.
 *
 *   node dev/live_check.ts <address> <api token> [connection name] [--writes]
 */
import type { ConnectionInfo, JobInfo, RepositoryStatus } from "../shared/domain.ts";
import type { Rows } from "../shared/rows.ts";

const writes = process.argv.includes("--writes");
const [base, token, only] = process.argv.slice(2).filter((a) => a !== "--writes");
if (!base || !token || (writes && !only)) throw new Error("usage: node dev/live_check.ts <address> <api token> [connection name] [--writes, needs the name]");

const AT_ONCE = 4;
type Check = { name: string; run(): Promise<string | null> };

async function read(path: string, method = "GET", body?: unknown): Promise<Response> {
  const r = await fetch(new URL(path, base), { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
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

/** Changes one thing, reads it back, undoes it, reads that back. */
async function roundTrips(c: ConnectionInfo): Promise<Check[]> {
  const at = `/connections/${c.id}`;
  const send = (method: string, path: string, body?: unknown) => read(`/api/v1${at}${path}`, method, body);
  const list = <N extends keyof Rows>(name: N) => json<Rows[N][]>(`${at}/data/${name}`);
  const job = async (name: string) => (await json<JobInfo[]>(`${at}/jobs`)).find((j) => j.jobName === name)!;
  const trip = (name: string, change: () => Promise<unknown>, undo: () => Promise<unknown>, see: () => Promise<unknown>): Check => ({
    name: `${c.name} change ${name}`,
    async run() {
      const before = JSON.stringify(await see());
      await change();
      const during = JSON.stringify(await see());
      await undo();
      const after = JSON.stringify(await see());
      if (during === before) throw new Error(`nothing changed: ${before}`);
      if (after !== before) throw new Error(`not put back: ${before} became ${after}`);
      return `${before} to ${during} and back`.slice(0, 120);
    },
  });
  const PROBE = "LIVE_CHECK_TS";
  const knob = async () => (await list("config")).find((k) => k.cfg_name === "dtf_warn")!.cfg_value!;
  const [warn, { enabled }] = await Promise.all([knob(), job("CAP_NIGHTLY_JOB")]);
  const nightly = (on: boolean) => send("POST", `/jobs/CAP_NIGHTLY_JOB/${on ? "enable" : "disable"}`);
  return [
    trip("knob", () => send("PATCH", "/config", { values: { dtf_warn: warn + 1 } }), () => send("PATCH", "/config", { values: { dtf_warn: warn } }), knob),
    trip("override", () => send("PUT", "/overrides", { tablespace_name: PROBE, limit_bytes: 2 ** 40, dtf_warn: 60 }), () => send("DELETE", `/overrides?dbid=0&con_dbid=0&tablespace_name=${PROBE}`),
      async () => (await list("overrides")).filter((o) => o.tablespace_name === PROBE).map((o) => o.limit_bytes)),
    trip("family rule", () => send("PUT", "/family-rules", { name_regex: `^${PROBE}$`, family_name: PROBE }), () => send("DELETE", `/family-rules?dbid=0&con_dbid=0&name_regex=${encodeURIComponent(`^${PROBE}$`)}`),
      async () => (await list("family_rules")).filter((f) => f.family_name === PROBE).length),
    trip("disk", () => send("PUT", "/disks", { dbid: 1, disk_name: PROBE, free_gb: 100 }), () => send("DELETE", "/disks/1"), async () => (await list("disk_overrides")).filter((d) => d.dbid === 1).map((d) => d.free_gb)),
    trip("job switch", () => nightly(!enabled), () => nightly(enabled), async () => (await job("CAP_NIGHTLY_JOB")).enabled),
    { name: `${c.name} change job time`, async run() {
      const { repeatInterval: interval } = await job("CAP_NIGHTLY_JOB");
      await send("PUT", "/jobs/CAP_NIGHTLY_JOB/interval", { interval: "FREQ=DAILY;BYHOUR=3;BYMINUTE=30;BYSECOND=0" });
      const during = (await job("CAP_NIGHTLY_JOB")).repeatInterval;
      await send("PUT", "/jobs/CAP_NIGHTLY_JOB/interval", { interval });
      if (!during?.includes("BYHOUR=3") || (await job("CAP_NIGHTLY_JOB")).repeatInterval !== interval) throw new Error(`${interval}, ${during}`);
      return `${interval} to ${during} and back`;
    } },
    { name: `${c.name} change acknowledgement`, async run() {
      const open = (await list("alert_states")).find((a) => a.state === "OPEN" && a.acked_at === null);
      if (!open) return "no open alert to try it on";
      const acked = async () => (await list("alert_states")).find((a) => a.state_key === open.state_key)?.acked_at;
      await send("POST", "/alerts/ack", { keys: [open.state_key], days: 1, note: "live check" });
      const during = await acked();
      await send("POST", "/alerts/unack", { keys: [open.state_key] });
      if (!during || (await acked()) !== null) throw new Error(`${open.state_key}: ${during}, then ${await acked()}`);
      return open.state_key;
    } },
    { name: `${c.name} change targets`, async run() {
      const names = (await list("registry")).map((r) => ({ name: r.target_name, enabled: r.enabled }));
      for (const r of names) {
        await read(`/api/v1${at}/targets/${r.name}/ping`, "POST", {});
        await send("PATCH", `/targets/${r.name}`, { enabled: r.enabled !== "Y" });
        const during = (await list("registry")).find((x) => x.target_name === r.name)?.enabled;
        await send("PATCH", `/targets/${r.name}`, { enabled: r.enabled === "Y" });
        if (during === r.enabled) throw new Error(`${r.name} stayed ${during}`);
      }
      return `${names.length} answered, paused and resumed`;
    } },
  ];
}
if (writes) for (const c of connections) checks.push(...(await roundTrips(c)));

let failed = 0;
const queue = checks[Symbol.iterator]();
await Promise.all(Array.from({ length: writes ? 1 : AT_ONCE }, async () => {
  for (const check of queue) {
    const t0 = performance.now();
    const [mark, text] = await check.run().then((v) => ["OK  ", v], (e: Error) => ["FAIL", e.message]);
    if (mark === "FAIL") failed++;
    console.log(`${mark} ${check.name.padEnd(48)} ${String(Math.round(performance.now() - t0)).padStart(6)} ms  ${text}`);
  }
}));
console.log(failed ? `${failed} of ${checks.length} failed` : `all ${checks.length} passed`);
process.exitCode = failed ? 1 : 0;
