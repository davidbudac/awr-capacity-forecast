// The control center server, in a process of its own so that a long report never freezes the window.
process.env.TZ = "UTC";

const { loadConfig } = await import("../server/config.ts");
const { start } = await import("../server/app.ts");

/** From the main process: how to start. */
export interface StartMessage {
  dataDir: string;
  /** The port of the last run, so the page keeps its address and with it what the browser remembers. */
  port: number;
  token: string;
}
/** To the main process: where it listens, or why it does not. */
export type ServerMessage = { url: string } | { error: string } | "closed";

const post = (m: ServerMessage) => process.parentPort.postMessage(m);
const config = (m: StartMessage, port: number) => loadConfig(process.env, { host: "127.0.0.1", port, dataDir: m.dataDir, desktopToken: m.token, publicUrl: null, secureCookies: false });

process.parentPort.once("message", async ({ data }: { data: StartMessage }) => {
  try {
    const app = await start(config(data, data.port)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EADDRINUSE" && e.code !== "EACCES") throw e;
      return start(config(data, 0));
    });
    post({ url: app.url });
    process.parentPort.once("message", () => void app.close().finally(() => {
      post("closed");
      process.exit(0);
    }));
  } catch (e) {
    post({ error: e instanceof Error ? e.message : String(e) });
  }
});
