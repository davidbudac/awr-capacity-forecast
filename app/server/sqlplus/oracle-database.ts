import oracledb from "oracledb";
import type { Connection, DbType, IntervalDS, IntervalYM, ResultSet } from "oracledb";
import {
  StatementError,
  type BindVariable,
  type Cell,
  type ColumnKind,
  type Database,
  type ExecuteRequest,
  type Execution,
  type ResultColumn,
  type RowSink,
} from "./database.ts";

interface FetchRule {
  readonly kind: ColumnKind;
  /** Type to ask the driver for; absent = its own choice, a Date. */
  readonly fetchAs?: DbType;
  /** Characters of the longest value, from the declared byte size. */
  readonly size: (declared: number) => number;
  /** How a Date becomes text in the session's NLS format. */
  readonly display?: DateDisplay;
  /** How an INTERVAL becomes text; the digits are those its column declares. */
  readonly interval?: (value: any, digits: Digits) => string;
}

/** Declared digits of an INTERVAL column: of its days or years, and of its fraction of a second. */
interface Digits {
  readonly leading: number;
  readonly fraction: number;
}

interface DateDisplay {
  readonly toText: (value: Date) => string;
  /** PL/SQL that turns `toText`'s result, src(i), into the displayed text. */
  readonly expression: string;
}

const isoText = (value: Date) => value.toISOString().replace("T", " ").replace("Z", "");

/**
 * The digits the database sent for a DATE or TIMESTAMP. The driver reads them as local time of
 * this process, so only the local parts give them back, whatever the season.
 */
export function wallClock(value: Date): string {
  const [year, month, day] = [value.getFullYear(), value.getMonth(), value.getDate()];
  const [hours, minutes, seconds] = [value.getHours(), value.getMinutes(), value.getSeconds()];
  return isoText(new Date(Date.UTC(year, month, day, hours, minutes, seconds, value.getMilliseconds())));
}

const pad = (value: bigint | number, digits: number) => String(value).padStart(digits, "0");

