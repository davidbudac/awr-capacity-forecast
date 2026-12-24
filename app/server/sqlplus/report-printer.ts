import type { Breaks } from "./breaks.ts";
import type { ColumnFormat, Columns, Justification } from "./columns.ts";
import type { Cell, ResultColumn, RowSink } from "./database.ts";
import { formatDefault, formatDouble, parseDecimal, type NumberFormat } from "./number-format.ts";
import type { Output } from "./output.ts";
import type { OutputFormat, Settings } from "./settings.ts";
import { truncate, wrapHard, wrapWords } from "./wrap.ts";

const TIMESTAMP_WIDTH = 75;

const WRAPPERS: Readonly<Record<OutputFormat, (text: string, width: number) => string[]>> = {
  WRAPPED: wrapHard,
  WORD_WRAPPED: wrapWords,
  TRUNCATED: truncate,
};

export function formatNumber(cell: string, kind: ResultColumn["kind"], format: NumberFormat | null, width: number): string {
  if (kind === "double" && !format) return formatDouble(cell, width);
  const value = parseDecimal(cell);
  if (!value) return cell;
  return format ? format.format(value) : formatDefault(value, width);
}

function justify(text: string, width: number, side: Justification): string {
  const cut = text.slice(0, width);
  if (side === "LEFT") return cut.padEnd(width);
  if (side === "RIGHT") return cut.padStart(width);
  return cut.padStart(cut.length + Math.floor((width - cut.length) / 2)).padEnd(width);
}

/** One column of the report: how wide it is and how its values print. */
interface LaidColumn {
  readonly index: number;
  readonly name: string;
  readonly width: number;
  readonly heading: readonly string[];
  readonly headingSide: Justification;
  readonly foldBefore: boolean;
  readonly foldAfter: boolean;
  readonly lines: (cell: Cell) => string[];
}

function isNumeric(column: ResultColumn): boolean {
  return column.kind === "number" || column.kind === "double";
}

function naturalWidth(column: ResultColumn, settings: Settings): number {
  switch (column.kind) {
    case "lob":
      return Math.min(settings.long, settings.longChunkSize);
    case "timestamp":
      return TIMESTAMP_WIDTH;
    default:
      return Math.max(1, column.size);
  }
}

function layColumn(index: number, column: ResultColumn, format: ColumnFormat, settings: Settings): LaidColumn {
  const heading = format.heading ?? [column.name];
  const wrap = WRAPPERS[format.wrap ?? (settings.wrap ? "WRAPPED" : "TRUNCATED")];
  const nullText = format.nullText ?? settings.nullText;
  const numeric = isNumeric(column);
  const numberFormat = format.number ?? settings.numFormat;
  const wanted = numeric
    ? Math.max(numberFormat?.width ?? settings.numWidth, ...heading.map((line) => line.length))
    : (format.width ?? naturalWidth(column, settings));
  const width = Math.min(wanted, settings.lineSize);
  const lines = (cell: Cell): string[] => {
    if (cell === null) return wrap(nullText, width).map((line) => line.padEnd(width));
    if (!numeric) {
      const text = column.kind === "lob" ? cell.slice(0, settings.long) : cell;
      return wrap(text, width).map((line) => line.padEnd(width));
    }
    if (format.width !== undefined) return ["#".repeat(width)];
    const text = formatNumber(cell, column.kind, numberFormat, settings.numWidth);
    return [numberFormat?.alignLeft ? text.padEnd(width) : text.padStart(width)];
  };
  return {
    index,
    name: column.name.toUpperCase(),
    width,
    heading,
    headingSide: format.justify ?? (numeric ? "RIGHT" : "LEFT"),
    foldBefore: format.foldBefore ?? false,
    foldAfter: format.foldAfter ?? false,
    lines,
  };
}

/** Packs columns into display lines no wider than LINESIZE, broken at every fold. */
function packLines(columns: readonly LaidColumn[], settings: Settings): LaidColumn[][] {
  const packed: LaidColumn[][] = [];
  let used = 0;
  for (const column of columns) {
    const last = packed.at(-1);
    const wider = used + settings.colSep.length + column.width;
    const folded = column.foldBefore || last?.at(-1)?.foldAfter;
    if (last && !folded && wider <= settings.lineSize) {
      last.push(column);
      used = wider;
    } else {
      packed.push([column]);
      used = column.width;
    }
  }
  return packed;
}

function headingBlock(columns: readonly LaidColumn[], settings: Settings): string[] {
  const height = Math.max(...columns.map((column) => column.heading.length));
  const block: string[] = [];
  for (let row = 0; row < height; row++) {
    block.push(
      columns
        .map((column) => {
          const line = column.heading[row - (height - column.heading.length)] ?? "";
          return justify(line, column.width, column.headingSide);
        })
        .join(settings.colSep),
    );
  }
  const { underline } = settings;
  if (underline !== null) block.push(columns.map((column) => underline.repeat(column.width)).join(settings.colSep));
  return block;
}

