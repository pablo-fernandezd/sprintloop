import { spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, request } from "node:http";
import { connect } from "node:net";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_PATHS,
  API_UPSTREAM,
  agentApi,
  DUMMY_KEY,
  PROXY_ALIAS,
  PROXY_PORT,
  proxyConfig,
  runArgs,
} from "../../../src/bench/container.js";
import {
  forwardHeaders,
  KEY_SHAPE,
  MAX_BODY,
  MAX_CONNECTIONS,
  parseConfig,
  refusal,
  serve,
  startAddresses,
} from "../../../src/bench/proxy.js";

const config = parseConfig(proxyConfig("model-a"));
const body = (o: unknown) => Buffer.from(JSON.stringify(o));
const ok = { model: "model-a", messages: [] };

describe("the proxy's configuration", () => {
  it("names the one API host and the Messages paths, and no secret", () => {
    expect(config).toEqual({
      listen: PROXY_PORT,
      upstream: API_UPSTREAM,
      paths: API_PATHS,
      model: "model-a",
    });
    expect(API_UPSTREAM).toBe("https://api.anthropic.com");
    expect(proxyConfig("model-a")).not.toMatch(/sk-ant|key/i);
  });

  it("refuses an upstream with credentials, a path, another scheme, or a bad port", () => {
    for (const bad of [
      { ...config, upstream: "https://a:b@api.anthropic.com" },
      { ...config, upstream: "https://api.anthropic.com/v1" },
      { ...config, upstream: "file:///etc/passwd" },
      { ...config, listen: 70000 },
      { ...config, listen: 1.5 },
      { ...config, paths: "/v1/messages" },
      { ...config, paths: ["v1/messages"] },
    ]) {
      expect(() => parseConfig(JSON.stringify(bad)), JSON.stringify(bad)).toThrow();
    }
    expect(() => parseConfig(undefined)).toThrow();
  });

  it("gives the agent the dummy key and the proxy's URL by its alias", () => {
    expect(agentApi()).toEqual({
      ANTHROPIC_API_KEY: DUMMY_KEY,
      ANTHROPIC_BASE_URL: `http://${PROXY_ALIAS}:${PROXY_PORT}`,
    });
  });
});

describe("refusal", () => {
  it("lets a Messages request with plain tools through, alone or with the CLI's query", () => {
    expect(refusal("POST", "/v1/messages", body(ok), config)).toBeUndefined();
    expect(refusal("POST", "/v1/messages?beta=true", body(ok), config)).toBeUndefined();
    const tools = [
      { name: "Bash", input_schema: {} },
      { type: "custom", name: "x" },
    ];
    expect(refusal("POST", "/v1/messages", body({ ...ok, tools }), config)).toBeUndefined();
  });

  it("refuses another form, method or path", () => {
    expect(refusal("POST", "http://x.invalid/v1/messages", body(ok), config)).toMatch(
      /origin-form/,
    );
    expect(refusal("GET", "/v1/messages", body(ok), config)).toMatch(/POST/);
    for (const p of ["/v1/files", "/v1/messages/", "/v1/messages/batches", "/"]) {
      expect(refusal("POST", p, body(ok), config), p).toMatch(/path/);
    }
  });

  it("refuses any query but the CLI's, on each path", () => {
    for (const p of API_PATHS) {
      expect(refusal("POST", `${p}?beta=true`, body(ok), config), p).toBeUndefined();
      for (const q of ["?", "?beta=false", "?model=model-a", "?beta=true&x=1", "?beta=true?"]) {
        expect(refusal("POST", p + q, body(ok), config), p + q).toMatch(/query/);
      }
    }
  });

  it("refuses a body that is not a JSON object, MCP servers and server tools", () => {
    expect(refusal("POST", "/v1/messages", Buffer.from("x"), config)).toMatch(/JSON/);
    expect(refusal("POST", "/v1/messages", body(null), config)).toMatch(/object/);
    expect(refusal("POST", "/v1/messages", body([ok]), config)).toMatch(/object/);
    expect(refusal("POST", "/v1/messages", body({ ...ok, mcp_servers: [] }), config)).toMatch(
      /mcp/,
    );
    expect(refusal("POST", "/v1/messages", body({ ...ok, tools: {} }), config)).toMatch(/list/);
    const server = { ...ok, tools: [{ type: "web_search_20250305", name: "web_search" }] };
    expect(refusal("POST", "/v1/messages", body(server), config)).toMatch(/server tool/);
    const odd = { ...ok, tools: [{ type: null, name: "x" }] };
    expect(refusal("POST", "/v1/messages", body(odd), config)).toMatch(/server tool/);
  });
});

