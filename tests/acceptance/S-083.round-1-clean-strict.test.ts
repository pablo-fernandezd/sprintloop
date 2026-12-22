// S-083, stricter tests (ADR 0008), written by the pull request's clean-context reviewer.
// AC4: characters of several bytes all along a body that arrives one byte at a time.
// AC5: a url source nested in an inline source, inside a block's `type` object.
// The proxy runs as a program against a stub upstream on 127.0.0.1. No other network, no Docker.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect, createServer as createNetServer } from "node:net";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const PROXY_JS = resolve("dist/bench/proxy.js");
const KEY = ["sk", "ant", "FAKE-s083-strict-7Qp"].join("-");
const MODEL = "model-a";

describe("S-083 strict: what the proxy forwards and refuses", () => {
  let upstream: Server;
  let proxy: ChildProcess;
  let port = 0;
  const got: string[] = [];

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        got.push(Buffer.concat(parts).toString("utf8"));
        res.end("{}");
      });
    });
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", () => done()));
    port = await new Promise<number>((done) => {
      const s = createNetServer();
      s.listen(0, "127.0.0.1", () => {
        const free = (s.address() as AddressInfo).port;
        s.close(() => done(free));
      });
    });
    const config = {
      listen: port,
      upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      paths: ["/v1/messages", "/v1/messages/count_tokens"],
      model: MODEL,
    };
    proxy = spawn(process.execPath, [PROXY_JS, JSON.stringify(config)], {
      env: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: KEY },
      stdio: ["ignore", "pipe", "ignore"],
    });
    await new Promise<void>((done, fail) => {
      let out = "";
      proxy.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
        if (/^listening \d+$/m.test(out)) done();
      });
      proxy.on("exit", () => fail(new Error("the proxy exited")));
    });
  }, 60_000);

  afterAll(() => {
    proxy?.kill("SIGKILL");
    upstream?.close();
  });

  beforeEach(() => {
    got.length = 0;
  });

  /** Sends a body in chunks of `piece` bytes; resolves with the status the proxy answers. */
  const post = (body: string, piece: number) =>
    new Promise<number>((done) => {
      const bytes = Buffer.from(body, "utf8");
      const framed: Buffer[] = [];
      for (let i = 0; i < bytes.length; i += piece) {
        const part = bytes.subarray(i, i + piece);
        framed.push(Buffer.from(`${part.length.toString(16)}\r\n`), part, Buffer.from("\r\n"));
      }
      const head =
        "POST /v1/messages HTTP/1.1\r\nhost: spl-model-api:8080\r\nconnection: close\r\ntransfer-encoding: chunked\r\n\r\n";
      let out = "";
      const s = connect(port, "127.0.0.1", () => {
        s.write(Buffer.concat([Buffer.from(head), ...framed, Buffer.from("0\r\n\r\n")]));
      });
      s.on("data", (c: Buffer) => {
        out += c.toString("utf8");
      });
      s.on("error", () => {});
      s.on("close", () => done(Number(/^HTTP\/1\.1 (\d{3}) /.exec(out)?.[1] ?? 0)));
      s.setTimeout(30_000, () => s.destroy());
    });

  // Each shift moves the characters by one byte, so that every way to cut one is tried.
  for (const shift of [0, 1, 2, 3]) {
    it(`AC4: keeps every character of a body sent a byte at a time (shifted by ${shift})`, async () => {
      const content = `${"a".repeat(shift)}${"😀".repeat(725)}`;
      const body = `{ "model": "${MODEL}", "messages": [{ "role": "user", "content": "${content}" }] }`;
      expect(Buffer.byteLength(body)).toBeGreaterThan(2_900);
      expect(await post(body, 1)).toBe(200);
      expect(got).toEqual([JSON.stringify(JSON.parse(body))]);
    }, 60_000);
  }

  it("AC5: refuses a url source nested in an inline source inside a block's type object", async () => {
    const body = (type: string) => {
      const image = { type: "image", source: { type, media_type: "image/png", data: "AAAA" } };
      const document = { type: "document", source: { type: "content", content: [image] } };
      return JSON.stringify({
        model: MODEL,
        messages: [{ role: "user", content: [{ type: document }] }],
      });
    };
    expect(await post(body("url"), 1_000)).toBe(403);
    expect(got).toEqual([]);
    // The control: the same body with inline sources only is allowed.
    expect(await post(body("base64"), 1_000)).toBe(200);
    expect(got).toEqual([body("base64")]);
  }, 60_000);
});
