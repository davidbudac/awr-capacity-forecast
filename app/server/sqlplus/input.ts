import { readFileSync, statSync } from "node:fs";
import type { Sandbox } from "./sandbox.ts";
import type { LineSource } from "./statements.ts";

export const SCRIPT_SUFFIX = ".sql";
const MAX_DEPTH = 20;

interface Frame {
  readonly lines: readonly string[];
  at: number;
}

/** `@x` reads x.sql when the name has no suffix of its own. */
export function withSuffix(name: string, suffix: string): string {
  const file = name.slice(name.lastIndexOf("/") + 1);
  return file.includes(".") ? name : name + suffix;
}

/** The stack of open scripts. A script that ends hands over to the line after its `@`. */
export class InputStack implements LineSource {
  readonly #root: Sandbox;
  readonly #onInclude: (line: string) => void;
  readonly #frames: Frame[] = [];

  constructor(root: Sandbox, onInclude: (line: string) => void) {
    this.#root = root;
    this.#onInclude = onInclude;
  }

  /** Opens a script below the root; false when it is not there. */
  open(name: string): boolean {
    const path = this.#root.resolve(withSuffix(name, SCRIPT_SUFFIX));
    if (!path || this.#frames.length >= MAX_DEPTH) return false;
    let text: string;
    try {
      if (!statSync(path).isFile()) return false;
      text = readFileSync(path, "utf8");
    } catch {
      return false;
    }
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    this.#frames.push({ lines, at: 0 });
    return true;
  }

  nextLine(): string | undefined {
    for (let frame = this.#frames.at(-1); frame; frame = this.#frames.at(-1)) {
      const line = frame.lines[frame.at++];
      if (line !== undefined) return line;
      this.#frames.pop();
    }
    return undefined;
  }

  include(line: string): void {
    this.#onInclude(line);
  }
}