describe("refusal of a second model", () => {
  it("refuses a body that names one, whatever the value, on each path", () => {
    for (const fallbacks of [[{ model: "model-b" }], [{ model: "model-a" }], "default", [], null]) {
      for (const p of API_PATHS) {
        const b = body({ ...ok, fallbacks });
        expect(refusal("POST", p, b, config), JSON.stringify(fallbacks)).toMatch(/second model/);
      }
    }
  });
  it("lets the word through anywhere else in the body", () => {
    const messages = [{ role: "user", content: [{ type: "text", text: "fallbacks" }] }];
    const tools = [{ name: "x", input_schema: { properties: { fallbacks: {} } } }];
    expect(refusal("POST", "/v1/messages", body({ ...ok, messages, tools }), config)).toBe(
      undefined,
    );
  });
});

describe("refusal of content the API would fetch", () => {
  const user = (content: unknown) => ({ ...ok, messages: [{ role: "user", content }] });
  const image = (source: unknown) => ({ type: "image", source });
  it("refuses a url or file source at any depth of the messages and the system", () => {
    for (const source of [
      { type: "url", url: "http://example.com/a.png" },
      { type: "file", file_id: "file_x" },
      { url: "http://example.com/a.png" },
    ]) {
      const nested = [{ type: "tool_result", tool_use_id: "t", content: [image(source)] }];
      for (const b of [
        user([image(source)]),
        user([{ type: "document", source }]),
        user(nested),
        { ...ok, system: [{ type: "document", source }] },
      ]) {
        expect(refusal("POST", "/v1/messages", body(b), config), JSON.stringify(b)).toMatch(
          /fetches/,
        );
      }
    }
  });
  it("lets inline sources through", () => {
    for (const source of [
      { type: "base64", media_type: "image/png", data: "AAAA" },
      { type: "text", media_type: "text/plain", data: "a" },
      { type: "content", content: [{ type: "text", text: "a" }] },
    ]) {
      const b = user([
        { type: "document", source },
        { type: "text", text: "source" },
      ]);
      expect(refusal("POST", "/v1/messages", body(b), config), JSON.stringify(b)).toBeUndefined();
    }
    // A tool call's input is the model's own: the API fetches nothing there.
    const call = { type: "tool_use", id: "t", name: "x", input: { source: { type: "url" } } };
    const replayed = { ...ok, messages: [{ role: "assistant", content: [call] }] };
    expect(refusal("POST", "/v1/messages", body(replayed), config)).toBeUndefined();
    // But a nested content source is read: an image from a URL inside it is refused.
    const inner = { type: "image", source: { type: "url", url: "http://example.com/a.png" } };
    const wrapped = user([{ type: "document", source: { type: "content", content: [inner] } }]);
    expect(refusal("POST", "/v1/messages", body(wrapped), config)).toMatch(/fetches/);
  });
});

