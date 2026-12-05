import type { IncomingMessage } from "node:http";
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
import { forwardHeaders, parseConfig, refusal } from "../../../src/bench/proxy.js";

const config = parseConfig(proxyConfig());
const body = (o: unknown) => Buffer.from(JSON.stringify(o));
const ok = { model: "model-a", messages: [] };

describe("the proxy's configuration", () => {
  it("names the one API host and the Messages paths, and no secret", () => {
    expect(config).toEqual({ listen: PROXY_PORT, upstream: API_UPSTREAM, paths: API_PATHS });
    expect(API_UPSTREAM).toBe("https://api.anthropic.com");
    expect(proxyConfig()).not.toMatch(/sk-ant|key/i);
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
  it("lets a Messages request with plain tools through, with or without a query", () => {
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

describe("forwardHeaders", () => {
  it("keeps only the allowed headers, and sets the host, the key and the length", () => {
    const req = {
      headers: {
        "anthropic-version": "2023-06-01",
        "x-stainless-arch": "x64",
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
