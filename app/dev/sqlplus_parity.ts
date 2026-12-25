// The program behind app/dev/sqlplus_parity.sh; run it through that script.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import oracledb from "oracledb";
import { OracleDatabase } from "../server/sqlplus/oracle-database.ts";
import { runOn } from "../server/sqlplus/run.ts";
import { recording, type Tape } from "../test/unit/sqlplus/tape.ts";

const ROOT = join(import.meta.dirname, "../..");
const FIXTURES = "app/test/unit/sqlplus";
const SHIPPED = ["report", "elk/export_capacity.sql", "doctor.sql", FIXTURES];
const CLOCK_SLACK = 90_000;
/** A small PGA target makes the live views spill for minutes. Both sides get the same, in their own session only. */
const ROOMY = "ALTER SESSION SET workarea_size_policy = MANUAL hash_area_size = 67108864 sort_area_size = 67108864";

interface Scope {
  dbid: string;
  target: string;
  tablespace: string;
}

interface Case {
  name: string;
  script: string;
  args: (scope: Scope) => string[];
  /** Reads the views live: about 1 GB of PGA, so these run one at a time and one side after the other. */
  live?: boolean;
  /** Directory the script's includes start from, below the repository root. */
  root?: string;
}

const CASES: readonly Case[] = [
  { name: "text", script: "report/report.sql", args: () => ["-", "-", "-", "-", "-", "SNAPSHOT"] },
  { name: "text-target", script: "report/report.sql", args: (s) => ["3", "60", "Y", s.target, "-", "SNAPSHOT"] },
  { name: "text-unknown", script: "report/report.sql", args: () => ["-", "-", "-", "NO_SUCH_TARGET", "-", "SNAPSHOT"] },
  { name: "html", script: "report/report_html.sql", args: () => ["-", "-", "-", "-", "-", "SNAPSHOT"] },
  { name: "html-dbid", script: "report/report_html.sql", args: (s) => ["25", "60", "Y", s.dbid, "-", "SNAPSHOT"] },
  { name: "brief", script: "report/report_brief.sql", args: () => ["-", "-", "-", "-", "-", "SNAPSHOT"] },
  { name: "csv", script: "report/report_csv.sql", args: () => ["-", "-", "SNAPSHOT"] },
  { name: "csv-target", script: "report/report_csv.sql", args: (s) => [s.target, "-", "SNAPSHOT"] },
  { name: "events", script: "report/alert_events.sql", args: () => ["0", "-", "INFO"] },
  { name: "events-default", script: "report/alert_events.sql", args: () => [] },
  { name: "drill-tbspc", script: "report/drill_tbspc.sql", args: (s) => [s.tablespace], live: true },
  { name: "drill-cpu", script: "report/drill_cpu.sql", args: () => [], live: true },
  { name: "drill-mem", script: "report/drill_mem.sql", args: (s) => [s.dbid], live: true },
  { name: "elk", script: "elk/export_capacity.sql", args: () => [], live: true },
  { name: "doctor", script: "doctor.sql", args: () => [], live: true },
  { name: "text-live", script: "report/report.sql", args: (s) => ["-", "-", "-", s.dbid], live: true },
];