describe("the key's shape", () => {
  it("takes printable ASCII without space, and refuses the rest", () => {
    expect(KEY_SHAPE.test(["sk", "ant", "FAKE-x_y"].join("-"))).toBe(true);
    for (const bad of ["", "a b", "a\nb", "a\rb", "a\u00e9", "a\u0000"]) {
      expect(KEY_SHAPE.test(bad), JSON.stringify(bad)).toBe(false);
    }
  });
  it("makes the program exit 1 before it listens", () => {
    const r = spawnSync(
      process.execPath,
      [resolve("dist/bench/proxy.js"), proxyConfig("model-a")],
      {
        env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: "a b" },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    expect(r.status).toBe(1);
    expect(r.stdout).not.toMatch(/listening/);
    expect(r.stderr).toMatch(/space or a control character/);
  });
});

describe("startAddresses", () => {
  it("has the loopback address and no IPv6 link-local one", () => {
    expect(startAddresses()).toContain("127.0.0.1");
    expect(startAddresses().some((a) => a.toLowerCase().startsWith("fe80:"))).toBe(false);
  });
});

describe("serve", () => {
  const start = async () => {
    const got: string[] = [];
    const started: string[] = []; // every request the upstream sees begin, finished or not
    const up = createServer((req, res) => {
      started.push(req.url ?? "");
      let b = "";
      req.on("data", (c: Buffer) => {
        b += c.toString("utf8");
      });
      req.on("end", () => {
        got.push(b);
        res.end("{}");
      });
    });
    await new Promise<void>((done) => up.listen(0, "127.0.0.1", () => done()));
    const upPort = (up.address() as { port: number }).port;
    const c = { ...config, listen: 0, upstream: `http://127.0.0.1:${upPort}`, model: "a" };
    const server = await serve(c, "real", "127.0.0.1");
    const port = (server.address() as { port: number }).port;
    const post = (text: string) =>
      new Promise<number>((done, refuse) => {
        const r = request(
          { host: "127.0.0.1", port, method: "POST", path: "/v1/messages" },
          (res) => {
            res.resume();
            res.on("end", () => done(res.statusCode ?? 0));
          },
        );
        r.on("error", refuse);
        r.setTimeout(10_000, () => r.destroy(new Error("no answer in 10 s")));
        r.end(text);
      });
    const close = () => {
      server.close();
      up.close();
    };
    return { got, started, port, post, server, close };
  };

  it("forwards the object it checked, so a duplicate key reads one way only", async () => {
    const p = await start();
    try {
      expect(await p.post('{"model":"b","messages":[],"model":"a"}')).toBe(200);
      expect(p.got).toEqual(['{"model":"a","messages":[]}']);
      // The last key is the one checked and forwarded: the study's model first is refused (S-049).
      expect(await p.post('{"model":"a","messages":[],"model":"b"}')).toBe(403);
      expect(p.got).toHaveLength(1);
      expect(p.server.maxConnections).toBe(MAX_CONNECTIONS);
    } finally {
      p.close();
    }
  });

  it("answers 403 to a body too deep to check, and keeps serving", async () => {
    const p = await start();
    try {
      const deep = `{"model":"a","messages":${"[".repeat(5_000)}${"]".repeat(5_000)}}`;
      expect(await p.post(deep)).toBe(403);
      const wide = JSON.stringify({ model: "a", messages: new Array(150_000).fill({}) });
      expect(await p.post(wide)).toBe(200);
      // The walker reads every value: a url source after 150,000 items is still found.
      const url = { type: "image", source: { type: "url", url: "http://example.com/a.png" } };
      const late = { model: "a", messages: [...new Array(150_000).fill({}), url] };
      expect(await p.post(JSON.stringify(late))).toBe(403);
      expect(await p.post('{"model":"a","messages":[]}')).toBe(200);
      expect(p.got).toHaveLength(2);
    } finally {
      p.close();
    }
  });

  it("answers 413 when the body it would forward is over the limit", async () => {
    const p = await start();
    try {
      // 5 bytes each in, 21 out: under 32 MiB as sent, over it as serialized again.
      const big = `{"model":"a","messages":[],"x":[${new Array(1_700_000).fill("1e20").join(",")}]}`;
      expect(big.length).toBeLessThan(MAX_BODY);
      expect(await p.post(big)).toBe(413);
      expect(p.got).toEqual([]);
      // A 413 ends that request only: the next one is forwarded, and nothing else.
      expect(await p.post('{"model":"a","messages":[]}')).toBe(200);
      expect(p.got).toEqual(['{"model":"a","messages":[]}']);
      expect(p.started).toHaveLength(1);
      // Over 32 MiB as sent, even of whitespace: 413, and nothing forwarded.
      const padded = `{"model":"a","messages":[]${" ".repeat(33 * 1024 * 1024)}}`;
      // The proxy answers 413 and drops the rest, so the client may see the reset first.
      const sent = await p.post(padded).catch((e: NodeJS.ErrnoException) => e.code);
      expect([413, "ECONNRESET", "EPIPE"]).toContain(sent);
      expect(p.got).toHaveLength(1);
    } finally {
      p.close();
    }
  });

  it("listens only on the address it is given", async () => {
    const p = await start();
    try {
      const reach = (host: string) =>
        new Promise<boolean>((done) => {
          const s = connect(p.port, host, () => {
            s.destroy();
            done(true);
          });
          s.on("error", () => done(false));
        });
      expect(await reach("127.0.0.1")).toBe(true);
      expect(await reach("127.0.0.2")).toBe(false);
    } finally {
      p.close();
    }
  });

  it("frees a CONNECT's slot even when the client keeps writing after the 403", async () => {
    const p = await start();
    try {
      const held = Array.from({ length: MAX_CONNECTIONS }, () => {
        const s = connect(p.port, "127.0.0.1", () =>
          s.write("CONNECT example.com:443 HTTP/1.1\r\nhost: example.com:443\r\n\r\n"),
        );
        s.once("data", () => {
          s.write("x");
          s.end();
        });
        s.on("error", () => {});
        return new Promise((done) => s.on("close", done));
      });
      await Promise.race([Promise.all(held), new Promise((r) => setTimeout(r, 2_000))]);
      expect(await p.post('{"model":"a","messages":[]}')).toBe(200);
    } finally {
      p.close();
    }
  });

  it("refuses CONNECT and keeps serving when the client resets the socket", async () => {
    const p = await start();
    try {
      for (let i = 0; i < 20; i++) {
        const s = connect(p.port, "127.0.0.1", () => {
          s.write("CONNECT example.com:443 HTTP/1.1\r\nhost: example.com:443\r\n\r\n");
          if (i % 2 === 0) s.resetAndDestroy(); // before the answer
        });
        s.on("data", () => s.resetAndDestroy()); // after reading the 403
        s.on("error", () => {});
      }
      await new Promise((r) => setTimeout(r, 200));
      const answer = await new Promise<string>((done) => {
        let a = "";
        const s = connect(p.port, "127.0.0.1", () =>
          s.write("CONNECT example.com:443 HTTP/1.1\r\nhost: example.com:443\r\n\r\n"),
        );
        s.on("data", (c: Buffer) => {
          a += c.toString("utf8");
        });
        s.on("close", () => done(a));
      });
      expect(answer).toMatch(/^HTTP\/1.1 403/);
      expect(await p.post('{"model":"a","messages":[]}')).toBe(200);
      expect(p.got).toEqual(['{"model":"a","messages":[]}']);
    } finally {
      p.close();
    }
  });
});

describe("forwardHeaders", () => {
  it("keeps only the allowed headers, and sets the host, the key, the type and the length", () => {
    const req = {
      headers: {
        "anthropic-version": "2023-06-01",
        "x-stainless-arch": "x64",
        "content-type": "text/plain",
        "x-api-key": "dummy",
        authorization: "Bearer t",
        cookie: "c",
        host: "spl-model-api:8080",
        "x-forwarded-for": "1.2.3.4",
      },
    } as unknown as IncomingMessage;
    expect(forwardHeaders(req, "api.anthropic.com", "real", 12)).toEqual({
      "anthropic-version": "2023-06-01",
      "x-stainless-arch": "x64",
      host: "api.anthropic.com",
      "x-api-key": "real",
      "content-type": "application/json",
      "content-length": "12",
    });
  });
});

describe("runArgs with a network", () => {
  const base = {
    ...{ name: "n", user: "1001:1001", binds: [], workdir: "/tmp", env: {}, byName: [] },
    ...{ image: "sha256:x", command: ["true"] },
  };
  it("adds the network, its alias and the DNS server as single words, before the mounts", () => {
    const args = runArgs({ ...base, network: { name: "net", alias: "a", dns: "192.0.2.1" } });
    expect(args).toContain("--network=net");
    expect(args).toContain("--network-alias=a");
    expect(args).toContain("--dns=192.0.2.1");
    expect(args.indexOf("--network=net")).toBeGreaterThan(args.indexOf("--pull=never"));
    expect(args.indexOf("--network=net")).toBeLessThan(args.indexOf("--workdir"));
  });
  it("adds nothing without one", () => {
    expect(runArgs(base).some((a) => a.startsWith("--network") || a.startsWith("--dns"))).toBe(
      false,
    );
  });
});
