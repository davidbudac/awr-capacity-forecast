import { isDeepStrictEqual } from "node:util";
import {
  StatementError,
  type Cell,
  type Database,
  type ExecuteRequest,
  type Execution,
  type ResultColumn,
} from "../../../server/sqlplus/database.ts";

/** One answer of the database, with the statement it answered. */
interface Execute {
  call: "execute";
  text: string;
  columns?: ResultColumn[];
  rows?: (readonly Cell[])[];
  done?: Execution;
  error?: { message: string; code: number; offset: number; fetching: boolean };
  /** Bind values after the statement. */
  binds?: Record<string, Cell>;
}

export type Tape = (Execute | { call: "outputLines"; lines: string[] })[];

type Rest = Omit<Database, "execute" | "outputLines">;

/** Passes every call on to a real database and writes its answers to `tape`. */
export function recording(database: Database, tape: Tape): Database {
  return {
    async execute(request) {
      const entry: Execute = { call: "execute", text: request.text };
      tape.push(entry);
      const sink = {
        columns(columns: readonly ResultColumn[]) {
          entry.columns = columns.map(({ name, kind, size }) => ({ name, kind, size }));
          entry.rows = [];
          request.sink.columns(columns);
        },
        row(cells: readonly Cell[]) {
          entry.rows!.push(cells);
          request.sink.row(cells);
        },
      };
      try {
        return (entry.done = await database.execute({ ...request, sink }));
      } catch (error) {
        const { message, code, offset, fetching } = error as StatementError;
        entry.error = { message, code, offset, fetching };
        throw error;
      } finally {
        if (request.binds.length) entry.binds = Object.fromEntries(request.binds.map((bind) => [bind.name, bind.value]));
      }
    },
    async outputLines() {
      const lines = await database.outputLines();
      tape.push({ call: "outputLines", lines });
      return lines;
    },
    ...rest(database),
  };
}

function rest(database: Rest): Rest {
  return {
    enableOutput: (size) => database.enableOutput(size),
    disableOutput: () => database.disableOutput(),
    setModule: (module) => database.setModule(module),
    commit: () => database.commit(),
    rollback: () => database.rollback(),
    break: () => database.break(),
  };
}

export const silent: Rest = {
  enableOutput: async () => {},
  disableOutput: async () => {},
  setModule: async () => {},
  commit: async () => {},
  rollback: async () => {},
  break: async () => {},
};

/** Answers from a tape. A statement other than the recorded one is an error. */
export function replaying(tape: Tape): Database {
  let at = 0;
  return {
    async execute({ text, sink, binds }: ExecuteRequest) {
      const entry = tape[at++];
      if (entry?.call !== "execute" || !isDeepStrictEqual(entry.text, text)) {
        throw new Error(`call ${at}: the script runs ${JSON.stringify(text)}, the tape has ${JSON.stringify(entry)}`);
      }
      if (entry.columns) sink.columns(entry.columns);
      for (const row of entry.rows ?? []) sink.row(row);
      for (const bind of binds) bind.value = entry.binds?.[bind.name] ?? null;
      if (entry.error) {
        const { message, code, offset, fetching } = entry.error;
        throw new StatementError(message, code, offset, fetching);
      }
      return entry.done!;
    },
    async outputLines() {
      const entry = tape[at++];
      if (entry?.call !== "outputLines") throw new Error(`call ${at}: the script reads DBMS_OUTPUT, the tape does not`);
      return entry.lines;
    },
    ...silent,
  };
}