const fixtures = (): Case[] =>
  readdirSync(join(ROOT, FIXTURES), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({ name, script: "script.sql", args: () => [], root: `${FIXTURES}/${name}` }));

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: "string", default: "" },
    keep: { type: "string" },
    list: { type: "boolean" },
    fixtures: { type: "boolean", default: false },
  },
});
if (options.list) {
  for (const each of CASES) console.log(`${each.name.padEnd(16)}${each.script}${each.live ? "  (live)" : ""}`);
  process.exit(0);
}
const schema = positionals[0]?.toUpperCase() ?? "";
if (!/^[A-Z][A-Z0-9_$#]*$/.test(schema)) {
  console.error("usage: app/dev/sqlplus_parity.sh <SCHEMA> [--only REGEX] [--keep DIR] [--fixtures] [--list]");
  process.exit(2);
}

function setting(variable: string, key: string): string {
  const value = process.env[variable] ?? new RegExp(`^${key}="?(.*?)"?$`, "m").exec(labFile())?.[1];
  if (value) return value;
  console.error(`set ${variable}, or ${key} in app/.env.lab`);
  process.exit(2);
}

function labFile(): string {
  try {
    return readFileSync(join(ROOT, "app/.env.lab"), "utf8");
  } catch {
    return "";
  }
}

const password = setting("AWRCAP_PARITY_PASSWORD", "CC_OWNER_PW");
const connectString = setting("AWRCAP_PARITY_CONNECT", "CC_CONNECT");
const service = connectString.slice(connectString.lastIndexOf("/") + 1);
const ssh = process.env["TEST_SSH"]!.split(" ");

const connect = () => oracledb.getConnection({ user: schema, password, connectString });

function run(command: string[], input: string | Buffer | null, stdout?: (chunk: Buffer) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0]!, command.slice(1), { stdio: [input === null ? "ignore" : "pipe", "pipe", "inherit"], cwd: ROOT });
    child.stdout!.on("data", stdout ?? (() => {}));
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
    child.stdin?.end(input);
  });
}

/** Unpacks a tar stream of a remote command into `directory`. */
async function remoteTar(script: string, directory: string): Promise<void> {
  mkdirSync(directory, { recursive: true });
  const tar = spawn("tar", ["xf", "-", "-C", directory], { stdio: ["pipe", "inherit", "inherit"] });
  const unpacked = new Promise((resolve) => tar.on("close", resolve));
  const code = await run([...ssh, "bash -s"], script, (chunk) => tar.stdin.write(chunk));
  tar.stdin.end();
  await unpacked;
  if (code !== 0) throw new Error(`the remote command ended with status ${code}`);
}

async function shipScripts(): Promise<string> {
  const chunks: Buffer[] = [];
  await run(["tar", "cf", "-", ...SHIPPED], null, (chunk) => chunks.push(chunk));
  let directory = "";
  await run([...ssh, "d=$(mktemp -d) && tar xf - -C $d && echo $d"], Buffer.concat(chunks), (chunk) => {
    directory += chunk.toString();
  });
  if (!/^\/[\w./-]+$/.test(directory.trim())) throw new Error("could not copy the scripts to the database host");
  return directory.trim();
}

/** Real sqlplus: a private copy of the scripts, so its spool files are its own. */
async function runReal(remote: string, each: Case, args: string[], directory: string): Promise<void> {
  const quoted = args.map((arg) => `"${arg}"`).join(" ");
  await remoteTar(
    `. ~/.bash_profile >/dev/null 2>&1; ${process.env["TEST_ORAENV"]}
d=$(mktemp -d); mkdir $d/tree $d/out; cp -r ${remote}/${each.root ?? "."}/. $d/tree; cd $d/tree
find . -type f | sort > $d/before
sqlplus -S -L /nolog > $d/out/stdout 2>&1 <<'SQL'
CONNECT ${schema}/"${password}"@//localhost:1521/${service}
${each.live ? `SET FEEDBACK OFF\n${ROOMY};\nSET FEEDBACK 6` : ""}
@${each.script} ${quoted}
SQL
echo $? > $d/out/status
find . -type f | sort | comm -13 $d/before - | tar cf $d/spool.tar -T -
tar xf $d/spool.tar -C $d/out; tar cf - -C $d/out .
cd; rm -rf $d
`,
    directory,
  );
}

async function runEngine(each: Case, args: string[], directory: string): Promise<void> {
  mkdirSync(directory, { recursive: true });
  const connection = await connect();
  let terminal = "";
  const tape: Tape = [];
  try {
    if (each.live) await connection.execute(ROOMY);
    const database = new OracleDatabase(connection);
    const result = await runOn(each.root ? recording(database, tape) : database, {
      root: join(ROOT, each.root ?? "."),
      script: each.script,
      args,
      outDir: directory,
      onOutput: (chunk) => (terminal += chunk),
    });
    writeFileSync(join(directory, "status"), `${result.exitCode}\n`);
  } finally {
    writeFileSync(join(directory, "stdout"), terminal);
    if (each.root) writeFileSync(join(ROOT, each.root, "tape.json"), `${JSON.stringify(tape, null, 1)}\n`);
    await connection.close();
  }
}

