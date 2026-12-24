// Before anything reads a date: AWR times carry no zone and travel as they are (see wallClock in oracle/gateway.ts).
process.env.TZ = "UTC";

const { loadConfig } = await import("./config.ts");
const { start } = await import("./app.ts");

const app = await start(loadConfig()).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
console.log(`AWR Capacity Control Center on ${app.services.config.publicUrl ?? app.url}`);
if (app.services.store.userCount() === 0) {
  const code = app.services.auth.setupCode;
  console.log(code ? `Open it to create the administrator. Setup code: ${code}` : "Open it to create the administrator.");
}

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) process.exit(1);
    closing = true;
    void app.close().then(() => process.exit(0));
  });
}
