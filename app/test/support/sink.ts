/**
 * Everything a channel can talk to, on loopback: an HTTP address that keeps each request and an SMTP
 * relay that keeps each mail. Run by hand (`node test/support/sink.ts [http port] [smtp port]`) it
 * prints what arrives.
 */
import { createServer as createHttp, type IncomingHttpHeaders } from "node:http";
import { createServer as createTcp, type AddressInfo } from "node:net";

export interface Received {
  requests: { method: string; path: string; headers: IncomingHttpHeaders; body: string }[];
  mails: { from: string; to: string[]; raw: string }[];
}

export interface Sink extends Received {
  httpUrl: string;
  smtpPort: number;
  /** Status of the next answers: each request takes one, 200 when none is left. */
  answers: number[];
  close(): Promise<void>;
}

export async function startSink(httpPort = 0, smtpPort = 0, onAny: (line: string) => void = () => {}): Promise<Sink> {
  const got: Received = { requests: [], mails: [] };
  const answers: number[] = [];

  const http = createHttp((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      got.requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
      const status = answers.shift() ?? 200;
      onAny(`${req.method} ${req.url} -> ${status}\n${body}`);
      res.writeHead(status, { "content-type": "application/json" }).end('{"status":"success"}');
    });
  });

  const smtp = createTcp((socket) => {
    let buffer = "";
    let mail: { from: string; to: string[] } = { from: "", to: [] };
    let inData = false;
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 sink");
    socket.on("error", () => {}).on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const mark = inData ? "\r\n.\r\n" : "\r\n";
        const at = buffer.indexOf(mark);
        if (at < 0) return;
        const part = buffer.slice(0, at);
        buffer = buffer.slice(at + mark.length);
        if (inData) {
          inData = false;
          got.mails.push({ ...mail, raw: part });
          onAny(`mail to ${mail.to.join(", ")}\n${part}`);
          mail = { from: "", to: [] };
          say("250 kept");
          continue;
        }
        const verb = part.slice(0, 4).toUpperCase();
        const address = /<([^>]*)>/.exec(part)?.[1] ?? "";
        if (verb === "MAIL") mail.from = address;
        if (verb === "RCPT") mail.to.push(address);
        inData = verb === "DATA";
        say(verb === "DATA" ? "354 go on" : verb === "QUIT" ? "221 bye" : "250 ok");
        if (verb === "QUIT") return void socket.end();
      }
    });
  });

  await Promise.all([http, smtp].map((s, i) => new Promise<void>((ok, no) => s.once("error", no).listen([httpPort, smtpPort][i], "127.0.0.1", ok))));
  return {
    ...got, answers,
    httpUrl: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    smtpPort: (smtp.address() as AddressInfo).port,
    close: async () => void (await Promise.all([http, smtp].map((s) => new Promise((ok) => s.close(ok))))),
  };
}

if (import.meta.main) {
  const sink = await startSink(Number(process.argv[2] ?? 7830), Number(process.argv[3] ?? 7831), (line) => console.log(`${line}\n---`));
  console.log(`http ${sink.httpUrl}, smtp 127.0.0.1:${sink.smtpPort}`);
}