interface Moment {
  /** The database's clock, local and UTC, as milliseconds of its wall clock. */
  readonly clocks: number[];
  /** Changes when somebody collects, refreshes or acknowledges an alert. */
  readonly data: string;
}

async function now(withData: boolean): Promise<Moment> {
  const connection = await connect();
  try {
    const mask = "'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'";
    const clocks = await connection.execute<[string, string]>(
      `SELECT TO_CHAR(SYSDATE, ${mask}), TO_CHAR(SYS_EXTRACT_UTC(SYSTIMESTAMP), ${mask}) FROM dual`,
    );
    const data = withData
      ? await connection.execute(
          `SELECT (SELECT COUNT(*) || '/' || MAX(snap_id) FROM capv_snapshot),
                  (SELECT MAX(run_id) FROM cap_run WHERE status = 'OK'),
                  (SELECT COUNT(acked_at) || '/' || TO_CHAR(MAX(acked_at), 'YYYYMMDDHH24MISS') FROM cap_alert_state) FROM dual`,
        )
      : null;
    return { clocks: clocks.rows![0]!.map((text) => Date.parse(text)), data: JSON.stringify(data?.rows) };
  } finally {
    await connection.close();
  }
}

const STAMP = /(?<!\d)(\d{4})(-?)(\d\d)\2(\d\d)[ T_]?(\d\d)(:?)(\d\d)(?:\6(\d\d))?(?!\d)/g;
/** Elapsed: lines, the HTML report's seconds per block, the age doctor.sql gives a target's newest copy. */
const DURATION = /^Elapsed: \d\d:\d\d:\d\d\.\d\d$|"seconds":\{[^}]*\}|-?\d+\.\d h old\b/gm;

/** Masks clock readings that fall inside the run and the times a run measured of itself, nothing else that looks like a time. */
function maskClock(text: string, started: number[], ended: number[]): string {
  return text
    .replace(STAMP, (stamp, year, _dash, month, day, hour, _colon, minute, second = "00") => {
      const at = Date.UTC(year, month - 1, day, hour, minute, second);
      const during = started.some((from, clock) => at >= from - CLOCK_SLACK && at <= ended[clock]! + CLOCK_SLACK);
      return during ? stamp.replace(/\d/g, "#") : stamp;
    })
    .replace(DURATION, (times) => times.replace(/\d+/g, "#"));
}

/** Every file of one side by name, both masked. */
function readSide(directory: string, started: number[], ended: number[]): Map<string, string> {
  const names = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)));
  return new Map(
    names.map((name) => [
      maskClock(name, started, ended),
      maskClock(readFileSync(join(directory, name), "latin1"), started, ended),
    ]),
  );
}

interface Difference {
  file: string;
  lines: string[];
}

async function compare(real: Map<string, string>, engine: Map<string, string>, scratch: string): Promise<Difference[]> {
  const differences: Difference[] = [];
  for (const file of [...new Set([...real.keys(), ...engine.keys()])].sort()) {
    const [a, b] = [real.get(file), engine.get(file)];
    if (a === undefined || b === undefined) differences.push({ file, lines: [`only from ${a === undefined ? "the engine" : "sqlplus"}`] });
    else if (a !== b) {
      writeFileSync(join(scratch, "a"), a, "latin1");
      writeFileSync(join(scratch, "b"), b, "latin1");
      let diff = "";
      await run(["diff", join(scratch, "a"), join(scratch, "b")], null, (chunk) => (diff += chunk.toString("latin1")));
      differences.push({ file, lines: diff.split("\n").filter((line) => /^[<>\\]/.test(line)) });
    }
  }
  return differences;
}

const SHOWN_LINES = 6;

