// The built app in a real browser, without a database: npm run build first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newApp, notBuilt } from "../support/browser.ts";

test("a new server: administrator, first connection, every page", { skip: notBuilt }, async (t) => {
  const { page, url, faults } = await newApp(t);
  assert.equal(await page.getByLabel("Setup code").count(), 0);

  for (const path of ["/", "/runway", "/alerts", "/tablespaces", "/workload", "/anomalies", "/memory", "/jobs", "/models", "/targets", "/health", "/reports", "/schedules", "/integrations", "/configuration", "/settings"]) {
    await page.goto(url + path);
    await page.locator("main :is(h1, h2)").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${path} fits`);
  }
  assert.deepEqual(faults, []);

  await page.getByRole("button", { name: "Search and commands" }).click();
  await page.keyboard.type("schedules");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/schedules");
});
