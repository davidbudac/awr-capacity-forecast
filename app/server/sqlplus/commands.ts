import { NO_BREAKS, parseBreaks } from "./breaks.ts";
import type { BindType } from "./database.ts";
import { runHost } from "./host.ts";
import { withSuffix } from "./input.ts";
import { messages, unknownCommand } from "./messages.ts";
import { ReportPrinter } from "./report-printer.ts";
import { abbreviates, findByName, Scanner } from "./scanner.ts";
import type { Definition, ErrorPolicy, Session, TransactionEnd } from "./session.ts";
import { applySet } from "./settings.ts";

/** Runs a command; `args` is the rest of its line, variables substituted. */
type Handler = (session: Session, args: string) => void | Promise<void>;

interface Command {
  readonly name: string;
  readonly minimum: number;
  readonly run: Handler;
}

/** Handlers return their error line; this prints it. */
const reporting =
  (run: (session: Session, args: Scanner) => string | undefined): Handler =>
  (session, args) => {
    const error = run(session, new Scanner(args));
    if (error !== undefined) session.output.line(error);
  };

function describe(name: string, { text, type }: Definition): string {
  const value = type === "CHAR" ? `"${text}"` : text;
  return `DEFINE ${name.toUpperCase().padEnd(15)} = ${value} (${type})`;
}

const define: Handler = (session, args) => {
  const assignment = /^([^\s=]+)\s*=(.*)$/s.exec(args);
  if (assignment) {
    const value = new Scanner(assignment[2]!).next();
    if (value) session.define(assignment[1]!, value.text);
    else session.output.line(messages.defineNeedsValue);
    return;
  }
  const name = new Scanner(args).next()?.text;
  if (name === undefined) {
    for (const [each, definition] of session.defines) session.output.line(describe(each, definition));
    return;
  }
  const definition = session.defines.get(name.toLowerCase());
  session.output.line(definition ? describe(name, definition) : messages.undefinedSymbol(name));
};

const undefine = reporting((session, args) => {
  if (args.done) return messages.symbolMissing;
  for (let token = args.next(); token; token = args.next()) session.defines.delete(token.text.toLowerCase());
  return undefined;
});

const set: Handler = async (session, args) => {
  const { settings, output, database } = session;
  const { appInfo, serverOutput } = settings;
  const error = applySet(settings, new Scanner(args));
  for (const line of error?.split("\n") ?? []) output.line(line);
  if (settings.appInfo !== appInfo && settings.appInfo.on) {
    await database.setModule(settings.appInfo.text ?? `01@ ${session.script}`);
  }
  if (settings.serverOutput !== serverOutput) {
    if (settings.serverOutput.on) await database.enableOutput(settings.serverOutput.size);
    else await database.disableOutput();
  }
};

const column = reporting((session, args) => {
  const name = args.next()?.text;
  if (name === undefined) return messages.unsupported("column");
  if (args.done) return session.columns.has(name) ? messages.unsupported(`column ${name}`) : messages.columnUndefined(name);
  return session.columns.define(name, args, session.settings.headSep);
});

const breakOn = reporting((session, args) => {
  if (args.done) return session.breaks === NO_BREAKS ? messages.noBreak : messages.unsupported("break");
  const breaks = parseBreaks(args);
  if (typeof breaks === "string") return breaks;
  session.breaks = breaks;
  return undefined;
});

const CLEARABLE: readonly { name: string; minimum: number; run: (session: Session) => void }[] = [
  { name: "BREAKS", minimum: 3, run: (session) => (session.breaks = NO_BREAKS) },
  { name: "BUFFER", minimum: 4, run: (session) => (session.buffer = null) },
  { name: "COLUMNS", minimum: 3, run: (session) => session.columns.clear() },
  { name: "TIMING", minimum: 4, run: (session) => (session.timers.length = 0) },
];

const clear = reporting((session, args) => {
  const what = args.next()?.text ?? "";
  const target = findByName(CLEARABLE, what);
  if (!target) return messages.unknownOption("CLEAR", what);
  target.run(session);
  return undefined;
});

const SPOOL_MODES = ["CREATE", "REPLACE", "APPEND"];

const spool = reporting((session, args) => {
  const { output, outDir } = session;
  const target = args.next();
  if (!target) {
    output.line(output.spoolName === null ? "not spooling currently" : `currently spooling to ${output.spoolName}`);
    return undefined;
  }
  if (!target.quoted && target.text.toUpperCase() === "OFF") {
    if (output.spoolName === null) return "not spooling currently";
    output.closeSpool();
    return undefined;
  }
  const word = args.next()?.text;
  const mode = word === undefined ? "REPLACE" : SPOOL_MODES.find((each) => abbreviates(word, each, 3));
  if (!mode) return messages.unknownOption("SPOOL", word ?? "");
  const name = withSuffix(target.text, ".lst");
  const path = outDir.resolve(name);
  try {
    if (!path) throw new Error("outside the output directory");
    output.openSpool(name, path, mode === "APPEND");
    session.spooled.push(outDir.relative(path));
    return undefined;
  } catch {
    output.line(messages.cannotSpool(name));
    session.osError();
    return undefined;
  }
});

