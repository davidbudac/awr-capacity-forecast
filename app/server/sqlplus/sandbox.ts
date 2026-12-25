import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function isInside(base: string, path: string): boolean {
  const way = relative(base, path);
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

/** Real path of the deepest part of `path` that exists, with the missing rest appended. */
function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = dirname(path);
    return parent === path ? path : join(realPathOf(parent), basename(path));
  }
}

/** One directory that names from a script may not leave, neither by `..` nor by a symbolic link. */
export class Sandbox {
  readonly base: string;

  constructor(directory: string) {
    this.base = realpathSync(directory);
  }

  /** Absolute path of `name` inside the directory; null when it would leave it. */
  resolve(name: string): string | null {
    if (!name || name.includes("\0")) return null;
    const path = resolve(this.base, name);
    if (!isInside(this.base, path)) return null;
    try {
      return isInside(this.base, realPathOf(path)) ? path : null;
    } catch {
      return null;
    }
  }

  relative(path: string): string {
    return relative(this.base, path);
  }

  /** `mkdir -p`; false when the name leaves the directory or cannot be created. */
  makeDirectory(name: string): boolean {
    const path = this.resolve(name);
    if (!path) return false;
    try {
      mkdirSync(path, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }
}
