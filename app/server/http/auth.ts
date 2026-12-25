import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { roleAllows, type Role, type SessionInfo } from "../../shared/domain.ts";
import type { Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { hashPassword, randomToken, safeEqual, verifyPassword } from "../secrets.ts";
import type { Store } from "../store/store.ts";

export interface Actor {
  name: string;
  role: Role;
  userId: string | null;
  via: "session" | "token";
}

const COOKIE = "awrcap_session";
const SESSION_HOURS = 24 * 14;
const TRIES = 5;
const LOCK_MS = 60_000;

export class Auth {
  readonly #store: Store;
  readonly #config: Config;
  readonly #failures = new Map<string, { n: number; until: number }>();
  /** Asked of the first visitor when others can reach the server, by its own address or through a proxy: only who can read its log has it. */
  readonly setupCode: string | null;
  constructor(store: Store, config: Config) {
    this.#store = store;
    this.#config = config;
    const onlyHere = ["127.0.0.1", "::1", "localhost"].includes(config.host) && !config.publicUrl;
    this.setupCode = onlyHere ? null : randomToken(9);
  }

  actor(c: Context): Actor | null {
    const bearer = /^Bearer (.+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer) return this.byToken(bearer);
    const cookie = getCookie(c, COOKIE);
    const user = cookie ? this.#store.sessionUser(cookie) : null;
    return user && { name: user.username, role: user.role, userId: user.id, via: "session" };
  }

  byToken(token: string): Actor | null {
    const t = this.#store.tokenByValue(token);
    return t && { name: `token ${t.name}`, role: t.role, userId: null, via: "token" };
  }

  /** The actor of a request that may do `need`, or the reason why not. */
  require(c: Context, need: Role): Actor {
    const actor = this.actor(c);
    if (!actor) throw new AppError(401, "signed_out", "sign in first");
    if (!roleAllows(actor.role, need)) throw new AppError(403, "forbidden", `this needs the ${need} role, ${actor.name} has ${actor.role}`);
    if (actor.via === "session") this.sameSite(c);
    return actor;
  }

  /** A form on another site can post here, and the browser may add the cookie, but it cannot add this header. */
  sameSite(c: Context): void {
    if (c.req.method !== "GET" && !c.req.header("x-awrcap")) throw new AppError(403, "bad_origin", "the x-awrcap header is missing");
  }

  session(c: Context): SessionInfo {
    const a = this.actor(c);
    return {
      user: a && { id: a.userId ?? "", username: a.name, role: a.role }, setup: this.#store.userCount() > 0 ? null : this.setupCode ? "code" : "open",
      desktop: this.#config.desktopToken !== null, version: this.#config.version,
    };
  }

  async setup(c: Context, username: string, password: string, code: string): Promise<void> {
    if (this.#store.userCount() > 0) throw new AppError(409, "already_set_up", "an administrator exists already: sign in");
    if (this.setupCode && !safeEqual(code.trim(), this.setupCode)) throw new AppError(403, "wrong_code", "that is not the setup code in the server's log");
    const user = this.#store.createFirstUser(username, await hashPassword(password));
    if (!user) throw new AppError(409, "already_set_up", "an administrator exists already: sign in");
    this.#store.addAudit(username, "first administrator created", null, "");
    this.#open(c, user.id);
  }

  async login(c: Context, username: string, password: string, address: string): Promise<void> {
    const key = `${username.toLowerCase()}|${address}`;
    const fail = this.#failures.get(key);
    if (fail && fail.n >= TRIES && fail.until > Date.now()) throw new AppError(403, "locked", `too many wrong passwords: try again in ${Math.ceil((fail.until - Date.now()) / 1000)} s`);
    const user = this.#store.userForLogin(username);
    // The same work for an unknown name, so the answer time does not tell which names exist.
    const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) {
      this.#failures.set(key, { n: (fail && fail.until > Date.now() ? fail.n : 0) + 1, until: Date.now() + LOCK_MS });
      if (this.#failures.size > 10_000) this.#failures.clear();
      throw new AppError(401, "wrong_login", "the user name or the password is wrong");
    }
    this.#failures.delete(key);
    this.#open(c, user.id);
  }

  /** The desktop shell signs its one local user in with the token it started the server with. */
  desktop(c: Context, token: string): void {
    if (this.#config.desktopToken === null || !safeEqual(token, this.#config.desktopToken)) throw new AppError(403, "forbidden", "this address is for the desktop app");
    this.#open(c, this.#store.userForLogin("desktop")?.id ?? this.#store.createUser("desktop", "none", "admin").id);
  }

  logout(c: Context): void {
    const token = getCookie(c, COOKIE);
    if (token) this.#store.closeSession(token);
    deleteCookie(c, COOKIE, { path: "/" });
  }

  #open(c: Context, userId: string) {
    const token = randomToken();
    this.#store.openSession(userId, token, SESSION_HOURS);
    setCookie(c, COOKIE, token, { path: "/", httpOnly: true, sameSite: "Strict", secure: this.#config.secureCookies, maxAge: SESSION_HOURS * 3600 });
  }
}

const DUMMY_HASH = await hashPassword(randomToken());
