import type { Connection } from "oracledb";

export interface RunScriptOptions {
  connection: Connection;
  /** Checkout that holds the scripts. Every `@` / `@@` include must resolve inside it. */
  root: string;
  /** Driver path relative to `root`, e.g. `report/report.sql`. */
  script: string;
  /** Positional arguments (&1, &2, ...). */
  args?: readonly string[];
  /** DEFINEs that exist before the first line runs. */
  defines?: Readonly<Record<string, string>>;
  /** SPOOL targets and `HOST mkdir -p` resolve inside this directory, never outside it. */
  outDir: string;
  /** Text SQL*Plus would write to the terminal (TERMOUT respected). */
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface RunScriptResult {
  /** What `sqlplus` would exit with: 0, or non-zero after WHENEVER ... EXIT. */
  exitCode: number;
  /** Spool files written, relative to `outDir`, in the order they were opened. */
  spooled: string[];
  /** Lines that start with ORA- / SP2- / AWRCAP-ERROR:, in order. */
  errors: string[];
  /** Substitution variables at the end of the run, by lower-case name. */
  defines: ReadonlyMap<string, string>;
}
