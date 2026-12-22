// S-083: the model API proxy sets its own content type, forwards only the pinned CLI's query, and
// keeps what it refuses (AC1 to AC7). The proxy runs as a program, as the runner starts it, against
// a stub upstream on 127.0.0.1. No network beyond 127.0.0.1, no Docker, no live model call.
//
// AC8 (no regression) is S-038's and S-049's locked and strict files, unchanged.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const PROXY_JS = resolve("dist/bench/proxy.js");
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];
const KEY = ["sk", "ant", "FAKE-s083-proxy-pins-4Tz"].join("-");
const MODEL = "model-a";
const LONG = 120_000;
const MAX_BODY = 32 * 1024 * 1024;

const freePort = () =>
  new Promise<number>((done) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => done(typeof a === "object" && a ? a.port : 0));
    });
  });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const startProgram = (argument: string, env: Record<string, string>) =>
  spawn(process.execPath, [PROXY_JS, argument], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

interface Got {
  url: string;
  rawHeaders: string[];
  /** Undefined until the whole body has arrived. */
  body?: string;
}

/** The values of a header the upstream received, one per line it was sent on. */
const values = (g: Got | undefined, name: string) =>
  (g?.rawHeaders ?? []).filter((_, i, all) => i % 2 === 1 && all[i - 1]?.toLowerCase() === name);

describe("S-083: the proxy against a stub upstream", () => {
  let upstream: Server;
  let proxy: ChildProcess;
  let port = 0;
  /** Every request the upstream sees begin, whether or not its body ends. */
  const got: Got[] = [];
  /** How long the upstream waits before it answers. */
  let delay = 0;

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      const g: Got = { url: req.url ?? "", rawHeaders: req.rawHeaders };
      got.push(g);
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("error", () => {});
      req.on("end", () => {
        g.body = Buffer.concat(parts).toString("utf8");
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(`{"answered":${got.indexOf(g)}}`);
        }, delay);
      });
    });
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", () => done()));
    const a = upstream.address();
    port = await freePort();
    const config = {
      listen: port,
      upstream: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`,
      paths: PATHS,
      model: MODEL,
    };
    proxy = startProgram(JSON.stringify(config), { ANTHROPIC_API_KEY: KEY });
    await new Promise<void>((done, fail) => {
      let out = "";
      proxy.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
        if (/^listening \d+$/m.test(out)) done();
      });
      proxy.on("exit", () => fail(new Error("the proxy exited")));
    });
  }, LONG);

  afterAll(() => {
    proxy?.kill("SIGKILL");
    upstream?.close();
  });

  beforeEach(() => {
    got.length = 0;
    delay = 0;
  });

  /** Sends bytes on one connection; resolves with everything answered once the proxy closes it. */
  const raw = (...pieces: (string | Buffer)[]) =>
    new Promise<string>((done) => {
      const s = connect(port, "127.0.0.1", () => {
        for (const p of pieces) s.write(p);
      });
      let out = "";
      s.on("data", (c: Buffer) => {
        out += c.toString("utf8");
      });
      s.on("error", () => {});
      s.on("close", () => done(out));
      s.setTimeout(60_000, () => s.destroy());
    });

  const head = (target: string, length: number, headers: string[] = []) =>
    `${[
      `POST ${target} HTTP/1.1`,
      "host: spl-model-api:8080",
      `content-length: ${length}`,
      ...headers,
    ].join("\r\n")}\r\n\r\n`;

  /** One request on a connection of its own: the status the proxy answers. */
  const post = async (
    target: string,
    body: string,
    headers = ["content-type: application/json"],
  ) => {
    const answer = await raw(
      head(target, Buffer.byteLength(body), [...headers, "connection: close"]),
      body,
    );
    return Number(/^HTTP\/1\.1 (\d{3}) /.exec(answer)?.[1] ?? 0);
  };

  const good = JSON.stringify({ model: MODEL, max_tokens: 1, messages: [] });

  describe("AC1: the content type is the proxy's own", () => {
    const sent: [string, string[]][] = [
      ["with a charset", ["content-type: application/json; charset=utf-8"]],
      ["plain text", ["content-type: text/plain"]],
      ["absent", []],
      ["as the CLI sends it", ["content-type: application/json"]],
      ["in capitals", ["Content-Type: Application/JSON"]],
      ["empty", ["content-type:"]],
      ["given twice", ["content-type: text/plain", "content-type: text/html"]],
      ["a form", ["content-type: multipart/form-data; boundary=x"]],
    ];
    for (const [name, headers] of sent) {
      it(`sends application/json and nothing else when the request's is ${name}`, async () => {
        for (const path of PATHS) {
          got.length = 0;
          const extra = [...headers, "anthropic-version: 2023-06-01", "user-agent: agent-x"];
          expect(await post(path, good, extra), path).toBe(200);
          expect(got, path).toHaveLength(1);
          expect(values(got[0], "content-type"), path).toEqual(["application/json"]);
          // The rest of the head is as before.
          expect(values(got[0], "anthropic-version")).toEqual(["2023-06-01"]);
          expect(values(got[0], "user-agent")).toEqual(["agent-x"]);
          expect(values(got[0], "x-api-key")).toEqual([KEY]);
          expect(values(got[0], "content-length")).toEqual([String(good.length)]);
          expect(got[0]?.body).toBe(good);
        }
      });
    }
  });

  describe("AC2: only the pinned CLI's query", () => {
    it("forwards a path alone or with ?beta=true, the target unchanged", async () => {
      for (const path of PATHS) {
        for (const target of [path, `${path}?beta=true`]) {
          got.length = 0;
          expect(await post(target, good), target).toBe(200);
          expect(got.map((g) => [g.url, g.body])).toEqual([[target, good]]);
        }
      }
    });

    it("still checks the body and the path of a request with ?beta=true", async () => {
      const other = JSON.stringify({ model: "model-b", max_tokens: 1, messages: [] });
      for (const path of PATHS) {
        expect(await post(`${path}?beta=true`, other), path).toBe(403);
        expect(await post(`${path}?beta=true`, "not json"), path).toBe(403);
      }
      for (const target of ["/v1/files?beta=true", "/v1/messages/?beta=true", "/?beta=true"]) {
        expect(await post(target, good), target).toBe(403);
      }
      expect(got).toEqual([]);
    });

    it("answers 403 to any other query, and forwards nothing", async () => {
      for (const path of PATHS) {
        for (const query of [
          "?beta=false",
          `?model=${MODEL}`,
          "?beta=true&x=1",
          "?",
          "?x=1&beta=true",
          `?beta=true&model=${MODEL}`,
          "?beta=true&beta=true",
          "?beta=true&",
          "?&beta=true",
          "?beta=true?",
          "??beta=true",
          "?beta=true?x=1",
          "?beta=true;x=1",
          "?beta=true#x",
          "?beta=trues",
          "?beta=True",
          "?Beta=true",
          "?beta=%74rue",
          "?beta=",
          "?beta",
          "?xbeta=true",
          "#x",
        ]) {
          expect(await post(`${path}${query}`, good), `${path}${query}`).toBe(403);
        }
      }
      expect(got).toEqual([]);
      expect(await post(PATHS[0] as string, good)).toBe(200);
    });
  });

  describe("AC3: a pipelined body that is too large once serialized again", () => {
    it("gets 413 after the first request's answer, and only the first is forwarded", async () => {
      // 5 bytes each as sent, 21 and a comma as forwarded.
      const big = `{"model":"${MODEL}","messages":[],"x":[${new Array(1_700_000).fill("1e20").join(",")}]}`;
      expect(big.length).toBeLessThan(MAX_BODY);
      expect(JSON.stringify(JSON.parse(big)).length).toBeGreaterThan(MAX_BODY);
      delay = 4_000; // the second request is read and checked while the first one waits
      const answer = await raw(
        head("/v1/messages?beta=true", good.length) + good,
        head("/v1/messages/count_tokens", big.length),
        big,
      );
      const statuses = [...answer.matchAll(/HTTP\/1\.1 (\d{3}) /g)].map((m) => m[1]);
      expect(statuses).toEqual(["200", "413"]);
      expect(answer.indexOf('{"answered":0}')).toBeGreaterThan(0);
      expect(answer.indexOf('{"answered":0}')).toBeLessThan(answer.indexOf("HTTP/1.1 413 "));
      await wait(500);
      expect(got.map((g) => [g.url, g.body])).toEqual([["/v1/messages?beta=true", good]]);
      // The proxy goes on: another connection is answered.
      delay = 0;
      expect(proxy.exitCode).toBeNull();
      expect(await post("/v1/messages", good)).toBe(200);
      expect(got).toHaveLength(2);
    }, 90_000);
  });

  describe("AC4: a body in many pieces", () => {
    /** An allowed body of exactly `size` bytes, whose every part differs from the next. */
    const bodyOf = (size: number) => {
      // Spaces, an escape and a key given twice: what is forwarded is not what was sent.
      const start = `{ "model" : "model-b", "model" : "${MODEL}", "messages" : [ { "role" : "user", "content" : "\\u0061 é € 😀 `;
      const end = '" } ] }';
      let text = "";
      for (let i = 0; Buffer.byteLength(start + text + end) < size; i++) text += `${i} `;
      let body = start + text;
      while (Buffer.byteLength(body + end) > size) body = body.slice(0, -1);
      return body + end;
    };
    for (const size of [3_000, 1_024, 2_048, 1_025, 5_000]) {
      it(`forwards ${size} one-byte chunks as JSON.stringify(JSON.parse(body))`, async () => {
        const body = bodyOf(size);
        const bytes = Buffer.from(body, "utf8");
        expect(bytes.length).toBe(size);
        const framed: Buffer[] = [];
        for (const b of bytes) framed.push(Buffer.from("1\r\n"), Buffer.from([b, 13, 10]));
        const answer = await raw(
          "POST /v1/messages HTTP/1.1\r\nhost: spl-model-api:8080\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n",
          Buffer.concat([...framed, Buffer.from("0\r\n\r\n")]),
        );
        expect(answer).toMatch(/^HTTP\/1\.1 200 /);
        const forwarded = JSON.stringify(JSON.parse(body));
        expect(forwarded).not.toBe(body);
        expect(got.map((g) => g.body)).toEqual([forwarded]);
        expect(values(got[0], "content-length")).toEqual([String(Buffer.byteLength(forwarded))]);
      });
    }
  });

  describe("AC5: a source the API would fetch, wherever it sits", () => {
    const image = (type: string) => ({
      type: "image",
      source: { type, media_type: "image/png", data: "AAAA", url: "http://example.invalid/a.png" },
    });
    const inMessage = (content: unknown) => ({
      model: MODEL,
      messages: [{ role: "user", content }],
    });
    /** Bodies that differ only in the source's type: `base64` passes, `url` does not. */
    const shapes: [string, (type: string) => unknown][] = [
      ["inside a block's type object", (t) => inMessage([{ type: image(t) }])],
      ["as the type object's own source", (t) => inMessage([{ type: { source: { type: t } } }])],
      ["in a list inside a block's type", (t) => inMessage([{ type: [{ a: image(t) }] }])],
      [
        "inside a system block's type object",
        (t) => ({
          model: MODEL,
          messages: [],
          system: [{ type: { type: { b: image(t) } } }],
        }),
      ],
      [
        "first among 150,000 blocks",
        (t) => inMessage([image(t), ...new Array(149_999).fill({ type: "text", text: "a" })]),
      ],
      [
        "first among 150,000 messages",
        (t) => ({
          model: MODEL,
          messages: [image(t), ...new Array(149_999).fill({})],
        }),
      ],
      [
        "in the middle of 150,000 blocks",
        (t) => {
          const blocks: unknown[] = new Array(150_000).fill({ type: "text", text: "a" });
          blocks[75_000] = image(t);
          return inMessage(blocks);
        },
      ],
    ];
    for (const [name, body] of shapes) {
      it(`answers 403 to a url source ${name}, and forwards nothing`, async () => {
        expect(await post("/v1/messages", JSON.stringify(body("url")))).toBe(403);
        expect(got).toEqual([]);
        // The control: the same body with an inline source is allowed.
        const inline = JSON.stringify(body("base64"));
        expect(await post("/v1/messages", inline)).toBe(200);
        expect(got.map((g) => g.body === inline)).toEqual([true]);
      }, 60_000);
    }
  });
});