const BIND_DECLARATION = /^(\S+)\s+(NUMBER|CHAR|NCHAR|VARCHAR2|NVARCHAR2|CLOB|BINARY_DOUBLE|BINARY_FLOAT)\s*(?:\(\s*(\d+)\s*(?:CHAR|BYTE)?\s*\))?$/i;
const BIND_TYPE_ALIASES: Readonly<Record<string, BindType>> = {
  NCHAR: "CHAR",
  NVARCHAR2: "VARCHAR2",
  BINARY_FLOAT: "BINARY_DOUBLE",
};

const variable: Handler = (session, args) => {
  const match = BIND_DECLARATION.exec(args.trim());
  if (!match) {
    session.output.line(messages.unsupported(`variable ${args.trim()}`));
    return;
  }
  const name = match[1]!.toUpperCase();
  const type = match[2]!.toUpperCase();
  session.binds.set(name, {
    name,
    type: BIND_TYPE_ALIASES[type] ?? (type as BindType),
    size: Number(match[3] ?? 1),
    value: null,
  });
};

/** SQL*Plus describes a string bind with four bytes a character, rounded up to a power of two. */
function printWidth(size: number): number {
  return Math.max(32, 2 ** Math.ceil(Math.log2(4 * size)));
}

const PRINT_KINDS = { NUMBER: "number", BINARY_DOUBLE: "double", CLOB: "lob", CHAR: "text", VARCHAR2: "text" } as const;

const print: Handler = (session, args) => {
  const { output, settings, columns } = session;
  const names = args.split(/\s+/).filter(Boolean);
  if (!names.length && !session.binds.size) output.line(messages.noBinds);
  for (const given of names.length ? names : session.binds.keys()) {
    const name = given.replace(/^:/, "");
    const bind = session.binds.get(name.toUpperCase());
    if (!bind) {
      output.line(messages.bindUndeclared(name));
      continue;
    }
    const printer = new ReportPrinter(settings, columns, NO_BREAKS, output);
    printer.columns([{ name: bind.name, kind: PRINT_KINDS[bind.type], size: printWidth(bind.size) }]);
    printer.row([bind.value]);
    output.line();
  }
};

const TRANSACTION_ENDS: readonly TransactionEnd[] = ["COMMIT", "ROLLBACK", "NONE"];

function takeEnd(args: Scanner): TransactionEnd | undefined {
  return args.take((w) => TRANSACTION_ENDS.some((end) => end === w)) as TransactionEnd | undefined;
}

const exit: Handler = (session, args) => {
  const scanner = new Scanner(args);
  const end = takeEnd(scanner);
  const status = end ? "SUCCESS" : (scanner.next()?.text ?? "SUCCESS");
  session.leave(status, end ?? takeEnd(scanner) ?? "COMMIT");
};

function parsePolicy(args: Scanner): ErrorPolicy | null {
  if (args.take((w) => w === "CONTINUE")) return { exit: null, end: takeEnd(args) ?? "NONE" };
  if (!args.take((w) => w === "EXIT")) return null;
  const end = takeEnd(args);
  return end ? { exit: "SUCCESS", end } : { exit: args.next()?.text ?? "SUCCESS", end: takeEnd(args) ?? "COMMIT" };
}

const whenever: Handler = (session, args) => {
  const scanner = new Scanner(args);
  const event = scanner.take((w) => w === "SQLERROR" || w === "OSERROR");
  if (!event) {
    session.output.line(unknownCommand(`WHENEVER ${args}`));
    return;
  }
  const policy = parsePolicy(scanner);
  if (!policy) for (const line of messages.whenever(event)) session.output.rawLine(line);
  else if (event === "SQLERROR") session.onSqlError = policy;
  else session.onOsError = policy;
};

export function elapsedLine(started: number): string {
  const hundredths = Math.round((performance.now() - started) / 10);
  const part = (value: number) => String(Math.floor(value)).padStart(2, "0");
  const seconds = hundredths / 100;
  return `Elapsed: ${part(seconds / 3600)}:${part((seconds / 60) % 60)}:${part(seconds % 60)}.${part(hundredths % 100)}`;
}

