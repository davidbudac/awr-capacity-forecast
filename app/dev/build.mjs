// Builds dist/: the web app, the server and the desktop shell as single files, and the suite's SQL beside them.
// Nothing in dist/ needs node_modules.
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { build as vite } from "vite";

const app = join(import.meta.dirname, "..");
const suite = join(app, "..");
const dist = join(app, "dist");
const { version } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
/** What the task kinds run (server/tasks/kinds.ts) and what those scripts include. */
const SUITE = ["ddl", "elk/export_capacity.sql", "ml", "report", "repository", "target", "create_owner.sql", "doctor.sql", "install.sql", "install_jobs.sql", "revoke_local_grants.sql", "uninstall.sql", "uninstall_jobs.sql", "LICENSE"];

rmSync(dist, { recursive: true, force: true });

const node = {
  absWorkingDir: app, bundle: true, platform: "node", target: "node24", sourcemap: "linked", legalComments: "linked", logLevel: "warning",
  define: { "process.env.AWRCAP_APP_VERSION": JSON.stringify(version) },
};
const esm = { ...node, format: "esm", banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' } };
await Promise.all([
  vite({ root: join(app, "web"), configFile: join(app, "vite.config.ts"), logLevel: "warn" }),
  build({ ...esm, entryPoints: ["server/main.ts"], outfile: "dist/server/main.js" }),
  build({ ...esm, entryPoints: ["electron/server.ts"], outfile: "dist/electron/server.mjs" }),
  build({ ...esm, entryPoints: ["electron/main.ts"], outfile: "dist/electron/main.mjs", external: ["electron"] }),
  build({ ...node, format: "cjs", entryPoints: ["electron/preload.ts"], outfile: "dist/electron/preload.cjs", external: ["electron"] }),
]);

cpSync(join(app, "electron", "assets"), join(dist, "electron", "assets"), { recursive: true });
for (const entry of SUITE) {
  if (!existsSync(join(suite, entry))) throw new Error(`${entry} is missing from ${suite}`);
  mkdirSync(join(dist, "suite", entry, ".."), { recursive: true });
  cpSync(join(suite, entry), join(dist, "suite", entry), { recursive: true, filter: (from) => statSync(from).isDirectory() ? !from.endsWith("__pycache__") : /\.(sql|pks|pkb)$|LICENSE$/.test(from) });
}
const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
console.log(`${relative(process.cwd(), dist) || dist}: version ${version}, ${files.length} files`);
