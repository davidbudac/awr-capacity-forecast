// The packaged desktop app on this system, started from a folder that is not above it, as a menu does: npm run dist first.
// It needs a display: xvfb-run -a npm run test:desktop
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { _electron } from "@playwright/test";
import { tempDir } from "../support/server.ts";

const release = resolve(import.meta.dirname, "..", "..", "release");
const binary = [
  join(release, "linux-unpacked", "awrcap-control-center"),
  join(release, "win-unpacked", "AWR Capacity Control Center.exe"),
  ...["mac", "mac-arm64"].map((d) => join(release, d, "AWR Capacity Control Center.app", "Contents", "MacOS", "AWR Capacity Control Center")),
].find(existsSync);

test("the packaged app draws its first page", { skip: binary ? false : "release/ holds no package for this system" }, async (t) => {
  const app = await _electron.launch({ executablePath: binary!, args: [`--user-data-dir=${tempDir(t)}`], cwd: tempDir(t), timeout: 20_000 });
  t.after(() => app.evaluate(({ app }) => app.exit(0)).catch(() => {}));
  const page = await app.firstWindow();
  await page.getByRole("heading", { name: "Connect the repository" }).waitFor({ timeout: 10_000 });
});