const timing = reporting((session, args) => {
  const { output, timers } = session;
  if (args.take((w) => w === "START")) {
    timers.push({ name: args.rest().trim(), started: performance.now() });
    return undefined;
  }
  const action = args.take((w) => w === "STOP" || w === "SHOW");
  if (!action) return messages.unsupported("timing");
  const timer = timers.at(-1);
  if (!timer) return messages.noTimer;
  if (timer.name) output.line(`timing for: ${timer.name}`);
  output.line(elapsedLine(timer.started));
  if (action === "STOP") timers.pop();
  return undefined;
});

const host: Handler = (session, args) => {
  const { output } = session;
  const lines = runHost(args, session.outDir);
  if (lines) {
    for (const line of lines) output.line(line);
    output.line();
  } else {
    output.line(messages.unsupported(`host ${args.trim()}`));
    session.osError();
  }
};

/** EXECUTE runs through `runStatement`, which the interpreter passes in to keep the imports one-way. */
export type RunStatement = (session: Session, text: string, plsql: boolean) => Promise<void>;

const COMMANDS: readonly Command[] = [
  { name: "BREAK", minimum: 3, run: breakOn },
  { name: "CLEAR", minimum: 2, run: clear },
  { name: "COLUMN", minimum: 3, run: column },
  { name: "DEFINE", minimum: 3, run: define },
  { name: "EXIT", minimum: 4, run: exit },
  { name: "HOST", minimum: 2, run: host },
  { name: "PRINT", minimum: 3, run: print },
  { name: "PROMPT", minimum: 3, run: (session, args) => session.output.line(args.trim()) },
  { name: "QUIT", minimum: 4, run: exit },
  { name: "SET", minimum: 3, run: set },
  { name: "SPOOL", minimum: 3, run: spool },
  { name: "TIMING", minimum: 4, run: timing },
  { name: "UNDEFINE", minimum: 5, run: undefine },
  { name: "VARIABLE", minimum: 3, run: variable },
  { name: "WHENEVER", minimum: 8, run: whenever },
];

/** Commands of SQL*Plus this engine leaves out: they need a person, a password or a shell. */
const UNSUPPORTED: readonly { name: string; minimum: number }[] = [
  { name: "ACCEPT", minimum: 3 },
  { name: "APPEND", minimum: 1 },
  { name: "ARCHIVE", minimum: 7 },
  { name: "ATTRIBUTE", minimum: 9 },
  { name: "BTITLE", minimum: 3 },
  { name: "CHANGE", minimum: 1 },
  { name: "COMPUTE", minimum: 4 },
  { name: "CONNECT", minimum: 4 },
  { name: "COPY", minimum: 4 },
  { name: "DEL", minimum: 3 },
  { name: "DESCRIBE", minimum: 4 },
  { name: "DISCONNECT", minimum: 4 },
  { name: "EDIT", minimum: 2 },
  { name: "GET", minimum: 3 },
  { name: "HELP", minimum: 4 },
  { name: "HISTORY", minimum: 4 },
  { name: "INPUT", minimum: 1 },
  { name: "LIST", minimum: 1 },
  { name: "PASSWORD", minimum: 5 },
  { name: "PAUSE", minimum: 3 },
  { name: "RECOVER", minimum: 7 },
  { name: "REPFOOTER", minimum: 4 },
  { name: "REPHEADER", minimum: 4 },
  { name: "RUN", minimum: 1 },
  { name: "SAVE", minimum: 3 },
  { name: "SHOW", minimum: 3 },
  { name: "SHUTDOWN", minimum: 8 },
  { name: "STARTUP", minimum: 7 },
  { name: "STORE", minimum: 5 },
  { name: "TTITLE", minimum: 3 },
  { name: "XQUERY", minimum: 6 },
];

/** Runs one SQL*Plus command line. */
export async function runCommand(session: Session, line: string, runStatement: RunStatement): Promise<void> {
  const text = line.trim().replace(/\s*;$/, "");
  if (text.startsWith("@")) return session.startScript(text.replace(/^@@?/, ""));
  const [, word, rest] = /^(\S*)\s*([\s\S]*)$/.exec(text) as unknown as [string, string, string];
  if (/^\d+$/.test(text)) return session.output.line(messages.badLineNumber);
  if (abbreviates(word, "START", 3)) return session.startScript(rest);

  const execute = abbreviates(word, "EXECUTE", 4);
  const command = findByName(COMMANDS, word);
  if (!command && !execute) {
    const known = findByName(UNSUPPORTED, word);
    return session.output.line(known ? messages.unsupported(known.name.toLowerCase()) : unknownCommand(text));
  }
  const args = session.substitute(rest);
  if (args === null) return;
  if (command) return command.run(session, args);
  if (!args.trim()) return session.output.line(messages.execUsage);
  await runStatement(session, `BEGIN ${args}; END;\n`, true);
}
