import { closeSync, openSync, writeSync } from "node:fs";
import type { Settings } from "./settings.ts";
import { tabify } from "./wrap.ts";

const FLUSH_AT = 64 * 1024;
const ERROR_LINE = /^(?:ORA-|SP2-|AWRCAP-ERROR:)/;

class SpoolFile {
  readonly name: string;
  readonly #descriptor: number;
  #pending: string[] = [];
  #size = 0;

  constructor(name: string, path: string, append: boolean) {
    this.name = name;
    this.#descriptor = openSync(path, append ? "a" : "w");
  }

  write(text: string): void {
    this.#pending.push(text);
    this.#size += text.length;
    if (this.#size >= FLUSH_AT) this.#flush();
  }

  close(): void {
    this.#flush();
    closeSync(this.#descriptor);
  }

  #flush(): void {
    const bytes = Buffer.from(this.#pending.join(""));
    for (let at = 0; at < bytes.length; ) at += writeSync(this.#descriptor, bytes, at);
    this.#pending = [];
    this.#size = 0;
  }
}

/** Where lines go: the terminal (TERMOUT, TRIMOUT, TAB) and the spool file (TRIMSPOOL). */
export class Output {
  readonly errors: string[] = [];
  readonly #settings: Settings;
  readonly #terminal: (chunk: string) => void;
  #spool: SpoolFile | null = null;
  #formFeed = "";

  constructor(settings: Settings, terminal: (chunk: string) => void) {
    this.#settings = settings;
    this.#terminal = terminal;
  }

  get spoolName(): string | null {
    return this.#spool?.name ?? null;
  }

  /** False when nobody sees what is written, so a query need not be laid out. */
  get visible(): boolean {
    return this.#settings.termOut || this.#spool !== null;
  }

  openSpool(name: string, path: string, append: boolean): void {
    this.closeSpool();
    this.#spool = new SpoolFile(name, path, append);
  }

  closeSpool(): void {
    const spool = this.#spool;
    this.#spool = null;
    spool?.close();
  }

  /** SET NEWPAGE 0: a form feed in front of the next line. */
  formFeed(): void {
    this.#formFeed = "\f";
  }

  /** A line without padding: PROMPT, feedback, errors, page separators. */
  line(text = ""): void {
    this.#write(text, text);
  }

  /** A line of a query or of DBMS_OUTPUT: as wide as LINESIZE where trimming is off. */
  paddedLine(text: string): void {
    const { lineSize, trimOut, trimSpool } = this.#settings;
    const trimmed = text.replace(/ +$/, "");
    const padded = trimOut && trimSpool ? trimmed : trimmed.padEnd(lineSize);
    this.#write(trimOut ? trimmed : padded, trimSpool ? trimmed : padded);
  }

  /** A line whose own trailing blanks TRIMOUT and TRIMSPOOL remove. */
  trimmedLine(text: string): void {
    const { trimOut, trimSpool } = this.#settings;
    const trimmed = text.trimEnd();
    this.#write(trimOut ? trimmed : text, trimSpool ? trimmed : text);
  }

  /** A line SET TAB leaves alone. */
  rawLine(text: string): void {
    this.#write(text, text, false);
  }

  #write(terminal: string, spool: string, tabs = this.#settings.tab): void {
    if (ERROR_LINE.test(spool)) this.errors.push(spool.trimEnd());
    const prefix = this.#formFeed;
    this.#formFeed = "";
    if (this.#settings.termOut) {
      this.#terminal(`${prefix}${tabs ? terminal.split("\n").map(tabify).join("\n") : terminal}\n`);
    }
    this.#spool?.write(`${prefix}${spool}\n`);
  }
}