async function runCase(each: Case, scope: Scope, remote: string, work: string): Promise<boolean> {
  const args = each.args(scope);
  const [realDir, engineDir, scratch] = ["sqlplus", "engine", "diff"].map((side) => join(work, each.name, side));
  for (const side of [realDir, engineDir]) rmSync(side!, { recursive: true, force: true });
  mkdirSync(scratch!, { recursive: true });
  const started = await now(!each.root);
  const clock = performance.now();
  try {
    if (each.live) {
      await runReal(remote, each, args, realDir!);
      await runEngine(each, args, engineDir!);
    } else await Promise.all([runReal(remote, each, args, realDir!), runEngine(each, args, engineDir!)]);
  } catch (error) {
    console.log(`FAIL ${each.name.padEnd(16)}${(error as Error).message}`);
    return false;
  }
  const ended = await now(!each.root);
  if (started.data !== ended.data) {
    console.log(`FAIL ${each.name.padEnd(16)}a collect, refresh or acknowledgement changed the data during the case: run it again`);
    return false;
  }
  if (each.root) {
    const expected = join(ROOT, each.root, "expected");
    rmSync(expected, { recursive: true, force: true });
    cpSync(realDir!, expected, { recursive: true });
  }
  const real = readSide(realDir!, started.clocks, ended.clocks);
  const differences = await compare(real, readSide(engineDir!, started.clocks, ended.clocks), scratch!);
  rmSync(scratch!, { recursive: true });
  const bytes = [...real.values()].reduce((sum, text) => sum + text.length, 0);
  const seconds = ((performance.now() - clock) / 1000).toFixed(1);
  const status = real.get("status")?.trim();
  console.log(
    `${differences.length ? "FAIL" : "OK  "} ${each.name.padEnd(16)}exit ${status}, ${real.size - 2} spool files, ` +
      `${bytes} bytes, ${differences.reduce((sum, { lines }) => sum + lines.length, 0)} diff lines (${seconds} s)`,
  );
  for (const { file, lines } of differences) {
    console.log(`     ${file}: ${lines.length} lines`);
    for (const line of lines.slice(0, SHOWN_LINES)) console.log(`       ${line.slice(0, 200)}`);
  }
  return differences.length === 0;
}

/** Arguments that exist in this schema: the target with the largest tablespace, and that tablespace. */
async function findScope(): Promise<Scope> {
  const connection = await connect();
  try {
    const result = await connection.execute<[number, string, string]>(
      `SELECT d.dbid, d.target_name, t.tablespace_name
       FROM   capv_tbspc_usage u
       JOIN   capv_tablespace t ON t.dbid = u.dbid AND t.con_dbid = u.con_dbid AND t.tablespace_id = u.tablespace_id
       JOIN   capv_target d ON d.dbid = u.dbid
       WHERE  t.contents = 'PERMANENT'
       GROUP  BY d.dbid, d.target_name, t.tablespace_name
       ORDER  BY MAX(u.tablespace_usedsize) DESC, d.dbid, t.tablespace_name
       FETCH  FIRST 1 ROW ONLY`,
    );
    const row = result.rows?.[0];
    if (!row) throw new Error(`${schema} holds no tablespace history`);
    return { dbid: String(row[0]), target: row[1], tablespace: row[2] };
  } finally {
    await connection.close();
  }
}

const chosen = (options.fixtures ? fixtures() : CASES).filter(({ name }) => new RegExp(options.only).test(name));
const work = options.keep ?? mkdtempSync(join(tmpdir(), "sqlplus_parity_"));
const scope = options.fixtures ? { dbid: "", target: "", tablespace: "" } : await findScope();
const remote = await shipScripts();
let equal = 0;
try {
  const count = async (cases: Case[]) => {
    const results = await Promise.all(cases.map((each) => runCase(each, scope, remote, work)));
    equal += results.filter(Boolean).length;
  };
  const snapshots = chosen.filter((each) => !each.live);
  for (let at = 0; at < snapshots.length; at += 3) await count(snapshots.slice(at, at + 3));
  for (const each of chosen.filter(({ live }) => live)) await count([each]);
} finally {
  await run([...ssh, `rm -rf ${remote}`], null);
  if (!options.keep) rmSync(work, { recursive: true });
}
console.log(`RESULT: ${equal} of ${chosen.length} cases equal`);
process.exit(equal === chosen.length && chosen.length > 0 ? 0 : 1);
