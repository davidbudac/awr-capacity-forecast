import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { chromium, type Page } from "@playwright/test";
import { tempDir } from "./server.ts";

const main = join(import.meta.dirname, "..", "..", "dist", "server", "main.js");
export const notBuilt = existsSync(main) ? false : "dist/ is not built";

/** The built app on a server of its own, signed in as the administrator just created. */
export async function newApp(t: TestContext): Promise<{ page: Page; url: string; faults: string[] }> {
  const server = spawn(process.execPath, [main], { env: { ...process.env, AWRCAP_PORT: "0", AWRCAP_DATA_DIR: tempDir(t) }, stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => server.kill());
  const url = /http:\S+/.exec(String((await once(server.stdout, "data"))[0]))![0];
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const faults: string[] = [];
  page.on("pageerror", (e) => faults.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") faults.push(m.text()); });
  await page.goto(url);
  await page.getByLabel("Password", { exact: true }).fill("a long password");
  await page.getByLabel("Password again").fill("a long password");
  await page.getByRole("button", { name: "Create and sign in" }).click();
  await page.getByRole("navigation", { name: "Main" }).waitFor();
  return { page, url, faults };
}
