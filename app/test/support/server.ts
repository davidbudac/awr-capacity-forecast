import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { createHttp, createServices } from "../../server/app.ts";
import { loadConfig, type Config } from "../../server/config.ts";
import type { Services } from "../../server/services.ts";

export const SUITE = resolve(import.meta.dirname, "..", "..", "..");

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "awrcap-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface Answer {
  status: number;
  body: any;
}
export interface Client {
  services: Services;
  /** One request with this client's cookie. A body makes it JSON. */
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  /** A GET whose answer is read as it comes. */
  open(path: string, headers?: Record<string, string>): Promise<Response>;
  /** The same server for somebody else. */
  other(): Client;
}

/** The whole server without a socket and without a database. */
export function testServer(t: TestContext, overrides: Partial<Config> = {}): Client {
  const services = createServices(loadConfig({}, { dataDir: tempDir(t), suiteRoot: SUITE, version: "test", ...overrides }));
  t.after(() => services.store.db.close());
  const app = createHttp(services);
  const client = (): Client => {
    let cookie = "";
    return {
      services, other: client,
      open: async (path, headers = {}) => app.request(`/api/v1/${path}`, { headers }),
      async call(method, path, body, headers = {}) {
        const r = await app.request(path.startsWith("/") ? path : `/api/v1/${path}`, {
          method, headers: { "x-awrcap": "1", ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
        const set = r.headers.get("set-cookie");
        if (set) cookie = set.split(";")[0]!;
        const text = await r.text();
        return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
      },
    };
  };
  return client();
}

export const ADMIN = { username: "admin", password: "correct horse battery" };
export async function signedIn(t: TestContext, overrides: Partial<Config> = {}): Promise<Client> {
  const c = testServer(t, overrides);
  await c.call("POST", "setup", ADMIN);
  return c;
}
