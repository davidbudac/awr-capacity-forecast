import { messages } from "./messages.ts";
import type { Scanner } from "./scanner.ts";

export interface BreakAction {
  /** Lines to skip; "PAGE" starts a new page. */
  readonly skip: number | "PAGE";
  readonly duplicates: boolean;
}

export interface Breaks {
  /** Outermost first. */
  readonly columns: readonly (BreakAction & { readonly name: string })[];
  readonly row: BreakAction | null;
}

export const NO_BREAKS: Breaks = { columns: [], row: null };

function readAction(args: Scanner): BreakAction {
  let skip: BreakAction["skip"] = 0;
  let duplicates = false;
  for (;;) {
    if (args.take((w) => w === "PAGE")) skip = "PAGE";
    else if (args.take((w) => w.length >= 2 && "SKIP".startsWith(w))) {
      if (args.take((w) => w === "PAGE")) skip = "PAGE";
      else skip = Number(args.take((w) => /^\d+$/.test(w)) ?? 1);
    } else if (args.take((w) => w.length >= 3 && "DUPLICATES".startsWith(w))) duplicates = true;
    else if (args.take((w) => w.length >= 3 && "NODUPLICATES".startsWith(w))) duplicates = false;
    else return { skip, duplicates };
  }
}

/** Parses `ON <column> [SKIP n|PAGE] [DUP] ON ...`; a string is the error line. */
export function parseBreaks(args: Scanner): Breaks | string {
  const columns: (BreakAction & { name: string })[] = [];
  let row: BreakAction | null = null;
  while (!args.done) {
    if (!args.take((w) => w === "ON")) return messages.unknownOption("BREAK", args.next()?.text ?? "");
    const target = args.next();
    if (!target) return messages.breakNeedsColumn;
    const action = readAction(args);
    const name = target.text.toUpperCase();
    if (!target.quoted && name === "ROW") row = action;
    else if (target.quoted || name !== "REPORT") columns.push({ name, ...action });
  }
  return { columns, row };
}
