import type { OutputFormat } from "./settings.ts";

function sliceEvery(text: string, width: number): string[] {
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += width) lines.push(text.slice(at, at + width));
  return lines;
}

/** COLUMN ... WRAPPED: a new line at the width and at every newline. */
export function wrapHard(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const char of text) {
    if (char === "\n") {
      lines.push(line);
      line = "";
    } else {
      line += char === "\r" ? " " : char;
      if (line.length === width) {
        lines.push(line);
        line = "";
      }
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** COLUMN ... TRUNCATED: the first line only. */
export function truncate(text: string, width: number): string[] {
  return [(text.split("\n", 1)[0] ?? "").slice(0, width)];
}

/** COLUMN ... WORD_WRAPPED: breaks at blanks; blank space at the start of a line is dropped. */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest) {
    const next = rest.replace(/^[ \n]+/, "");
    if (!next) {
      lines.push("");
      break;
    }
    const newline = next.indexOf("\n");
    if (newline >= 0 && newline <= width) {
      lines.push(next.slice(0, newline));
      rest = next.slice(newline + 1);
      continue;
    }
    if (next.length <= width) {
      lines.push(next);
      break;
    }
    const blank = next.lastIndexOf(" ", width);
    const cut = blank > 0 ? blank : width;
    lines.push(next.slice(0, cut));
    rest = next.slice(cut);
  }
  return lines.length ? lines : [""];
}

function wrapOutputWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  for (;;) {
    rest = rest.replace(/^ +/, "");
    if (!rest) return lines;
    if (rest.length <= width) return [...lines, rest];
    const blank = rest.lastIndexOf(" ", width);
    const cut = blank > 0 ? blank : width;
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
}

/** One DBMS_OUTPUT line. A newline inside it counts as an ordinary character of the width. */
export function wrapOutput(text: string, width: number, format: OutputFormat): string[] {
  switch (format) {
    case "WORD_WRAPPED":
      return wrapOutputWords(text, width);
    case "TRUNCATED":
      return [text.slice(0, width)];
    case "WRAPPED":
      return text ? sliceEvery(text, width) : [""];
  }
}

/** Error text: split at newlines, then word wrapped. Every line but a hard cut one ends in a blank. */
export function wrapMessage(message: string, lineSize: number): string[] {
  const width = Math.max(1, lineSize - 1);
  const lines: string[] = [];
  for (const line of message.split("\n")) {
    let rest = line.replace(/^\s+/, "");
    while (rest.length > width) {
      const blank = rest.lastIndexOf(" ", width);
      lines.push(blank > 0 ? `${rest.slice(0, blank)} ` : rest.slice(0, lineSize));
      rest = rest.slice(blank > 0 ? blank : lineSize).replace(/^ +/, "");
    }
    if (rest) lines.push(`${rest} `);
  }
  return lines;
}

const TAB_STOP = 8;

/** SET TAB ON: blanks that reach a tab stop become a tab; a single blank and trailing blanks stay. */
export function tabify(line: string): string {
  const end = line.trimEnd().length;
  let text = "";
  let blanks = 0;
  for (let at = 0; at < end; at++) {
    const char = line.charAt(at);
    if (char === " ") {
      blanks++;
      if ((at + 1) % TAB_STOP === 0 && blanks > 1) {
        text += "\t";
        blanks = 0;
      } else if ((at + 1) % TAB_STOP === 0) {
        text += " ";
        blanks = 0;
      }
    } else {
      text += " ".repeat(blanks) + char;
      blanks = 0;
    }
  }
  return text + line.slice(end);
}
