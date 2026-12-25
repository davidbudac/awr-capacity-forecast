import { OracleDatabase } from "./oracle-database.ts";
import { runOn } from "./run.ts";
import type { RunScriptOptions, RunScriptResult } from "./types.ts";

export type { RunScriptOptions, RunScriptResult } from "./types.ts";

/**
 * Runs a SQL*Plus script as `sqlplus -S <login> @script args` would.
 *
 * Resolves for every way the script itself can end, ORA- errors included; rejects when the
 * session is lost, a spool file cannot be written, or `signal` fires (AbortError).
 * The connection keeps the session state the script left (NLS settings, CLIENT_INFO, module),
 * so close it afterwards instead of returning it to a pool.
 */
export function runScript({ connection, ...options }: RunScriptOptions): Promise<RunScriptResult> {
  return runOn(new OracleDatabase(connection), options);
}