/** `+000 01:30:00`, as SQL*Plus shows an INTERVAL DAY TO SECOND: rounded to the declared fraction. */
export function daySecond({ days = 0, hours = 0, minutes = 0, seconds = 0, fseconds = 0 }: Partial<IntervalDS>, { leading, fraction }: Digits): string {
  const total = BigInt(((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000_000_000n + BigInt(fseconds);
  const unit = 10n ** BigInt(9 - fraction);
  const parts = ((total < 0n ? -total : total) + unit / 2n) / unit;
  const second = 10n ** BigInt(fraction);
  const whole = parts / second;
  const clock = [(whole / 3600n) % 24n, (whole / 60n) % 60n, whole % 60n].map((part) => pad(part, 2)).join(":");
  return `${total < 0n ? "-" : "+"}${pad(whole / 86_400n, leading)} ${clock}${fraction ? `.${pad(parts % second, fraction)}` : ""}`;
}

/** `+01-02`, as SQL*Plus shows an INTERVAL YEAR TO MONTH. */
export function yearMonth({ years = 0, months = 0 }: Partial<IntervalYM>, { leading }: Digits): string {
  return `${years < 0 || months < 0 ? "-" : "+"}${pad(Math.abs(years), leading)}-${pad(Math.abs(months), 2)}`;
}

const PARSED = "TO_TIMESTAMP(src(i), 'YYYY-MM-DD HH24:MI:SS.FF3')";
const IN_SESSION_ZONE = `FROM_TZ(${PARSED}, 'UTC') AT TIME ZONE SESSIONTIMEZONE`;
const none = () => 0;
const same = (declared: number) => declared;
const text = (size: FetchRule["size"] = same): FetchRule => ({ kind: "text", fetchAs: oracledb.DB_TYPE_VARCHAR, size });
const lob: FetchRule = { kind: "lob", fetchAs: oracledb.DB_TYPE_VARCHAR, size: none };
/** A character fetch keeps all 40 digits, where a JavaScript number has 15. */
const number: FetchRule = { kind: "number", fetchAs: oracledb.DB_TYPE_VARCHAR, size: none };
const double: FetchRule = { ...number, kind: "double" };
const dated = (kind: ColumnKind, toText: DateDisplay["toText"], expression: string): FetchRule => ({
  kind,
  size: none,
  display: { toText, expression },
});

const FETCH_RULES = new Map<unknown, FetchRule>([
  [oracledb.DB_TYPE_VARCHAR, text()],
  [oracledb.DB_TYPE_NVARCHAR, text()],
  [oracledb.DB_TYPE_CHAR, text()],
  [oracledb.DB_TYPE_NCHAR, text()],
  [oracledb.DB_TYPE_RAW, text((declared) => 2 * declared)],
  [oracledb.DB_TYPE_ROWID, text(() => 18)],
  [oracledb.DB_TYPE_NUMBER, number],
  [oracledb.DB_TYPE_BINARY_INTEGER, number],
  [oracledb.DB_TYPE_BINARY_DOUBLE, double],
  [oracledb.DB_TYPE_BINARY_FLOAT, double],
  [oracledb.DB_TYPE_CLOB, lob],
  [oracledb.DB_TYPE_NCLOB, lob],
  [oracledb.DB_TYPE_LONG, lob],
  [oracledb.DB_TYPE_DATE, dated("date", wallClock, `TO_CHAR(CAST(${PARSED} AS DATE))`)],
  [oracledb.DB_TYPE_TIMESTAMP, dated("timestamp", wallClock, `TO_CHAR(${PARSED})`)],
  [oracledb.DB_TYPE_TIMESTAMP_LTZ, dated("timestamp", isoText, `TO_CHAR(CAST(${IN_SESSION_ZONE} AS TIMESTAMP))`)],
  [oracledb.DB_TYPE_TIMESTAMP_TZ, dated("timestamp", isoText, `TO_CHAR(${IN_SESSION_ZONE})`)],
  [oracledb.DB_TYPE_INTERVAL_DS, { kind: "timestamp", size: none, interval: daySecond }],
  [oracledb.DB_TYPE_INTERVAL_YM, { kind: "timestamp", size: none, interval: yearMonth }],
]);

const BIND_TYPES: Readonly<Record<BindVariable["type"], DbType>> = {
  NUMBER: oracledb.DB_TYPE_NUMBER,
  CHAR: oracledb.DB_TYPE_CHAR,
  VARCHAR2: oracledb.DB_TYPE_VARCHAR,
  CLOB: oracledb.DB_TYPE_VARCHAR,
  BINARY_DOUBLE: oracledb.DB_TYPE_BINARY_DOUBLE,
};
const NUMERIC_BINDS: ReadonlySet<BindVariable["type"]> = new Set(["NUMBER", "BINARY_DOUBLE"]);

const MAX_VARCHAR = 32767;
const OUTPUT_BATCH = 100;
/** Wednesday 30 September has the longest English day and month names. */
const LONGEST_DATE = "DATE '2026-09-30'";
const NOT_DISPLAYABLE = "SP2-0678: Column or attribute type can not be displayed by SQL*Plus";
/** The session is gone: not an error of the statement, so it ends the run. */
const LOST_SESSION = new Set([28, 1012, 1092, 2396, 3113, 3114, 3135, 12571]);

interface DriverError extends Error {
  readonly errorNum?: number;
  readonly offset?: number;
}

function toStatementError(error: unknown, fetching: boolean): unknown {
  const { errorNum, offset, message } = error as DriverError;
  if (!errorNum || LOST_SESSION.has(errorNum)) return error;
  return new StatementError(message.replace(/\nHelp: https?:\S+\s*$/, ""), errorNum, offset ?? 0, fetching);
}

function toCell(value: unknown): Cell {
  return value === null || value === undefined ? null : String(value);
}

interface FetchedColumn extends ResultColumn {
  readonly rule: FetchRule;
}

export class OracleDatabase implements Database {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async execute(request: ExecuteRequest): Promise<Execution> {
    const { text: statement, plsql, binds, arraySize, sink } = request;
    const values = Object.fromEntries(binds.map((bind) => [bind.name, this.#bind(bind, plsql)]));
    let result;
    try {
      result = await this.#connection.execute<Record<string, unknown>>(statement, values, {
        resultSet: true,
        fetchArraySize: arraySize,
        // An error on the first row then belongs to the execute, as in SQL*Plus.
        prefetchRows: 1,
        fetchTypeHandler: (column) => {
          const type = FETCH_RULES.get(column.dbType)?.fetchAs;
          return type && { type };
        },
      });
    } catch (error) {
      throw toStatementError(error, false);
    }
    if (plsql && result.outBinds) {
      for (const bind of binds) bind.value = toCell(result.outBinds[bind.name]);
    }
    if (result.resultSet) await this.#fetch(statement, result.resultSet, arraySize, sink);
    return {
      query: Boolean(result.resultSet),
      rowsAffected: result.rowsAffected ?? 0,
      compilationErrors: Boolean(result.warning),
    };
  }

  #bind(bind: BindVariable, plsql: boolean): oracledb.BindParameter {
    const parameter: oracledb.BindParameter = {
      dir: plsql ? oracledb.BIND_INOUT : oracledb.BIND_IN,
      type: BIND_TYPES[bind.type],
      val: bind.value !== null && NUMERIC_BINDS.has(bind.type) ? Number(bind.value) : bind.value,
    };
    if (!NUMERIC_BINDS.has(bind.type)) parameter.maxSize = bind.type === "CLOB" ? MAX_VARCHAR : bind.size;
    return parameter;
  }

  async #fetch<T>(statement: string, rows: ResultSet<T>, arraySize: number, sink: RowSink): Promise<void> {
    try {
      const dateWidth = await this.#dateWidth(rows.metaData);
      const columns = rows.metaData.map((column): FetchedColumn => {
        const rule = FETCH_RULES.get(column.dbType);
        if (!rule) throw new StatementError(NOT_DISPLAYABLE, 0, 0, true);
        const size = rule.kind === "date" ? dateWidth : rule.size(column.byteSize ?? 0);
        return { name: column.name, kind: rule.kind, size, rule };
      });
      const digits = columns.some(({ rule }) => rule.interval) ? await this.#digits(statement) : [];
      sink.columns(columns);
      for (;;) {
        const batch = (await rows.getRows(arraySize)) as unknown[][];
        await this.#displayDates(batch, columns);
        for (const [at, { rule }] of columns.entries()) {
          if (rule.interval) for (const row of batch) row[at] &&= rule.interval(row[at], digits[at]!);
        }
        for (const row of batch) sink.row(row.map(toCell));
        if (batch.length < arraySize) return;
      }
    } catch (error) {
      throw error instanceof StatementError ? error : toStatementError(error, true);
    } finally {
      await rows.close().catch(() => {});
    }
  }

  /** Width of a DATE column in the session's NLS format, asked only for a query that has one. */
  async #dateWidth(columns: readonly { readonly dbType?: unknown }[]): Promise<number> {
    if (!columns.some((column) => column.dbType === oracledb.DB_TYPE_DATE)) return 0;
    const result = await this.#connection.execute<[number]>(`SELECT LENGTH(TO_CHAR(${LONGEST_DATE})) FROM dual`);
    return result.rows![0]![0];
  }

  /** The declared digits of a query's columns. The driver leaves them out for an INTERVAL, so the query is described again. */
  async #digits(statement: string): Promise<Digits[]> {
    const list = { dir: oracledb.BIND_OUT, type: oracledb.DB_TYPE_NUMBER, maxArraySize: 1000 };
    const { outBinds } = await this.#connection.execute<{ leading: number[]; fraction: number[] }>(
      `DECLARE
         TYPE t IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
         leading t;
         fraction t;
         c INTEGER := DBMS_SQL.OPEN_CURSOR;
         n INTEGER;
         d DBMS_SQL.DESC_TAB2;
       BEGIN
         DBMS_SQL.PARSE(c, :statement, DBMS_SQL.NATIVE);
         DBMS_SQL.DESCRIBE_COLUMNS2(c, n, d);
         DBMS_SQL.CLOSE_CURSOR(c);
         FOR i IN 1 .. n LOOP leading(i) := d(i).col_precision; fraction(i) := d(i).col_scale; END LOOP;
         :leading := leading;
         :fraction := fraction;
       END;`,
      { statement, leading: list, fraction: list },
    );
    return outBinds!.leading.map((leading, at) => ({ leading, fraction: outBinds!.fraction[at]! }));
  }

  /** Replaces the dates of a batch by the text the session's NLS settings give them. */
  async #displayDates(rows: unknown[][], columns: readonly FetchedColumn[]): Promise<void> {
    for (const [at, { rule }] of columns.entries()) {
      const { display } = rule;
      const shown = display ? rows.filter((row) => row[at] instanceof Date) : [];
      if (!display || !shown.length) continue;
      const texts = shown.map((row) => display.toText(row[at] as Date));
      const array = { type: oracledb.DB_TYPE_VARCHAR, maxSize: 256, maxArraySize: texts.length };
      const result = await this.#connection.execute<{ dst: string[] }>(
        `DECLARE
           TYPE t IS TABLE OF VARCHAR2(256) INDEX BY PLS_INTEGER;
           src t;
           dst t;
         BEGIN
           src := :src;
           FOR i IN 1 .. src.COUNT LOOP dst(i) := ${display.expression}; END LOOP;
           :dst := dst;
         END;`,
        { src: { ...array, dir: oracledb.BIND_IN, val: texts }, dst: { ...array, dir: oracledb.BIND_OUT } },
      );
      shown.forEach((row, index) => (row[at] = result.outBinds!.dst[index]));
    }
  }

  async enableOutput(size: number | null): Promise<void> {
    await this.#connection.execute("BEGIN DBMS_OUTPUT.ENABLE(:n); END;", {
      n: { dir: oracledb.BIND_IN, type: oracledb.DB_TYPE_NUMBER, val: size },
    });
  }

  async disableOutput(): Promise<void> {
    await this.#connection.execute("BEGIN DBMS_OUTPUT.DISABLE; END;");
  }

  async outputLines(): Promise<string[]> {
    const lines: string[] = [];
    for (;;) {
      const result = await this.#connection.execute<{ lines: (string | null)[]; n: number }>(
        "BEGIN DBMS_OUTPUT.GET_LINES(:lines, :n); END;",
        {
          lines: { dir: oracledb.BIND_OUT, type: oracledb.DB_TYPE_VARCHAR, maxSize: MAX_VARCHAR, maxArraySize: OUTPUT_BATCH },
          n: { dir: oracledb.BIND_INOUT, type: oracledb.DB_TYPE_NUMBER, val: OUTPUT_BATCH },
        },
      );
      const { lines: batch, n } = result.outBinds!;
      for (const line of batch.slice(0, n)) lines.push(line ?? "");
      if (n < OUTPUT_BATCH) return lines;
    }
  }

  async setModule(module: string): Promise<void> {
    await this.#connection.execute("BEGIN DBMS_APPLICATION_INFO.SET_MODULE(:m, NULL); END;", { m: module });
  }

  commit(): Promise<void> {
    return this.#connection.commit();
  }

  rollback(): Promise<void> {
    return this.#connection.rollback();
  }

  break(): Promise<void> {
    return this.#connection.break();
  }
}
