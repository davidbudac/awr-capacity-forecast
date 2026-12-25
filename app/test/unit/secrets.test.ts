import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hashPassword, SecretBox, verifyPassword } from "../../server/secrets.ts";
import { serverEvents } from "../../electron/watch.ts";
import { calendar } from "../../server/feeds.ts";
import { Database } from "../../server/store/db.ts";
import { Store } from "../../server/store/store.ts";
import { tempDir } from "../support/server.ts";

test("a sealed value opens with its key only", (t) => {
  const dir = tempDir(t);
  const box = SecretBox.open(dir, null);
  const sealed = box.seal("pä$$word");
  assert.ok(!sealed.includes("pä$$word"));
  assert.notEqual(box.seal("pä$$word"), sealed);
  assert.equal(SecretBox.open(dir, null).open(sealed), "pä$$word");
  assert.throws(() => SecretBox.open(dir, "another key").open(sealed), /enter it again/);
  assert.equal(statSync(join(dir, "secret.key")).mode & 0o777, 0o600);
  assert.equal(Buffer.from(readFileSync(join(dir, "secret.key"), "utf8"), "base64").length, 32);
});
test("passwords are verified against their hash", async () => {
  const stored = await hashPassword("a password");
  assert.equal(await verifyPassword("a password", stored), true);
  assert.equal(await verifyPassword("A password", stored), false);
  assert.equal(await verifyPassword("none", "none"), false);
});

test("the shell reads an event stream cut anywhere", async () => {
  const bytes = new TextEncoder().encode('data: {"type":"hello"}\n\n: still here\n\ndata: {"type":"changed","connectionId":"ü","topics":["run"]}\n\n');
  for (const size of [1, 7, 1000]) {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
        c.close();
      },
    });
    const got = [];
    for await (const e of serverEvents(stream)) got.push(e);
    assert.deepEqual(got, [{ type: "hello" }, { type: "changed", connectionId: "ü", topics: ["run"] }], `${size} bytes at a time`);
  }
});

test("a calendar escapes text, folds long lines and gives whole days", () => {
  const ics = calendar([{ uid: "u1", day: "2026-12-31", title: "AUDIT_TRAIL is full", text: `ECOMPRD, SHOP_PDB; ${"ä".repeat(60)}` }], new Date("2026-12-24T10:00:00Z"));
  const lines = ics.split("\r\n");
  assert.ok(lines.every((l) => Buffer.byteLength(l) <= 75));
  const whole = ics.replaceAll("\r\n ", "");
  assert.ok(whole.includes("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101"));
  assert.ok(whole.includes("ECOMPRD\\, SHOP_PDB\\; ää"));
});

test("the store and its journals are readable by their owner only", async (t) => {
  const dir = tempDir(t);
  const db = new Database(dir);
  db.run("INSERT INTO settings VALUES ('a', 'b')");
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
  db.close();
});

test("a task's files are found after the data directory moved", (t) => {
  // Ids are UUIDs, as the store makes them: a short one can also occur in the path of the temporary directory.
  const id = randomUUID();
  const from = tempDir(t);
  const to = join(tempDir(t), "data");
  const open = (dir: string) => new Store(new Database(dir), SecretBox.open(dir, null));
  const old = open(from);
  old.db.run("INSERT INTO tasks (id, kind, title, params, state, trigger, actor, created_at) VALUES (?, 'k', 't', '{}', 'ok', 'manual', 'a', '2026-12-25')", id);
  const file = (name: string) => ({ taskId: id, name, mime: "text/plain", path: join(from, "tasks", id, "reports", name), bytes: 1 });
  assert.equal(old.addArtifact(file("a.txt")).path, file("a.txt").path);
  // As version 1 stored them.
  old.db.run("INSERT INTO artifacts VALUES ('b', ?, 'b.txt', 'text/plain', ?, 1, '2026-12-25')", id, file("b.txt").path);
  old.db.run("INSERT INTO artifacts VALUES ('c', ?, 'c.txt', 'text/plain', ?, 1, '2026-12-25')", id, `C:\\data\\tasks\\${id}\\reports\\c.txt`);
  old.db.run("PRAGMA user_version = 1");
  old.db.close();
  cpSync(from, to, { recursive: true });
  const moved = open(to);
  t.after(() => moved.db.close());
  assert.deepEqual(moved.artifacts(id).map((a) => a.path), ["a.txt", "b.txt", "c.txt"].map((n) => join(to, "tasks", id, "reports", n)));
});
