import type { Rectangle } from "electron";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Preferences {
  bounds: Rectangle | null;
  maximized: boolean;
  theme: "system" | "light" | "dark";
  port: number;
  /** Closing the window leaves the schedules and the alert watch running in the tray. */
  keepRunning: boolean;
  toldAboutTray: boolean;
}
const DEFAULTS: Preferences = { bounds: null, maximized: false, theme: "system", port: 0, keepRunning: true, toldAboutTray: false };

export class PreferenceFile {
  readonly #path: string;
  #now: Preferences;
  constructor(path: string) {
    this.#path = path;
    let saved: Partial<Preferences> = {};
    try {
      saved = JSON.parse(readFileSync(path, "utf8")) as Partial<Preferences>;
    } catch {
      // First start, or a file that cannot be read: the defaults do.
    }
    this.#now = { ...DEFAULTS, ...saved };
  }
  get now(): Readonly<Preferences> {
    return this.#now;
  }
  set(change: Partial<Preferences>) {
    this.#now = { ...this.#now, ...change };
    mkdirSync(dirname(this.#path), { recursive: true });
    writeFileSync(`${this.#path}.new`, JSON.stringify(this.#now, null, 2));
    renameSync(`${this.#path}.new`, this.#path);
  }
}
