import type { Columns } from "./columns.ts";
import type { Cell, ResultColumn, RowSink } from "./database.ts";
import type { Output } from "./output.ts";
import { formatNumber } from "./report-printer.ts";
import type { Settings } from "./settings.ts";

type CsvField = (cell: Cell) => string;

/** SET MARKUP CSV ON: one header line and one record per row, no pages and no padding. */
export class CsvPrinter implements RowSink {
  readonly #settings: Settings;
  readonly #formats: Columns;
  readonly #output: Output;
  #header = "";
  #fields: CsvField[] = [];
  #rows = 0;

  constructor(settings: Settings, formats: Columns, output: Output) {
    this.#settings = settings;
    this.#formats = formats;
    this.#output = output;
  }

  columns(columns: readonly ResultColumn[]): void {
    this.#header = columns.map((column) => this.#quote(this.#heading(column))).join(this.#settings.csv.delimiter);
    this.#fields = columns.map((column) => this.#field(column));
  }

  row(cells: readonly Cell[]): void {
    if (this.#rows++ === 0 && this.#settings.heading) {
      this.#output.line();
      this.#output.line(this.#header);
    }
    this.#output.line(this.#fields.map((field, at) => field(cells[at] ?? null)).join(this.#settings.csv.delimiter));
  }

  end(): void {}

  /** NOPRINT columns stay in the file, under an empty heading. */
  #heading(column: ResultColumn): string {
    const format = this.#formats.find(column.name);
    return format.hidden ? "" : (format.heading?.[0] ?? column.name);
  }

  #quote(text: string): string {
    return this.#settings.csv.quote ? `"${text.replaceAll('"', '""')}"` : text;
  }

  #field(column: ResultColumn): CsvField {
    const { numWidth, long, nullText } = this.#settings;
    const none = this.#formats.find(column.name).nullText ?? nullText;
    if (column.kind === "number" || column.kind === "double") {
      const format = this.#formats.find(column.name).number ?? this.#settings.numFormat;
      return (cell) => {
        if (cell === null) return none;
        const text = formatNumber(cell, column.kind, format, numWidth).trim();
        return format ? this.#quote(text) : text;
      };
    }
    return (cell) => (cell === null ? none && this.#quote(none) : this.#quote(column.kind === "lob" ? cell.slice(0, long) : cell));
  }
}
