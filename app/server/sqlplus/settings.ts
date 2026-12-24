import { messages } from "./messages.ts";
import { compileNumberFormat, type NumberFormat } from "./number-format.ts";
import { findByName, type Scanner } from "./scanner.ts";

export type OutputFormat = "WRAPPED" | "WORD_WRAPPED" | "TRUNCATED";

export interface CsvMarkup {
  readonly on: boolean;
  readonly delimiter: string;
  readonly quote: boolean;
  /** PAGESIZE from before CSV ON, which ignores it; CSV OFF brings it back. */
  readonly pageSizeBefore: number;
}

export interface Settings {
  /** Replaced, never mutated: a new object means the session has to be told. */
  appInfo: { readonly text: string | null; readonly on: boolean };
  arraySize: number;
  colSep: string;
  concat: string | null;
  define: string | null;
  escape: string | null;
  /** Rows from which "n rows selected." prints; null = OFF. */
  feedback: number | null;
  heading: boolean;
  headSep: string | null;
  lineSize: number;
  long: number;
  longChunkSize: number;
  csv: CsvMarkup;
  newPage: number | "NONE";
  nullText: string;
  numFormat: NumberFormat | null;
  numWidth: number;
  pageSize: number;
  recSep: "WRAPPED" | "EACH" | "OFF";
  recSepChar: string;
  /** Replaced, never mutated, like `appInfo`. */
  serverOutput: { readonly on: boolean; readonly format: OutputFormat; readonly size: number | null };
  sqlBlankLines: boolean;
  tab: boolean;
  termOut: boolean;
  timing: boolean;
  trimOut: boolean;
  trimSpool: boolean;
  underline: string | null;
  verify: boolean;
  wrap: boolean;
}

export function defaultSettings(): Settings {
  return {
    appInfo: { text: null, on: false },
    arraySize: 15,
    colSep: " ",
    concat: ".",
    define: "&",
    escape: null,
    feedback: 6,
    heading: true,
    headSep: "|",
    lineSize: 80,
    long: 80,
    longChunkSize: 80,
    csv: { on: false, delimiter: ",", quote: true, pageSizeBefore: 14 },
    newPage: 1,
    nullText: "",
    numFormat: null,
    numWidth: 10,
    pageSize: 14,
    recSep: "WRAPPED",
    recSepChar: " ",
    serverOutput: { on: false, format: "WORD_WRAPPED", size: null },
    sqlBlankLines: false,
    tab: true,
    termOut: true,
    timing: false,
    trimOut: true,
    trimSpool: false,
    underline: "-",
    verify: true,
    wrap: true,
  };
}

/** Consumes an option's value; returns the error line when it is not acceptable. */
type Apply = (settings: Settings, args: Scanner) => string | undefined;

interface SetOption {
  readonly name: string;
  readonly minimum: number;
  readonly apply: Apply;
}

/** Settings whose type is exactly V. */
type KeysOf<V> = {
  [K in keyof Settings]: [Settings[K], V] extends [V, Settings[K]] ? K : never;
}[keyof Settings];

function readToggle(args: Scanner): boolean | undefined {
  const word = args.take((w) => w === "ON" || w === "OFF");
  return word === undefined ? undefined : word === "ON";
}

function toggle(name: string, minimum: number, key: KeysOf<boolean>): SetOption {
  const apply: Apply = (settings, args) => {
    const on = readToggle(args);
    if (on === undefined) return messages.onOrOff(name.toLowerCase());
    settings[key] = on;
    return undefined;
  };
  return { name, minimum, apply };
}

function readInteger(option: string, args: Scanner, low: number, high: number): number | string {
  const text = args.next()?.text;
  if (text === undefined || !/^[+-]?\d+$/.test(text)) return messages.notANumber(option);
  const value = Number(text);
  return value < low || value > high ? messages.outOfRange(option, text, low, high) : value;
}

function integer(name: string, minimum: number, key: KeysOf<number>, low: number, high: number): SetOption {
  const apply: Apply = (settings, args) => {
    const value = readInteger(name.toLowerCase(), args, low, high);
    if (typeof value === "string") return value;
    settings[key] = value;
    return undefined;
  };
  return { name, minimum, apply };
}