interface ActiveBreak {
  readonly index: number;
  readonly skip: number | "PAGE";
  readonly duplicates: boolean;
  last: Cell | undefined;
}

/** Prints a query as SQL*Plus pages: headings, wrapped columns, breaks, record separators. */
export class ReportPrinter implements RowSink {
  readonly #settings: Settings;
  readonly #formats: Columns;
  readonly #breaks: Breaks;
  readonly #output: Output;
  #packed: LaidColumn[][] = [];
  #headings: string[] = [];
  #active: ActiveBreak[] = [];
  /** Lines on the current page; at PAGESIZE the next line starts a page. */
  #used = Number.POSITIVE_INFINITY;
  #pageEmpty = false;
  /** A page began since the last row did, so break columns show their value again. */
  #topOfPage = true;
  #rows = 0;

  constructor(settings: Settings, formats: Columns, breaks: Breaks, output: Output) {
    this.#settings = settings;
    this.#formats = formats;
    this.#breaks = breaks;
    this.#output = output;
  }

  columns(columns: readonly ResultColumn[]): void {
    const shown: LaidColumn[] = [];
    columns.forEach((column, index) => {
      const format = this.#formats.find(column.name);
      if (!format.hidden) shown.push(layColumn(index, column, format, this.#settings));
    });
    this.#packed = packLines(shown, this.#settings);
    if (this.#settings.heading) {
      this.#headings = shown.length ? this.#packed.flatMap((line) => headingBlock(line, this.#settings)) : [""];
    }
    this.#active = this.#breaks.columns.flatMap(({ name, skip, duplicates }) => {
      const index = columns.findIndex((column) => column.name.toUpperCase() === name);
      return index < 0 ? [] : [{ index, skip, duplicates, last: undefined }];
    });
  }

  row(cells: readonly Cell[]): void {
    const changed = this.#rows > 0 ? this.#active.findIndex((item) => item.last !== cells[item.index]) : -1;
    if (changed >= 0) this.#skip(changed);
    this.#startPageWhenFull();
    const repeated = new Set(
      this.#active
        .filter((item, level) => !item.duplicates && !this.#topOfPage && (changed < 0 || level < changed))
        .map((item) => item.index),
    );
    this.#topOfPage = false;
    let height = 0;
    for (const line of this.#packed) height += this.#printLine(line, cells, repeated);
    if (!this.#packed.length) this.#print("");
    this.#separate(height > 1);
    for (const item of this.#active) item.last = cells[item.index] ?? null;
    this.#rows++;
    if (this.#breaks.row) this.#skipLines(this.#breaks.row.skip);
  }

  /** After the last row every break fires once more, but starts no page of its own. */
  end(): void {
    if (this.#rows === 0) return;
    const { pageSize } = this.#settings;
    for (const { skip } of this.#active) {
      for (let line = 0; skip !== "PAGE" && line < skip; line++) {
        if (pageSize === 0 || this.#used < pageSize) this.#print("");
      }
    }
  }

  #printLine(columns: readonly LaidColumn[], cells: readonly Cell[], repeated: ReadonlySet<number>): number {
    const blocks = columns.map((column) => (repeated.has(column.index) ? [] : column.lines(cells[column.index] ?? null)));
    const height = Math.max(1, ...blocks.map((block) => block.length));
    for (let row = 0; row < height; row++) {
      const parts = columns.map((column, at) => blocks[at]?.[row] ?? " ".repeat(column.width));
      this.#print(parts.join(this.#settings.colSep));
    }
    return height;
  }

  #separate(wrapped: boolean): void {
    const { recSep, recSepChar, lineSize } = this.#settings;
    if (recSep === "EACH" || (recSep === "WRAPPED" && wrapped)) this.#print(recSepChar.repeat(lineSize));
  }

  #skip(from: number): void {
    let lines = 0;
    let page = false;
    for (const item of this.#active.slice(from)) {
      if (item.skip === "PAGE") page = true;
      else lines += item.skip;
    }
    this.#skipLines(lines);
    if (page) this.#skipLines("PAGE");
  }

  #skipLines(skip: number | "PAGE"): void {
    if (skip === "PAGE") this.#used = Number.POSITIVE_INFINITY;
    else for (let line = 0; line < skip; line++) this.#print("");
  }

  #print(text: string): void {
    this.#startPageWhenFull();
    this.#output.paddedLine(text);
    this.#used++;
    this.#pageEmpty = false;
  }

  #startPageWhenFull(): void {
    const { pageSize, newPage } = this.#settings;
    if (pageSize === 0 || this.#used < pageSize || this.#pageEmpty) return;
    this.#used = 0;
    this.#pageEmpty = true;
    this.#topOfPage = true;
    if (newPage === 0) this.#output.formFeed();
    else if (newPage !== "NONE") {
      for (let line = 0; line < newPage; line++) this.#output.line();
      this.#used += newPage;
    }
    if (this.#used + this.#headings.length >= pageSize) return;
    for (const heading of this.#headings) this.#output.paddedLine(heading);
    this.#used += this.#headings.length;
  }
}
