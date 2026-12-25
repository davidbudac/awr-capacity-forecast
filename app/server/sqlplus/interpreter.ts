import { elapsedLine, runCommand } from "./commands.ts";
import { CsvPrinter } from "./csv-printer.ts";
import { StatementError, type BindVariable, type Cell, type ResultColumn, type RowSink } from "./database.ts";
import { messages } from "./messages.ts";
import { formatNumber, ReportPrinter } from "./report-printer.ts";
import type { Definition, Session } from "./session.ts";
import { bindNames, compilationWarning, feedbackText, hasNoPosition } from "./sql-text.ts";
import { StatementReader, type Statement } from "./statements.ts";
import { wrapMessage, wrapOutput } from "./wrap.ts";

/** Hands COLUMN ... NEW_VALUE / OLD_VALUE variables the values of the last row. */
class ValueCapture {
  readonly #session: Session;
  #targets: { index: number; column: ResultColumn; names: string[] }[] = [];
  #last: readonly Cell[] | null = null;

  constructor(session: Session) {
    this.#session = session;
  }

  columns(columns: readonly ResultColumn[]): void {
    this.#targets = columns.flatMap((column, index) => {
      const { newValue, oldValue } = this.#session.columns.find(column.name);
      const names = [newValue, oldValue].filter((name) => name !== undefined);
      return names.length ? [{ index, column, names }] : [];
    });
    for (const name of this.#targets.flatMap((target) => target.names)) {
      if (!this.#session.defines.has(name.toLowerCase())) this.#session.define(name, "");
    }
  }

  row(cells: readonly Cell[]): void {
    this.#last = cells;
  }

  end(): void {
    if (!this.#last) return;
    for (const { index, column, names } of this.#targets) {
      const { text, type } = this.#define(column, this.#last[index] ?? null);
      for (const name of names) this.#session.define(name, text, type);
    }
  }

  #define(column: ResultColumn, cell: Cell): Definition {
    const numeric = column.kind === "number" || column.kind === "double";
    if (cell === null || !numeric) return { text: cell ?? "", type: "CHAR" };
    const { numFormat, numWidth } = this.#session.settings;
    const text = formatNumber(cell, column.kind, numFormat, numWidth);
    const width = numFormat?.width ?? numWidth;
    return {
      text: numFormat?.alignLeft ? text.padEnd(width) : text.padStart(width),
      type: column.kind === "double" ? "BINARY_DOUBLE" : "NUMBER",
    };
  }
}

/** Everything that sees the rows of one query. */
class QuerySink implements RowSink {
  rows = 0;
  readonly #printer: ReportPrinter | CsvPrinter | null;
  readonly #capture: ValueCapture;

  constructor(session: Session) {
    const { settings, columns, breaks, output } = session;
    this.#capture = new ValueCapture(session);
    if (!output.visible) this.#printer = null;
    else if (settings.csv.on) this.#printer = new CsvPrinter(settings, columns, output);
    else this.#printer = new ReportPrinter(settings, columns, breaks, output);
  }

  columns(columns: readonly ResultColumn[]): void {
    this.#capture.columns(columns);
    this.#printer?.columns(columns);
  }

  row(cells: readonly Cell[]): void {
    this.rows++;
    this.#capture.row(cells);
    this.#printer?.row(cells);
  }

  end(): void {
    this.#capture.end();
    this.#printer?.end();
  }
}

function rowFeedback(session: Session, rows: number): void {
  const { output, settings } = session;
  if (settings.feedback === null) return;
  output.line();
  if (rows > 0 && rows < settings.feedback) return;
  output.line(rows === 0 ? "no rows selected" : `${rows} row${rows === 1 ? "" : "s"} selected.`);
  output.line();
}

function statementFeedback(session: Session, text: string): void {
  if (session.settings.feedback === null || !text) return;
  session.output.line();
  session.output.line(text);
  session.output.line();
}

async function printServerOutput(session: Session): Promise<void> {
  const { output, settings } = session;
  const { serverOutput, lineSize, csv } = settings;
  if (!serverOutput.on) return;
  for (const line of await session.database.outputLines()) {
    const text = line.replaceAll("\0", " ");
    if (csv.on) output.line(text);
    else for (const part of wrapOutput(text, lineSize, serverOutput.format)) output.paddedLine(part);
  }
}