/** ON (the default character), OFF, or one character. */
function character(name: string, minimum: number, key: KeysOf<string | null>, standard: string): SetOption {
  const apply: Apply = (settings, args) => {
    const token = args.next();
    if (!token) return messages.setNeedsArgument;
    const word = token.quoted ? "" : token.text.toUpperCase();
    if (word === "ON") settings[key] = standard;
    else if (word === "OFF") settings[key] = null;
    else if (token.text.length === 1) settings[key] = token.text;
    else return messages.tooLong(token.raw, 1);
    return undefined;
  };
  return { name, minimum, apply };
}

function text(name: string, minimum: number, key: KeysOf<string>, longest = Infinity): SetOption {
  const apply: Apply = (settings, args) => {
    const token = args.next();
    if (!token) return messages.setNeedsArgument;
    if (token.text.length > longest) return messages.tooLong(token.raw, longest);
    settings[key] = token.text;
    return undefined;
  };
  return { name, minimum, apply };
}

/** Options that only concern an interactive terminal: accepted with their value, no effect here. */
function interactive(name: string, minimum: number): SetOption {
  const apply: Apply = (_settings, args) => (args.next() ? undefined : messages.setNeedsArgument);
  return { name, minimum, apply };
}

const LONGEST_MODULE = 48;

const applyAppInfo: Apply = (settings, args) => {
  const token = args.next();
  if (!token) return messages.setNeedsArgument;
  const word = token.quoted ? "" : token.text.toUpperCase();
  if (token.text.length > LONGEST_MODULE) return messages.tooLong(token.raw, LONGEST_MODULE);
  const isToggle = word === "ON" || word === "OFF";
  settings.appInfo = { text: isToggle ? null : token.text, on: word !== "OFF" };
  return undefined;
};

const applyFeedback: Apply = (settings, args) => {
  const token = args.next();
  const word = token?.text.toUpperCase() ?? "";
  if (word === "ON") settings.feedback = 1;
  else if (word === "OFF" || word === "0") settings.feedback = null;
  else if (/^\d+$/.test(word)) settings.feedback = Number(word);
  else return `${messages.unknownOption("SET", token?.text ?? "")}\nUsage: SET FEEDBACK {n | ON | OFF | ONLY} [SQL_ID]`;
  return undefined;
};

const applyMarkup: Apply = (settings, args) => {
  if (!args.take((w) => w === "CSV")) return messages.unknownOption("SET MARKUP", args.next()?.text ?? "");
  const on = readToggle(args);
  if (on === undefined) return messages.onOrOff("markup csv");
  let { delimiter, quote } = settings.csv;
  for (;;) {
    if (args.take((w) => w.length >= 5 && "DELIMITER".startsWith(w))) {
      const token = args.next();
      if (!token) return messages.setNeedsArgument;
      delimiter = token.text;
    } else if (args.take((w) => w === "QUOTE")) {
      const value = readToggle(args);
      if (value === undefined) return messages.onOrOff("quote");
      quote = value;
    } else break;
  }
  const pageSizeBefore = settings.csv.on ? settings.csv.pageSizeBefore : settings.pageSize;
  if (settings.csv.on && !on) settings.pageSize = pageSizeBefore;
  settings.csv = on ? { on, delimiter, quote, pageSizeBefore } : defaultSettings().csv;
  return undefined;
};

const applyNewPage: Apply = (settings, args) => {
  if (args.take((w) => w === "NONE")) {
    settings.newPage = "NONE";
    return undefined;
  }
  const value = readInteger("newpage", args, 0, 999);
  if (typeof value === "string") return value;
  settings.newPage = value;
  return undefined;
};

const applyNumFormat: Apply = (settings, args) => {
  const token = args.next();
  if (!token) return messages.setNeedsArgument;
  const format = token.text === "" ? null : compileNumberFormat(token.text);
  if (token.text !== "" && !format) return messages.illegalFormat(token.text);
  settings.numFormat = format;
  return undefined;
};

const RECORD_SEPARATORS = ["WRAPPED", "EACH", "OFF"] as const;

