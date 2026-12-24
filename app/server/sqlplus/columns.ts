import { messages } from "./messages.ts";
import { compileNumberFormat, type NumberFormat } from "./number-format.ts";
import { findByName, type Scanner } from "./scanner.ts";
import type { OutputFormat } from "./settings.ts";

export type Justification = "LEFT" | "CENTER" | "RIGHT";

/** What COLUMN commands said about one column name. */
export interface ColumnFormat {
  width?: number;
  number?: NumberFormat;
  /** Split at HEADSEP when the COLUMN command ran. */
  heading?: readonly string[];
  justify?: Justification;
  wrap?: OutputFormat;
  hidden?: boolean;
  foldBefore?: boolean;
  foldAfter?: boolean;
  nullText?: string;
  newValue?: string;
  oldValue?: string;
  /** COLUMN ... OFF keeps the attributes but does not apply them. */
  disabled?: boolean;
}

type ApplyColumn = (format: ColumnFormat, args: Scanner, headSep: string | null) => string | undefined;

interface ColumnOption {
  readonly name: string;
  readonly minimum: number;
  readonly apply: ApplyColumn;
}

const flag = (name: string, minimum: number, attributes: ColumnFormat): ColumnOption => ({
  name,
  minimum,
  apply: (format) => {
    Object.assign(format, attributes);
    return undefined;
  },
});

const word = (
  name: string,
  minimum: number,
  assign: (format: ColumnFormat, text: string, headSep: string | null) => void,
): ColumnOption => ({
  name,
  minimum,
  apply: (format, args, headSep) => {
    const token = args.next();
    if (!token) return messages.unknownOption("COLUMN", name);
    assign(format, token.text, headSep);
    return undefined;
  },
});

const MAX_WIDTH = 60000;

const applyFormat: ApplyColumn = (format, args) => {
  const text = args.next()?.text ?? "";
  const width = Number(/^A(\d+)$/i.exec(text)?.[1] ?? 0);
  if (width >= 1 && width <= MAX_WIDTH) {
    format.width = width;
    delete format.number;
    return undefined;
  }
  const number = compileNumberFormat(text);
  if (!number) return messages.illegalFormat(text);
  format.number = number;
  delete format.width;
  return undefined;
};

const JUSTIFICATIONS: readonly { name: Justification; minimum: number }[] = [
  { name: "LEFT", minimum: 1 },
  { name: "CENTER", minimum: 1 },
  { name: "RIGHT", minimum: 1 },
];

const applyJustify: ApplyColumn = (format, args) => {
  const text = args.next()?.text ?? "";
  const found = findByName(JUSTIFICATIONS, text);
  if (!found) return messages.unknownOption("COLUMN", text);
  format.justify = found.name;
  return undefined;
};

const COLUMN_OPTIONS: readonly ColumnOption[] = [
  { name: "FORMAT", minimum: 3, apply: applyFormat },
  word("HEADING", 3, (format, text, headSep) => (format.heading = headSep === null ? [text] : text.split(headSep))),
  { name: "JUSTIFY", minimum: 3, apply: applyJustify },
  flag("FOLD_AFTER", 6, { foldAfter: true }),
  flag("FOLD_BEFORE", 6, { foldBefore: true }),
  flag("NEWLINE", 4, { foldBefore: true }),
  flag("NOPRINT", 3, { hidden: true }),
  flag("PRINT", 3, { hidden: false }),
  word("NEW_VALUE", 5, (format, text) => (format.newValue = text)),
  word("OLD_VALUE", 5, (format, text) => (format.oldValue = text)),
  word("NULL", 3, (format, text) => (format.nullText = text)),
  flag("WRAPPED", 3, { wrap: "WRAPPED" }),
  flag("WORD_WRAPPED", 3, { wrap: "WORD_WRAPPED" }),
  flag("TRUNCATED", 3, { wrap: "TRUNCATED" }),
  flag("OFF", 3, { disabled: true }),
  flag("ON", 2, { disabled: false }),
];

/** The COLUMN definitions of a session, by name in any case. */
export class Columns {
  readonly #formats = new Map<string, ColumnFormat>();

  find(name: string): ColumnFormat {
    const format = this.#formats.get(name.toUpperCase());
    return format && !format.disabled ? format : {};
  }

  has(name: string): boolean {
    return this.#formats.has(name.toUpperCase());
  }

  clear(): void {
    this.#formats.clear();
  }

  /** `COLUMN <name> <attributes>`; attributes before a faulty one stay applied. */
  define(name: string, args: Scanner, headSep: string | null): string | undefined {
    const key = name.toUpperCase();
    if (args.take((w) => w.length >= 3 && "CLEAR".startsWith(w))) {
      return this.#formats.delete(key) ? undefined : messages.columnUndefined(name);
    }
    const format = this.#formats.get(key) ?? {};
    for (let token = args.next(); token; token = args.next()) {
      const option = findByName(COLUMN_OPTIONS, token.text);
      if (!option) return messages.unknownOption("COLUMN", token.text);
      const error = option.apply(format, args, headSep);
      if (error) return error;
      this.#formats.set(key, format);
    }
    return undefined;
  }
}