/** The statement line an error points at, a `*` below the place, and its number. */
function printPosition(session: Session, statement: string, position: number): void {
  const offset = Math.min(position, statement.length - 1);
  const before = statement.slice(0, offset);
  const start = before.lastIndexOf("\n") + 1;
  const lineEnd = statement.indexOf("\n", start);
  session.output.line(statement.slice(start, lineEnd < 0 ? undefined : lineEnd).trimEnd());
  // EXECUTE's block ends in a newline, which the echo shows.
  if (lineEnd >= 0 && lineEnd === statement.length - 1) session.output.line();
  session.output.rawLine(`${" ".repeat(offset - start)}*`);
  session.output.line(`ERROR at line ${before.split("\n").length}:`);
}

function printError(session: Session, statement: string, error: StatementError): void {
  const { output, settings } = session;
  if (error.fetching || hasNoPosition(statement, error.code)) output.line("ERROR:");
  else printPosition(session, statement, error.offset);
  for (const line of wrapMessage(error.message, settings.lineSize)) {
    if (settings.csv.on) output.line(line);
    else output.trimmedLine(line);
  }
  output.line();
  output.line();
}

/** Substitutes the lines of a statement; VERIFY ON shows each one that changed. */
function substituteStatement(session: Session, text: string): string | null {
  const lines: string[] = [];
  for (const [at, line] of text.split("\n").entries()) {
    const substituted = session.substitute(line);
    if (substituted === null) return null;
    if (session.settings.verify && substituted !== line) {
      const number = String(at + 1).padStart(4);
      session.output.line(`old${number}: ${line.trimEnd()}`);
      session.output.line(`new${number}: ${substituted.trimEnd()}`);
    }
    lines.push(substituted);
  }
  return lines.join("\n");
}

function collectBinds(session: Session, statement: string): BindVariable[] | null {
  const binds: BindVariable[] = [];
  for (const name of bindNames(statement)) {
    const bind = session.binds.get(name);
    if (!bind) {
      session.output.line(messages.bindUndeclared(name));
      return null;
    }
    binds.push(bind);
  }
  return binds;
}

async function runStatement(session: Session, text: string, plsql: boolean): Promise<void> {
  const { database, settings, output } = session;
  const binds = collectBinds(session, text);
  if (!binds) return;
  const started = performance.now();
  const sink = new QuerySink(session);
  try {
    const done = await database.execute({ text, plsql, binds, arraySize: settings.arraySize, sink });
    if (done.query) {
      sink.end();
      rowFeedback(session, sink.rows);
    }
    await printServerOutput(session);
    if (done.compilationErrors) {
      output.line();
      output.line(compilationWarning(text));
      output.line();
    } else if (!done.query) statementFeedback(session, feedbackText(text, plsql, done.rowsAffected));
  } catch (error) {
    if (!(error instanceof StatementError)) throw error;
    await printServerOutput(session);
    printError(session, text, error);
    session.sqlError(error.code);
    if (!session.exit && error.fetching) rowFeedback(session, sink.rows);
  }
  if (settings.timing && !session.exit) output.line(elapsedLine(started));
}

async function runBuffer(session: Session): Promise<void> {
  if (!session.buffer) return session.output.line("SP2-0103: Nothing in SQL buffer to run.");
  const { text, plsql } = session.buffer;
  const substituted = substituteStatement(session, text);
  if (substituted !== null) await runStatement(session, substituted, plsql);
}

async function runOne(session: Session, statement: Statement): Promise<void> {
  if (statement.kind === "command") return runCommand(session, statement.text, runStatement);
  if (statement.kind !== "run") session.buffer = { text: statement.text, plsql: statement.plsql };
  if (statement.kind !== "buffered") await runBuffer(session);
}

/** Runs the open script to its end or to EXIT. `beforeEach` may throw to stop the run. */
export async function interpret(session: Session, beforeEach: () => void): Promise<void> {
  const reader = new StatementReader(session.input, session.settings);
  while (!session.exit) {
    beforeEach();
    const statement = reader.next();
    if (!statement) break;
    if (!session.exit) await runOne(session, statement);
  }
}
