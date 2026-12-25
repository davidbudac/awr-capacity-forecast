/** The value types SQL*Plus lays out differently. */
export type ColumnKind = "text" | "number" | "double" | "date" | "timestamp" | "lob";

export interface ResultColumn {
  readonly name: string;
  readonly kind: ColumnKind;
  /** Declared size in characters (text), length of the longest value (date); 0 otherwise. */
  readonly size: number;
}

/** One value as text, unformatted for numbers; null for NULL. */
export type Cell = string | null;

export interface RowSink {
  columns(columns: readonly ResultColumn[]): void;
  row(cells: readonly Cell[]): void;
}

export type BindType = "NUMBER" | "CHAR" | "VARCHAR2" | "CLOB" | "BINARY_DOUBLE";

export interface BindVariable {
  readonly name: string;
  readonly type: BindType;
  readonly size: number;
  value: Cell;
}

export interface Execution {
  /** True for a query, whose rows went to the sink. */
  readonly query: boolean;
  readonly rowsAffected: number;
  /** A stored object was created with compilation errors. */
  readonly compilationErrors: boolean;
}

/** An ORA- error of the statement itself, as opposed to a lost connection. */
export class StatementError extends Error {
  readonly code: number;
  /** Position in the statement text, from 0. */
  readonly offset: number;
  /** A query that failed after its first rows were fetched. */
  readonly fetching: boolean;

  constructor(message: string, code: number, offset: number, fetching: boolean) {
    super(message);
    this.name = "StatementError";
    this.code = code;
    this.offset = offset;
    this.fetching = fetching;
  }
}

export interface ExecuteRequest {
  readonly text: string;
  readonly plsql: boolean;
  readonly binds: readonly BindVariable[];
  readonly arraySize: number;
  readonly sink: RowSink;
}

/** What the interpreter needs of a session. `OracleDatabase` is the real one. */
export interface Database {
  /** Runs one statement; PL/SQL writes its results back into the bind variables. */
  execute(request: ExecuteRequest): Promise<Execution>;
  enableOutput(size: number | null): Promise<void>;
  disableOutput(): Promise<void>;
  /** The DBMS_OUTPUT lines written since the last call. */
  outputLines(): Promise<string[]>;
  setModule(module: string): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /** Stops the call in progress. */
  break(): Promise<void>;
}
