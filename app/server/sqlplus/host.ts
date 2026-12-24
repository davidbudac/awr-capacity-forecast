import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox } from "./sandbox.ts";
import { words } from "./scanner.ts";

/** What report/csv_tidy.sh does: no empty first line, no SNAP_RUN_ID column of a SNAPSHOT file. */
export function tidyCsv(text: string): string {
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines[0] === "") lines.shift();
  if (!lines.length) return "";
  const snapshot = lines[0]!.startsWith('"SNAP_RUN_ID",');
  const kept = snapshot ? lines.map((line) => line.replace(/^(?:"SNAP_RUN_ID"|"?[0-9]+"?),/, "")) : lines;
  return `${kept.join("\n")}\n`;
}

function tidyDirectory(outDir: Sandbox, name: string): string[] {
  const directory = outDir.resolve(name);
  if (!directory) return [`AWRCAP-ERROR: CSV post-processing failed for ${name}`];
  const errors: string[] = [];
  for (const file of readdirSync(directory).filter((entry) => entry.endsWith(".csv")).sort()) {
    const path = join(directory, file);
    try {
      writeFileSync(`${path}.tmp`, tidyCsv(readFileSync(path, "latin1")), "latin1");
      renameSync(`${path}.tmp`, path);
    } catch {
      errors.push(`AWRCAP-ERROR: CSV post-processing failed for ${name}/${file}`);
    }
  }
  return errors;
}

interface HostCommand {
  readonly words: readonly string[];
  /** Runs on the one argument that follows the words; returns the lines it prints. */
  readonly run: (outDir: Sandbox, argument: string) => string[];
}

const HOST_COMMANDS: readonly HostCommand[] = [
  {
    words: ["mkdir", "-p"],
    run: (outDir, name) =>
      outDir.makeDirectory(name) ? [] : [`AWRCAP-ERROR: cannot create directory ${name}`],
  },
  { words: ["sh", "report/csv_tidy.sh"], run: tidyDirectory },
];

/** HOST is not a shell: exactly the two commands the drivers use. Null = not one of them. */
export function runHost(command: string, outDir: Sandbox): string[] | null {
  const given = words(command);
  const argument = given.at(-1);
  const known = HOST_COMMANDS.find(
    (host) => given.length === host.words.length + 1 && host.words.every((word, at) => word === given[at]),
  );
  return known && argument !== undefined ? known.run(outDir, argument) : null;
}
