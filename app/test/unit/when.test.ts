import assert from "node:assert/strict";
import { test } from "node:test";
import { nextRuns } from "../../server/scheduler.ts";
import { describe, fromCalendar, fromCron, toCalendar, toCron, type When } from "../../web/lib/when.ts";

const TIMES: [When, string, string, string][] = [
  [{ every: "hour", minute: 5 }, "5 * * * *", "FREQ=HOURLY;BYMINUTE=5;BYSECOND=0", "Every hour at :05"],
  [{ every: "day", hour: 1, minute: 0 }, "0 1 * * *", "FREQ=DAILY;BYHOUR=1;BYMINUTE=0;BYSECOND=0", "Every day at 01:00"],
  [{ every: "week", days: [1], hour: 7, minute: 30 }, "30 7 * * 1", "FREQ=WEEKLY;BYDAY=MON;BYHOUR=7;BYMINUTE=30;BYSECOND=0", "Every Monday at 07:30"],
  [{ every: "week", days: [1, 2, 3, 4, 5], hour: 6, minute: 0 }, "0 6 * * 1,2,3,4,5", "FREQ=WEEKLY;BYDAY=MON,TUE,WED,THU,FRI;BYHOUR=6;BYMINUTE=0;BYSECOND=0", "Monday to Friday at 06:00"],
  [{ every: "month", date: 22, hour: 4, minute: 0 }, "0 4 22 * *", "FREQ=MONTHLY;BYMONTHDAY=22;BYHOUR=4;BYMINUTE=0;BYSECOND=0", "The 22nd of each month at 04:00"],
];
for (const [when, cron, calendar, words] of TIMES) {
  test(`${words}: cron, Oracle calendar and words agree`, () => {
    assert.equal(toCron(when), cron);
    assert.deepEqual(fromCron(cron), when);
    assert.equal(toCalendar(when), calendar);
    assert.deepEqual(fromCalendar(calendar), when);
    assert.equal(describe(when), words);
  });
}

test("a time the form cannot show stays the text it was", () => {
  for (const cron of ["*/5 * * * *", "0 1 1 * 1", "0 1 * 6 *", "0 1,13 * * *", "0 25 * * *"]) assert.deepEqual(fromCron(cron), { every: "custom", text: cron });
  for (const cal of ["FREQ=HOURLY;INTERVAL=2;BYMINUTE=5", "FREQ=DAILY;BYHOUR=1,13;BYMINUTE=0", "SYSDATE + 1", "FREQ=DAILY;BYHOUR=1;BYMINUTE=0;BYSECOND=30"]) assert.deepEqual(fromCalendar(cal), { every: "custom", text: cal });
});
test("cron day ranges and Sunday as 7 are read", () => {
  assert.deepEqual(fromCron("0 6 * * 1-5"), { every: "week", days: [1, 2, 3, 4, 5], hour: 6, minute: 0 });
  assert.deepEqual(fromCron("0 6 * * 6-7"), { every: "week", days: [0, 6], hour: 6, minute: 0 });
});

test("a schedule fires on its own zone's clock across a DST change", () => {
  const runs = nextRuns("30 5 * * *", "Europe/Prague", 2, new Date("2027-03-27T00:00:00Z"));
  assert.deepEqual(runs.map((d) => d.toISOString()), ["2027-03-27T04:30:00.000Z", "2027-03-28T03:30:00.000Z"]);
});
test("a bad schedule says what is wrong with it", () => {
  assert.throws(() => nextRuns("61 * * * *", "UTC", 1), { code: "bad_schedule" });
  assert.throws(() => nextRuns("0 0 5 * * *", "UTC", 1), { code: "bad_schedule" });
  assert.throws(() => nextRuns("0 5 * * *", "Mars/Olympus", 1), { code: "bad_schedule" });
});