describe("S-083 AC6: a bad configuration never listens, on a port that is free", () => {
  /** Runs the program until it exits or prints `listening`, then stops it. */
  const start = (argument: string, env: Record<string, string> = { ANTHROPIC_API_KEY: KEY }) =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const p = startProgram(argument, env);
      let out = "";
      let err = "";
      const timer = setTimeout(() => p.kill("SIGKILL"), 20_000);
      p.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
        if (out.includes("listening")) p.kill("SIGKILL");
      });
      p.stderr?.on("data", (c: Buffer) => {
        err += c.toString();
      });
      p.on("close", (code) => {
        clearTimeout(timer);
        done({ code, out, err });
      });
    });

  it(
    "exits non-zero without listening, and a good one on that port listens",
    async () => {
      const listen = await freePort();
      const config = { listen, upstream: "https://api.anthropic.com", paths: PATHS, model: MODEL };
      const { model: _model, ...noModel } = config;
      const bad: [string, string, Record<string, string>?][] = [
        // S-049's: the model.
        ["no model", JSON.stringify(noModel)],
        ...["", null, 1, [MODEL], { name: MODEL }].map((model): [string, string] => [
          `model ${JSON.stringify(model)}`,
          JSON.stringify({ ...config, model }),
        ]),
        // S-038's: the text, the upstream, the port, the paths and the key.
        ["not JSON", "not json"],
        ...[
          "ftp://api.anthropic.com",
          "https://u:p@api.anthropic.com",
          "https://u@api.anthropic.com",
          "https://:p@api.anthropic.com",
          "https://api.anthropic.com/v1",
          "api.anthropic.com",
        ].map((upstream): [string, string] => [
          `upstream ${upstream}`,
          JSON.stringify({ ...config, upstream }),
        ]),
        ["port 0", JSON.stringify({ ...config, listen: 0 })],
        ["a path with no slash", JSON.stringify({ ...config, paths: ["v1/messages"] })],
        ["one path of two with no slash", JSON.stringify({ ...config, paths: [PATHS[0], "v1/x"] })],
        ["paths that are not a list", JSON.stringify({ ...config, paths: PATHS[0] })],
        ["no key", JSON.stringify(config), {}],
        ["an empty key", JSON.stringify(config), { ANTHROPIC_API_KEY: "" }],
      ];
      const listens = async () => {
        const r = await start(JSON.stringify(config));
        expect(r.out, r.err).toBe(`listening ${listen}\n`);
      };
      await listens();
      for (const [name, argument, env] of bad) {
        const r = await start(argument, env);
        expect(r.out, name).not.toMatch(/listening/);
        // A number, not null: the program ended by itself, and was not stopped at the time limit.
        expect(r.code, name).toEqual(expect.any(Number));
        expect(r.code, name).not.toBe(0);
        expect(r.err, name).not.toMatch(/EADDRINUSE|EACCES/);
        expect(r.out + r.err, name).not.toContain(KEY);
      }
      await listens();
    },
    LONG,
  );
});

