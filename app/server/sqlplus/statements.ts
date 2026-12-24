import { Scanner } from "./scanner.ts";
import { applySet, defaultSettings } from "./settings.ts";

export type Statement =
  /** A SQL*Plus command, continuation lines joined. */
  | { readonly kind: "command"; readonly text: string }
  /** SQL ended by `;` or `/`, or PL/SQL ended by `/`. */
  | { readonly kind: "sql"; readonly text: string; readonly plsql: boolean }
  /** SQL ended by a blank line or `.`: kept for a later `/`, not run. */
  | { readonly kind: "buffered"; readonly text: string; readonly plsql: boolean }
  /** `/` alone: runs the buffer again. */
  | { readonly kind: "run" };

export interface LineSource {
  nextLine(): string | undefined;
  /** An `@file` line inside a statement: its lines come next. */
  include(line: string): void;
}

const SQL_VERBS = new Set(
  (
    "ADMINISTER ALTER ANALYZE ASSOCIATE AUDIT CALL COMMENT COMMIT CREATE DELETE DISASSOCIATE DROP EXPLAIN " +
    "FLASHBACK GRANT INSERT LOCK MERGE NOAUDIT PURGE RENAME REVOKE ROLLBACK SAVEPOINT SELECT TRUNCATE UPDATE WITH"
  ).split(" "),
);

/** SQL statements that share their first word with the SET command. */
const SET_STATEMENT = /^\s*SET\s+(?:TRANSACTION|ROLE|CONSTRAINTS?)\b/i;
const PLSQL_BLOCK = /^\s*(?:BEGIN|DECLARE|<<)/i;
const PLSQL_IN_WITH = /^\s*WITH\s+(?:FUNCTION|PROCEDURE)\b/i;
const PLSQL_UNIT =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(?:AND\s+(?:RESOLVE|COMPILE)\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE|LIBRARY|JAVA)\b/i;
/** A CREATE that has not yet said what it creates. */
const OPEN_CREATE = /^\s*CREATE(?:\s+OR(?:\s+REPLACE)?)?(?:\s+(?:NON)?EDITIONABLE)?\s*$/i;

const COMMENT_LINE = /^\s*--/;
const REMARK = /^\s*REM(?:ARK)?(?:\s|$)/i;
const INCLUDE_LINE = /^\s*@/;

function isSql(line: string): boolean {
  if (SET_STATEMENT.test(line) || /^\s*\(/.test(line)) return true;
  return SQL_VERBS.has(/^\s*([A-Za-z]+)/.exec(line)?.[1]?.toUpperCase() ?? "");
}

function isPlsql(text: string): boolean {
  return PLSQL_BLOCK.test(text) || PLSQL_IN_WITH.test(text) || PLSQL_UNIT.test(text);
}

/** Cuts the lines of a script into statements the way SQL*Plus reads them. */
export class StatementReader {
  readonly #source: LineSource;
  readonly #settings: { readonly sqlBlankLines: boolean };

  constructor(source: LineSource, settings: { readonly sqlBlankLines: boolean }) {
    this.#source = source;
    this.#settings = settings;
  }

  next(): Statement | undefined {
    for (let line = this.#source.nextLine(); line !== undefined; line = this.#source.nextLine()) {
      let text = line;
      if (/^\s*\/\*/.test(text)) {
        text = this.#skipComment(text);
      }
      if (!text.trim() || COMMENT_LINE.test(text)) continue;
      if (text.trim() === "/") return { kind: "run" };
      if (INCLUDE_LINE.test(text)) return { kind: "command", text };
      const first = this.#joinContinued(text);
      if (REMARK.test(first)) continue;
      if (isSql(first) || PLSQL_BLOCK.test(first)) return this.#readSql(first);
      return { kind: "command", text: first };
    }
    return undefined;
  }

  /** Text after the comment that starts this line. */
  #skipComment(line: string): string {
    let rest: string | undefined = line.replace(/^\s*\/\*/, "");
    while (rest !== undefined) {
      const end: number = rest.indexOf("*/");
      if (end >= 0) return rest.slice(end + 2);
      rest = this.#source.nextLine();
    }
    return "";
  }

  /** A trailing `-` joins the next line; SQL*Plus honours it on the first line of a statement only. */
  #joinContinued(line: string): string {
    let text = line;
    while (/-\s*$/.test(text)) {
      const next = this.#source.nextLine();
      text = text.replace(/-\s*$/, " ") + (next ?? "");
      if (next === undefined) break;
    }
    return text;
  }

  #readSql(first: string): Statement {
    const lines: string[] = [];
    let plsql = isPlsql(first);
    for (let line: string | undefined = first; line !== undefined; line = this.#source.nextLine()) {
      if (lines.length) {
        const bare = line.trim();
        if (bare === "/") return { kind: "sql", text: lines.join("\n"), plsql };
        if (bare === ".") return { kind: "buffered", text: lines.join("\n"), plsql };
        if (!bare && !plsql && !this.#settings.sqlBlankLines) return { kind: "buffered", text: lines.join("\n"), plsql };
        if (INCLUDE_LINE.test(line)) {
          this.#source.include(line);
          continue;
        }
        if (!plsql && OPEN_CREATE.test(lines.join(" "))) plsql = isPlsql([...lines, line].join(" "));
      }
      if (!plsql && /;\s*$/.test(line)) {
        const last = line.replace(/;\s*$/, "");
        if (last.trim()) lines.push(last);
        return { kind: "sql", text: lines.join("\n"), plsql };
      }
      lines.push(line);
    }
    return { kind: "buffered", text: lines.join("\n"), plsql };
  }
}

/** Every statement of a script text, for checks without a database. Includes are not followed. */
export function splitStatements(script: string): Statement[] {
  const lines = script.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const settings = defaultSettings();
  let at = 0;
  const reader = new StatementReader({ nextLine: () => lines[at++], include: () => {} }, settings);
  const statements: Statement[] = [];
  for (let statement = reader.next(); statement; statement = reader.next()) {
    statements.push(statement);
    const set = statement.kind === "command" ? /^\s*SET\s+(.*)$/is.exec(statement.text) : null;
    if (set) applySet(settings, new Scanner(set[1]!));
  }
  return statements;
}
