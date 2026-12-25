// The server on 7820, restarting on change, and Vite on 7821 in front of it. Open 7821.
import { spawn } from "node:child_process";
import { join } from "node:path";

const cwd = join(import.meta.dirname, "..");
const run = (...args) => spawn(process.execPath, args, { cwd, stdio: "inherit" });
const children = [run("--watch-path=server", "--watch-path=shared", "--watch-preserve-output", "server/main.ts"), run("node_modules/vite/bin/vite.js", "--host", process.env.AWRCAP_DEV_HOST ?? "127.0.0.1")];
const stop = () => children.forEach((c) => c.kill());
for (const c of children) c.on("exit", stop);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, stop);
