import type { Database } from "./database.ts";
import { interpret } from "./interpreter.ts";
import { Sandbox } from "./sandbox.ts";
import { Session } from "./session.ts";
import type { RunScriptOptions, RunScriptResult } from "./types.ts";

function abortError(signal: AbortSignal): DOMException {
  const error = new DOMException("The script was stopped", "AbortError");
  error.cause = signal.reason;
  return error;
}

/** `runScript` over any database, so tests can answer for one. */
export async function runOn(database: Database, options: Omit<RunScriptOptions, "connection">): Promise<RunScriptResult> {
  const { signal } = options;
  if (signal?.aborted) throw abortError(signal);
  const session = new Session({
    database,
    root: new Sandbox(options.root),
    outDir: new Sandbox(options.outDir),
    script: options.script,
    onOutput: options.onOutput ?? (() => {}),
  });
  for (const [name, value] of Object.entries(options.defines ?? {})) session.define(name, value);
  options.args?.forEach((value, at) => session.define(String(at + 1), value));

  const stop = () => void database.break().catch(() => {});
  signal?.addEventListener("abort", stop, { once: true });
  const checkAborted = () => {
    if (signal?.aborted) throw abortError(signal);
  };
  try {
    session.open(options.script);
    await interpret(session, checkAborted);
    checkAborted();
    if (session.exit?.end === "ROLLBACK") await database.rollback();
    else await database.commit();
  } catch (error) {
    await database.rollback().catch(() => {});
    checkAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
    session.output.closeSpool();
  }
  return {
    exitCode: session.exit?.code ?? 0,
    spooled: session.spooled,
    errors: session.output.errors,
    defines: new Map([...session.defines].map(([name, { text }]) => [name, text])),
  };
}
