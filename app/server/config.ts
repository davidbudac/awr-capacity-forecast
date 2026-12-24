import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Checkout (or bundled copy) that holds report/, doctor.sql, install.sql ... */
  suiteRoot: string;
  /** Folder with the built web app; null while Vite serves it. */
  webRoot: string | null;
  publicUrl: string | null;
  secretKey: string | null;
  /** Desktop shell: one local user, no login page. */
  desktopToken: string | null;
  secureCookies: boolean;
  version: string;
}

const here = import.meta.dirname;

export function defaultDataDir(): string {
  const base = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, "awrcap-control-center");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const port = Number(env.AWRCAP_PORT ?? 7820);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`AWRCAP_PORT must be a port number, not ${env.AWRCAP_PORT}`);
  const suiteRoot = env.AWRCAP_SUITE_ROOT ?? (existsSync(join(here, "..", "suite")) ? join(here, "..", "suite") : resolve(here, "..", ".."));
  if (!existsSync(join(suiteRoot, "report", "report.sql"))) throw new Error(`no suite scripts under ${suiteRoot} (set AWRCAP_SUITE_ROOT to a checkout of awr-capacity-forecast)`);
  const publicUrl = env.AWRCAP_PUBLIC_URL?.replace(/\/+$/, "") || null;
  return {
    host: env.AWRCAP_HOST ?? "127.0.0.1",
    port,
    dataDir: resolve(env.AWRCAP_DATA_DIR ?? defaultDataDir()),
    suiteRoot: resolve(suiteRoot),
    webRoot: existsSync(join(here, "..", "web", "assets")) ? join(here, "..", "web") : null,
    publicUrl,
    secretKey: env.AWRCAP_SECRET_KEY || null,
    desktopToken: null,
    secureCookies: publicUrl?.startsWith("https://") ?? false,
    version: process.env.AWRCAP_APP_VERSION ?? "dev",
    ...overrides,
  };
}
