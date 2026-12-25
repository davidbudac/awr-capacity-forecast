export interface Token {
  readonly text: string;
  readonly quoted: boolean;
  /** As typed, quotes included. */
  readonly raw: string;
}

/** Reads blank separated words of a command line; '..' and ".." keep blanks and double to escape. */
export class Scanner {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  #skipBlanks(): void {
    while (/\s/.test(this.#text.charAt(this.#at))) this.#at++;
  }

  peek(): Token | undefined {
    const start = this.#at;
    const token = this.next();
    this.#at = start;
    return token;
  }

  next(): Token | undefined {
    this.#skipBlanks();
    const first = this.#text.charAt(this.#at);
    if (!first) return undefined;
    const start = this.#at;
    if (first === "'" || first === '"') return { text: this.#quoted(first), quoted: true, raw: this.#text.slice(start, this.#at) };
    while (this.#at < this.#text.length && !/\s/.test(this.#text.charAt(this.#at))) this.#at++;
    const text = this.#text.slice(start, this.#at);
    return { text, quoted: false, raw: text };
  }

  #quoted(quote: string): string {
    let text = "";
    for (this.#at++; this.#at < this.#text.length; this.#at++) {
      const char = this.#text.charAt(this.#at);
      if (char === quote) {
        if (this.#text.charAt(this.#at + 1) !== quote) {
          this.#at++;
          break;
        }
        this.#at++;
      }
      text += char;
    }
    return text;
  }

  /** Upper-case text of the next word, consuming it only when `accept` holds. */
  take(accept: (word: string) => boolean): string | undefined {
    const token = this.peek();
    const word = token?.text.toUpperCase();
    if (word === undefined || !accept(word)) return undefined;
    this.next();
    return word;
  }

  rest(): string {
    this.#skipBlanks();
    return this.#text.slice(this.#at);
  }

  get done(): boolean {
    return this.peek() === undefined;
  }
}

export function words(text: string): string[] {
  const scanner = new Scanner(text);
  const found: string[] = [];
  for (let token = scanner.next(); token; token = scanner.next()) found.push(token.text);
  return found;
}

/** True when `word` abbreviates `name` to at least `minimum` characters. */
export function abbreviates(word: string, name: string, minimum: number): boolean {
  return word.length >= minimum && name.startsWith(word.toUpperCase());
}

/** Finds the table entry a word abbreviates. */
export function findByName<T extends { readonly name: string; readonly minimum: number }>(
  table: readonly T[],
  word: string,
): T | undefined {
  return table.find((entry) => abbreviates(word, entry.name, entry.minimum));
}