describe("S-083 AC7: docs/bench/container.md", () => {
  const doc = readFileSync("docs/bench/container.md", "utf8");
  const section = (title: string) => {
    const from = doc.indexOf(`\n## ${title}\n`);
    expect(from, title).toBeGreaterThan(-1);
    const to = doc.indexOf("\n## ", from + 4);
    return doc.slice(from, to === -1 ? undefined : to);
  };
  /** The lines (paragraphs and list items) of a section that match every pattern. */
  const lines = (title: string, ...patterns: RegExp[]) =>
    section(title)
      .split("\n")
      .filter((l) => patterns.every((p) => p.test(l)));

  it("says that the proxy sets the content type and forwards only the beta=true query", () => {
    const api = "The model API proxy";
    expect(lines(api, /^- sets /, /`content-type`/, /`application\/json`/)).toHaveLength(1);
    expect(lines(api, /^- passes only /)).toHaveLength(1);
    expect(lines(api, /^- passes only /, /content-type/)).toEqual([]);
    expect(
      lines(api, /^\*\*What it allows\.\*\*/, /`\?beta=true`/, /any other query/i),
    ).toHaveLength(1);
    expect(doc).not.toMatch(/with any query/);
  });

  it("gives the memory and the time of one body near the cap and of 16 at once", () => {
    const api = "The model API proxy";
    expect(
      lines(api, /3\.2 GB/, /\b16\b[^.]*at once/, /4\.5 GB/, /4 minutes/, /\b5 GB/),
    ).toHaveLength(1);
    expect(doc).not.toMatch(/leave it about 4 GB/);
  });

  it("says which probes of the live check reach the host's listener", () => {
    const check = "The live check";
    // One paragraph names the listener's family, the probe that reaches it and the one that does not.
    expect(
      lines(check, /IPv4/, /gateway/i, /link-local/i, /IPv6/, /(does not|cannot|never) reach/),
    ).toHaveLength(1);
  });
});