const applyRecSep: Apply = (settings, args) => {
  const word = args.next()?.text.toUpperCase() ?? "";
  const value = RECORD_SEPARATORS.find((name) => name === word || (word.length >= 2 && name.startsWith(word)));
  if (!value) return messages.unknownOption("RECSEP", word);
  settings.recSep = value;
  return undefined;
};

const OUTPUT_FORMATS: readonly { name: string; minimum: number; format: OutputFormat }[] = [
  { name: "WRAPPED", minimum: 3, format: "WRAPPED" },
  { name: "WORD_WRAPPED", minimum: 3, format: "WORD_WRAPPED" },
  { name: "TRUNCATED", minimum: 3, format: "TRUNCATED" },
];

const applyServerOutput: Apply = (settings, args) => {
  const on = readToggle(args);
  if (on === undefined) return messages.onOrOff("serveroutput");
  let { format, size } = settings.serverOutput;
  for (;;) {
    if (args.take((w) => w === "SIZE")) {
      if (args.take((w) => w.length >= 3 && "UNLIMITED".startsWith(w))) size = null;
      else {
        const value = readInteger("serveroutput size", args, 2000, 1000000);
        if (typeof value === "string") return value;
        size = value;
      }
    } else if (args.take((w) => w.length >= 3 && "FORMAT".startsWith(w))) {
      const word = args.next()?.text ?? "";
      const found = findByName(OUTPUT_FORMATS, word);
      if (!found) return messages.unknownOption("SERVEROUTPUT", word);
      format = found.format;
    } else break;
  }
  settings.serverOutput = { on, format, size };
  return undefined;
};

const MAX_LONG = 2_000_000_000;

const SET_OPTIONS: readonly SetOption[] = [
  { name: "APPINFO", minimum: 4, apply: applyAppInfo },
  integer("ARRAYSIZE", 5, "arraySize", 1, 5000),
  text("COLSEP", 6, "colSep"),
  character("CONCAT", 3, "concat", "."),
  character("DEFINE", 3, "define", "&"),
  interactive("ECHO", 4),
  character("ESCAPE", 3, "escape", "\\"),
  { name: "FEEDBACK", minimum: 4, apply: applyFeedback },
  interactive("FLUSH", 3),
  toggle("HEADING", 3, "heading"),
  character("HEADSEP", 5, "headSep", "|"),
  integer("LINESIZE", 3, "lineSize", 1, 32767),
  integer("LONG", 4, "long", 1, MAX_LONG),
  integer("LONGCHUNKSIZE", 5, "longChunkSize", 1, MAX_LONG),
  { name: "MARKUP", minimum: 4, apply: applyMarkup },
  { name: "NEWPAGE", minimum: 4, apply: applyNewPage },
  text("NULL", 4, "nullText", 50),
  { name: "NUMFORMAT", minimum: 4, apply: applyNumFormat },
  integer("NUMWIDTH", 3, "numWidth", 2, 128),
  integer("PAGESIZE", 5, "pageSize", 0, 50000),
  { name: "RECSEP", minimum: 6, apply: applyRecSep },
  text("RECSEPCHAR", 7, "recSepChar", 1),
  { name: "SERVEROUTPUT", minimum: 9, apply: applyServerOutput },
  toggle("SQLBLANKLINES", 5, "sqlBlankLines"),
  interactive("SQLNUMBER", 4),
  interactive("SQLPROMPT", 4),
  toggle("TAB", 3, "tab"),
  toggle("TERMOUT", 4, "termOut"),
  interactive("TIME", 4),
  toggle("TIMING", 4, "timing"),
  toggle("TRIMOUT", 4, "trimOut"),
  toggle("TRIMSPOOL", 5, "trimSpool"),
  character("UNDERLINE", 3, "underline", "-"),
  toggle("VERIFY", 3, "verify"),
  toggle("WRAP", 3, "wrap"),
];

/** Applies `SET <args>`, several option/value pairs. Stops at the first it cannot apply and returns the error text. */
export function applySet(settings: Settings, args: Scanner): string | undefined {
  if (args.done) return messages.setNeedsArgument;
  for (let token = args.next(); token; token = args.next()) {
    const option = findByName(SET_OPTIONS, token.text);
    if (!option) return messages.unknownOption("SET", token.text);
    const error = option.apply(settings, args);
    if (error) return error;
  }
  return undefined;
}
