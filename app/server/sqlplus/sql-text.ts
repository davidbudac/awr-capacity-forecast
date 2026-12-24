/** Reads what SQL*Plus itself has to know of a statement: its verb, its binds, its feedback. */
const SKIPPED =
  /\/\*[\s\S]*?(?:\*\/|$)|--[^\n]*|[nN]?[qQ]'(?:\[[\s\S]*?\]'|\{[\s\S]*?\}'|\([\s\S]*?\)'|<[\s\S]*?>'|(\S)[\s\S]*?\1')|'[^']*'|"[^"]*"/g;

function withoutLiterals(sql: string): string {
  return sql.replace(SKIPPED, (part) => (part.startsWith("/*") || part.startsWith("--") ? " " : "''"));
}

const BIND = /(?<![\w$#:]):([A-Za-z][\w$#]*)/g;

/** Names of the bind variables a statement uses, upper case, each once. */
export function bindNames(sql: string): string[] {
  const bare = withoutLiterals(sql);
  if (/^\s*CREATE\b/i.test(bare)) return [];
  return [...new Set([...bare.matchAll(BIND)].map((match) => match[1]!.toUpperCase()))];
}

const ROW_VERBS: Readonly<Record<string, string>> = {
  INSERT: "created",
  UPDATE: "updated",
  DELETE: "deleted",
  MERGE: "merged",
};

const FIXED_FEEDBACK: Readonly<Record<string, string>> = {
  ANALYZE: "Table analyzed.",
  AUDIT: "Audit succeeded.",
  CALL: "Call completed.",
  COMMENT: "Comment created.",
  COMMIT: "Commit complete.",
  EXPLAIN: "Explained.",
  FLASHBACK: "Flashback complete.",
  GRANT: "Grant succeeded.",
  LOCK: "Table(s) Locked.",
  NOAUDIT: "Noaudit succeeded.",
  RENAME: "Table renamed.",
  REVOKE: "Revoke succeeded.",
  ROLLBACK: "Rollback complete.",
  SAVEPOINT: "Savepoint created.",
};

const SET_FEEDBACK: Readonly<Record<string, string>> = {
  ROLE: "Role set.",
  TRANSACTION: "Transaction set.",
  CONSTRAINT: "Constraint set.",
  CONSTRAINTS: "Constraint set.",
};

const DDL_ENDINGS: Readonly<Record<string, string>> = {
  ALTER: "altered",
  CREATE: "created",
  DROP: "dropped",
  TRUNCATE: "truncated",
};

const OBJECT_WORDS_BEFORE_TYPE =
  /^(?:OR\s+REPLACE|(?:NON)?EDITIONABLE|FORCE|NO\s+FORCE|GLOBAL\s+TEMPORARY|PRIVATE\s+TEMPORARY|PUBLIC|SHARED|UNIQUE|BITMAP|MULTIVALUE)\s+/i;
const TWO_WORD_TYPES = /^(?:PACKAGE\s+BODY|TYPE\s+BODY|DATABASE\s+LINK|MATERIALIZED\s+VIEW(?:\s+LOG)?|MINING\s+MODEL)\b/i;

function objectType(afterVerb: string): string {
  let rest = afterVerb;
  while (OBJECT_WORDS_BEFORE_TYPE.test(rest)) rest = rest.replace(OBJECT_WORDS_BEFORE_TYPE, "");
  const type = TWO_WORD_TYPES.exec(rest)?.[0] ?? /^\w+/.exec(rest)?.[0] ?? "Statement";
  return type.replace(/\s+/g, " ").toLowerCase();
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function splitVerb(sql: string): { verb: string; rest: string } {
  const match = /^\s*(\w+)\s*([\s\S]*)$/.exec(withoutLiterals(sql));
  return { verb: match?.[1]?.toUpperCase() ?? "", rest: match?.[2] ?? "" };
}

/** The line SET FEEDBACK ON prints after a statement that is not a query. */
export function feedbackText(sql: string, plsql: boolean, rowsAffected: number): string {
  const { verb, rest } = splitVerb(sql);
  const ending = DDL_ENDINGS[verb];
  if (ending) return `${capitalised(objectType(rest))} ${ending}.`;
  if (plsql) return "PL/SQL procedure successfully completed.";
  const done = ROW_VERBS[verb];
  if (done) return `${rowsAffected} row${rowsAffected === 1 ? "" : "s"} ${done}.`;
  if (verb === "SET") return SET_FEEDBACK[/^\w+/.exec(rest)?.[0]?.toUpperCase() ?? ""] ?? "";
  return FIXED_FEEDBACK[verb] ?? "";
}

export function compilationWarning(sql: string): string {
  const { verb, rest } = splitVerb(sql);
  const type = objectType(rest).split(" ").map(capitalised).join(" ");
  return `Warning: ${type} ${DDL_ENDINGS[verb] ?? "created"} with compilation errors.`;
}

const NO_POSITION_ERRORS = new Set([1435, 1756, 1820, 1821, 12705]);

/** Errors SQL*Plus prints without echoing the statement line. */
export function hasNoPosition(sql: string, code: number): boolean {
  return NO_POSITION_ERRORS.has(code) && (code === 1756 || /^\s*ALTER\s+SESSION\b/i.test(sql));
}
