# The SQL*Plus engine

Runs this repository's own SQL*Plus drivers (`report/*.sql`, `doctor.sql`, the drills, `elk/export_capacity.sql`, `install.sql`) over the node-oracledb thin driver. No Oracle client on the machine that runs the app.

The contract is byte parity: for the same schema and arguments the spool files equal what `sqlplus` 19c writes, apart from clock values. `app/dev/sqlplus_parity.sh` proves it against a real `sqlplus`.

## Use

```ts
import { runScript } from "./sqlplus/index.ts";

const connection = await oracledb.getConnection(login); // not from a pool, see below
try {
  const result = await runScript({
    connection,
    root: "/srv/awr-capacity-forecast",
    script: "report/report.sql",
    args: ["-", "-", "-", "ECOMPRD", "-", "SNAPSHOT"],
    outDir: "/var/lib/app/run-17",
    onOutput: (chunk) => log(chunk),
    signal,
  });
} finally {
  await connection.close();
}
```

- It resolves however the script ends: `exitCode` is the status `sqlplus` would leave, `errors` the `ORA-` / `SP2-` / `AWRCAP-ERROR:` lines (also those printed under `TERMOUT OFF`), `spooled` the files. A script without `WHENEVER SQLERROR EXIT` can fail and still exit 0, so check `errors` too.
- It rejects when the session is lost, when a spool file cannot be written, and with an `AbortError` when `signal` fires. An abort breaks the running call and rolls back.
- A script changes its session (NLS settings, `CLIENT_INFO`, module). Close the connection afterwards; do not return it to a pool.
- The end of the script and `EXIT` commit, as in `sqlplus`.

## What a script may touch

- `@` / `@@` read files inside `root` only, links resolved.
- `SPOOL` and `HOST mkdir -p` write inside `outDir` only, links resolved.
- `HOST` starts no process. `HOST mkdir -p <dir>` and `HOST sh report/csv_tidy.sh <dir>` are functions in `host.ts`. Anything else is an error line and an OS error for `WHENEVER OSERROR`.

The database side has no such limit: a script does what its login may do.

## Files

| File | Holds |
| --- | --- |
| `index.ts`, `run.ts` | `runScript`, and `runOn` for any `Database` |
| `interpreter.ts` | the loop: read a line, run a command or a statement, print the result |
| `commands.ts`, `settings.ts`, `columns.ts`, `breaks.ts` | the tables of commands, `SET`, `COLUMN` and `BREAK` options |
| `input.ts`, `statements.ts`, `scanner.ts`, `substitution.ts` | the include stack, where a statement ends, words of a command, `&` variables |
| `report-printer.ts`, `csv-printer.ts`, `wrap.ts`, `number-format.ts` | pages and columns, `MARKUP CSV`, wrapping and tabs, number models |
| `session.ts`, `output.ts`, `sandbox.ts`, `host.ts` | state of a run, terminal and spool, the two directories, `HOST` |
| `database.ts`, `oracle-database.ts` | what the engine needs from a database, and node-oracledb behind it |
| `sql-text.ts`, `messages.ts` | bind names and feedback of a statement, message texts |

A new command, `SET` option or `COLUMN` option is a row in its table.

## Not supported

What this engine does not do is an error line, on the terminal and in `errors`. A command that `sqlplus` knows and this engine leaves out prints `SP2-0738: Restricted command "..." not available`. Any other command or option prints what `sqlplus` prints for one it does not know (`SP2-0042`, `SP2-0734`, `SP2-0158`). `test/unit/sqlplus.statements.test.ts` checks every command and option the drivers use against the tables.

- Commands: `ACCEPT`, `COMPUTE`, `CONNECT`, `COPY`, `DESCRIBE`, `PAUSE`, `SHOW`, `STORE`, `TTITLE` / `BTITLE`, `REPHEADER` / `REPFOOTER`, `XQUERY`, the buffer editing commands and the instance commands. `COLUMN`, `BREAK` and `VARIABLE` without arguments (they list) as well.
- Options: `COLUMN ... ALIAS`, `LIKE`, `ENTMAP`; `SET` options outside the table in `settings.ts`, `AUTOTRACE` and `MARKUP HTML` among them.
- Number models with `L`, `C`, `U`, `V`, `X` or `RN`. Columns that are objects or cursors.
- A substitution variable nobody defined is an error, as in `sqlplus` with no terminal. Nothing prompts.

Known differences to `sqlplus` 19.27, none of them met by the drivers:

- Output is UTF-8. `sqlplus` converts to its client character set (`?` for what does not fit).
- node-oracledb builds a `DATE` in this process's local time. A value inside the hour that clock skips in spring shows an hour later. Start the app with `TZ=UTC` and there is no such hour.
- A `TIMESTAMP WITH TIME ZONE` shows in the session's time zone, not its own. Timestamps have milliseconds, not microseconds.
- The module is node-oracledb's until the script sets `APPINFO`; `_USER` and the other predefined variables do not exist.
- A query under `MARKUP CSV` that fails after its first rows prints those rows. `sqlplus` prints none.

## Tests

- `cd app && node --test test/unit/sqlplus*.test.ts` needs no database. `test/unit/sqlplus/<name>/` holds a script, what `sqlplus` 19.27 printed for it (`expected/`) and the database's recorded answers (`tape.json`).
- After editing such a script, or to add one, run `app/dev/sqlplus_parity.sh <SCHEMA> --fixtures`: it compares both sides and records them anew.
- `app/dev/sqlplus_parity.sh <SCHEMA>` runs the drivers on both sides. It only reads. `--only '^text'` picks cases; the ones `--list` marks live take minutes and about 1 GB of PGA each.
