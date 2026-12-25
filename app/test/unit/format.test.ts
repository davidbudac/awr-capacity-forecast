import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, bytes, day, duration, inDays, pct, perDay, plural, value } from "../../web/lib/format.ts";

const GIB = 2 ** 30;
test("durations", () => {
  assert.deepEqual([0, 59, 61, 600, 3599, 5400, 7199, 48 * 3600].map(duration), ["0 s", "59 s", "1 min 1 s", "10 min", "1 h", "1 h 30 min", "2 h", "2 days"]);
  assert.equal(duration(null), "–");
});
test("distances in days, from overdue to years", () => {
  assert.deepEqual([-2, 0.4, 1, 17.9, 200, 900].map(inDays), ["2 days ago", "today", "tomorrow", "in 17 days", "in 7 months", "in 2 years"]);
});
test("ages", () => {
  assert.deepEqual([10_000, 720_000, 3 * 3600_000, 4 * 86_400_000].map(ago), ["just now", "12 min ago", "3 h ago", "4 days ago"]);
});
test("a database day keeps its fields in any zone and names a foreign year", () => {
  assert.equal(day("2019-01-10T23:59:59"), "10\u00a0Jan\u00a02019");
  const from = (days: number) => day(new Date(Date.now() + days * 86_400_000));
  assert.doesNotMatch(from(60), /\d{4}/, "two months on, even over New Year");
  assert.match(from(400), /\d{4}/);
});
test("sizes and units", () => {
  assert.equal(bytes(94 * GIB), "94 GiB");
  assert.equal(bytes(1.5 * 1024 * GIB), "1.5 TiB");
  assert.equal(pct(84.04), "84%");
  assert.equal(value(null, "BYTES"), "–");
  assert.match(perDay(613.7 * 2 ** 20, "BYTES"), /614 MiB/);
});
test("plural", () => assert.deepEqual([plural(1, "day"), plural(0, "day")], ["1 day", "0 days"]));
