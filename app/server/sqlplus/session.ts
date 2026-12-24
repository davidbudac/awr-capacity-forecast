import { NO_BREAKS, type Breaks } from "./breaks.ts";
import { Columns } from "./columns.ts";
import type { BindVariable, Database } from "./database.ts";
import { InputStack, SCRIPT_SUFFIX, withSuffix } from "./input.ts";
import { messages } from "./messages.ts";
import { Output } from "./output.ts";
import type { Sandbox } from "./sandbox.ts";
import { words } from "./scanner.ts";
import { defaultSettings } from "./settings.ts";
import { substitute } from "./substitution.ts";

export interface Definition {
  readonly text: string;
  readonly type: "CHAR" | "NUMBER" | "BINARY_DOUBLE";
}

export type TransactionEnd = "COMMIT" | "ROLLBACK" | "NONE";

/** What WHENEVER SQLERROR / OSERROR does; `exit` is the exit status word, null = CONTINUE. */
export interface ErrorPolicy {
  readonly exit: string | null;
  readonly end: TransactionEnd;
}

export interface Exit {
  readonly code: number;
  readonly end: TransactionEnd;
}

const CONTINUE: ErrorPolicy = { exit: null, end: "NONE" };
const STATUS_WORDS: Readonly<Record<string, number>> = { SUCCESS: 0, FAILURE: 1, WARNING: 2 };

export interface SessionOptions {
  readonly database: Database;
  readonly root: Sandbox;
  readonly outDir: Sandbox;
  readonly script: string;
  readonly onOutput: (chunk: string) => void;
}

/** Everything a SQL*Plus session remembers between two commands. */
export class Session {
  readonly settings = defaultSettings();
  readonly columns = new Columns();
  readonly defines = new Map<string, Definition>();
  readonly binds = new Map<string, BindVariable>();
  readonly timers: { readonly name: string; readonly started: number }[] = [];
  readonly spooled: string[] = [];
  readonly database: Database;
  readonly outDir: Sandbox;
  readonly script: string;
  readonly output: Output;
  readonly input: InputStack;
  breaks: Breaks = NO_BREAKS;
  buffer: { readonly text: string; readonly plsql: boolean } | null = null;
  onSqlError = CONTINUE;
  onOsError = CONTINUE;
  lastSqlCode = 0;
  /** Set by EXIT or an error policy: nothing more runs. */
  exit: Exit | null = null;

  constructor(options: SessionOptions) {
    this.database = options.database;
    this.outDir = options.outDir;
    this.script = options.script;
    this.output = new Output(this.settings, options.onOutput);
    this.input = new InputStack(options.root, (line) => this.startScript(line.replace(/^\s*@@?/, "")));
  }

  define(name: string, text: string, type: Definition["type"] = "CHAR"): void {
    this.defines.set(name.toLowerCase(), { text, type });
  }

  /** Substitutes one line. With nobody to answer, an undefined variable ends the statement: null. */
  substitute(line: string): string | null {
    const result = substitute(line, this.settings, (name) => this.defines.get(name)?.text);
    const { define } = this.settings;
    if (define !== null && line.trimEnd().endsWith(define)) this.output.line(messages.symbolMissing);
    if (result.ok) return result.text;
    this.output.line(`Enter value for ${result.missing}: `);
    this.output.line(messages.noInput);
    return null;
  }

  /** `@name arg ...`: the arguments become &1, &2, ...; those not passed keep their value. */
  startScript(line: string): void {
    const text = this.substitute(line.replace(/\s*;\s*$/, ""));
    if (text === null) return;
    const [file, ...args] = words(text);
    if (file && this.open(file)) args.forEach((arg, at) => this.define(String(at + 1), arg));
  }

  /** Makes a script's lines the next ones to run. */
  open(file: string): boolean {
    if (this.input.open(file)) return true;
    if (this.onOsError.exit === null) this.output.line(messages.cannotOpen(withSuffix(file, SCRIPT_SUFFIX)));
    this.osError();
    return false;
  }

  osError(): void {
    if (this.onOsError.exit === null) return;
    this.output.line(messages.noSuchFile);
    this.leave(this.onOsError.exit, this.onOsError.end);
  }

  sqlError(code: number): void {
    this.lastSqlCode = code;
    if (this.onSqlError.exit !== null) this.leave(this.onSqlError.exit, this.onSqlError.end);
  }

  /** EXIT with a status word: SUCCESS, a number, SQL.SQLCODE, a define or a :bind. */
  leave(status: string, end: TransactionEnd): void {
    this.exit = { code: this.#statusCode(status) & 0xff, end };
  }

  #statusCode(status: string): number {
    const word = status.toUpperCase();
    if (word in STATUS_WORDS) return STATUS_WORDS[word]!;
    if (word === "SQL.SQLCODE") return this.lastSqlCode;
    const text = status.startsWith(":")
      ? this.binds.get(word.slice(1))?.value
      : (this.defines.get(status.toLowerCase())?.text ?? status);
    const code = Number(text ?? Number.NaN);
    if (Number.isInteger(code)) return code;
    for (const line of messages.exitNotNumeric(word)) this.output.rawLine(line);
    return STATUS_WORDS["FAILURE"]!;
  }
}
