// The model API proxy (S-038, docs/bench/container.md "Network"). It runs in its own container of
// the agent's image, on the agent's internal network and on a network with a route out, and is the
// only way out of the agent's container. It holds the real key, which reaches it by name only.
//
// It is a reverse proxy, not a CONNECT proxy: the agent's ANTHROPIC_BASE_URL names it over plain
// HTTP on the internal network, and it sends each allowed request on to the one upstream it was
// started with, over TLS, with the real key. The request never chooses the host.
//
// Run as: node proxy.js '<configuration JSON>', with the key in ANTHROPIC_API_KEY.
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { say, warn } from "../security/common.js";

export interface ProxyConfig {
  /** The port it listens on, on the addresses its container has when it starts (`startAddresses`). */
  listen: number;
  /** The one upstream, `https://<host>`: every allowed request goes there, whatever it names. */
  upstream: string;
  /** The paths it forwards, alone or with `QUERY`; anything else gets 403. */
  paths: string[];
  /** The study's model (S-049): a body whose `model` is anything else gets 403. */
  model: string;
}

/** A key the proxy can send as a header: printable ASCII, no space (round 1, N1). */
export const KEY_SHAPE = /^[\x21-\x7e]+$/;
/** The most connections at once: each may buffer up to MAX_BODY (round 1, N4). */
export const MAX_CONNECTIONS = 16;

/** The most a request body may hold: the Messages API's own limit. */
export const MAX_BODY = 32 * 1024 * 1024;

/** The one query the pinned CLI sends (S-083); a target with any other gets 403. */
const QUERY = "?beta=true";

/** Request headers passed on as they are. Every other one is dropped. */
const PASSED =
  /^(accept|accept-encoding|user-agent|anthropic-version|anthropic-beta|x-app|x-stainless-[a-z-]+|x-claude-code-session-id)$/;
/** Response headers never passed back: hop-by-hop ones and cookies. */
const DROPPED =
  /^(connection|keep-alive|transfer-encoding|te|trailer|upgrade|proxy-[a-z-]+|set-cookie|content-length)$/;

/** Content sources the API does not fetch: anything else (`url`, `file`) it reads from outside. */
const INLINE_SOURCES = new Set(["base64", "text", "content"]);

/**
 * Whether any block under `roots`, at any depth, has a source the API would fetch. A tool call's
 * `input` is the model's own arguments, which the API never fetches, so it is not read.
 */
function fetchedSource(roots: unknown[]): boolean {
  for (const stack = [...roots]; stack.length > 0; ) {
    const v = stack.pop();
    if (typeof v !== "object" || v === null) continue;
    const { source, type, ...rest } = v as Record<string, unknown>;
    if (typeof source === "object" && source !== null && !Array.isArray(source)) {
      if (!INLINE_SOURCES.has((source as { type?: unknown }).type as string)) return true;
    }
    if (type === "tool_use") delete rest.input;
    stack.push(source);
    if (typeof type === "object") stack.push(type); // a string would only take memory (#174)
    for (const x of Object.values(rest)) stack.push(x); // one by one: a huge list must not throw
  }
  return false;
}

/** Why a request is refused, or undefined when it may go on. */
export function refusal(method: string, url: string, body: Buffer, c: ProxyConfig) {
  if (!url.startsWith("/")) return "only origin-form requests: the proxy chooses the host";
  if (method !== "POST") return "only POST";
  const path = url.split("?")[0] as string;
  if (!c.paths.includes(path)) return "path not allowed";
  if (url !== path && url !== path + QUERY) return "query not allowed";
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return "the body is not JSON";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return "the body is not a JSON object";
  const o = parsed as Record<string, unknown>;
  // The last of duplicate keys, as the body forwarded is the object checked (S-049).
  if (o.model !== c.model) return "the body's model is not the study's model";
  if (Object.hasOwn(o, "fallbacks")) return "a second model is not allowed"; // one per request
  // The API reaches the outside for these: an MCP server it calls, or a server tool (web search,
  // web fetch, code execution). Only plain tools, which the CLI runs in the container, pass.
  if ("mcp_servers" in o) return "mcp_servers is not allowed";
  const tools = o.tools ?? [];
  if (!Array.isArray(tools)) return "tools is not a list";
  for (const t of tools) {
    const type = (t as { type?: unknown } | null)?.type;
    if (type !== undefined && type !== "custom") return "a server tool is not allowed";
  }
  // An image or a document from a URL or an uploaded file: the API would fetch it (round 1, B1).
  if (fetchedSource([o.messages, o.system])) return "a source the API fetches is not allowed";
  return undefined;
}

/**
 * The headers of the forwarded request: the allowed ones, the upstream's host and the key. The
 * content type is the proxy's own, since the body is JSON that it wrote itself (S-083).
 */
export function forwardHeaders(req: IncomingMessage, host: string, key: string, length: number) {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (PASSED.test(name) && typeof value === "string") out[name] = value;
  }
  return {
    ...out,
    host,
    "x-api-key": key,
    "content-type": "application/json",
    "content-length": String(length),
  };
}

/** Parses and checks the configuration argument; throws on anything unexpected. */
export function parseConfig(text: string | undefined): ProxyConfig {
  const c = JSON.parse(text ?? "") as ProxyConfig;
  const url = new URL(c.upstream);
  const ok =
    Number.isInteger(c.listen) &&
    c.listen > 0 &&
    c.listen < 65536 &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.pathname === "/" &&
    url.username === "" &&
    url.password === "" &&
    Array.isArray(c.paths) &&
    c.paths.every((p) => typeof p === "string" && p.startsWith("/")) &&
    typeof c.model === "string" &&
    c.model !== "";
  if (!ok) throw new Error("the proxy's configuration is not valid");
  return c;
}

/** Answers with an error, or cuts the answer when its head is already sent. */
const fail = (res: ServerResponse, status: number, message: string) => {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify({ type: "error", error: { type: "proxy_error", message } }));
};

/**
 * The addresses to listen on: those the container has when the proxy starts, before it joins the
 * network with a route out, so nothing on that network reaches it (round 1, N5). IPv6 link-local
 * ones are left out: they need a scope, and the agent's network does not name the proxy by them.
 */
export const startAddresses = () =>
  Object.values(networkInterfaces())
    .flat()
    .map((a) => a?.address ?? "")
    .filter((a) => a !== "" && !a.toLowerCase().startsWith("fe80:"));

/** Starts the proxy on `host` (every address when undefined); resolves once it listens. */
export function serve(c: ProxyConfig, key: string, host?: string) {
  const up = new URL(c.upstream);
  const send = up.protocol === "https:" ? httpsRequest : httpRequest;
  const server = createServer((req, res) => {
    // Tiny chunks are joined every 1,024: one Buffer per byte would exhaust the heap (round 3, N2).
    const chunks: Buffer[] = [];
    let small: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        fail(res, 413, "the body is too large");
        req.destroy();
        return;
      }
      small.push(chunk);
      if (small.length === 1024) {
        chunks.push(Buffer.concat(small));
        small = [];
      }
    });
    req.on("end", () => {
      const raw = Buffer.concat([...chunks, ...small]);
      chunks.length = 0; // and `small`: a request that waits for the upstream holds one body
      small = [];
      let body: Buffer;
      try {
        const why = refusal(req.method ?? "", req.url ?? "", raw, c);
        if (why !== undefined) return fail(res, 403, why);
        // The object as checked, never the bytes: a duplicate key reads one way only (round 1, N2).
        body = Buffer.from(JSON.stringify(JSON.parse(raw.toString("utf8"))));
      } catch {
        return fail(res, 403, "the body cannot be checked"); // too deep for the stack (round 2, N1)
      }
      if (body.length > MAX_BODY) return fail(res, 413, "the body is too large");
      const out = send(
        {
          protocol: up.protocol,
          hostname: up.hostname,
          port: up.port || undefined,
          method: "POST",
          path: req.url,
          headers: forwardHeaders(req, up.host, key, body.length),
        },
        (answer) => {
          const headers: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(answer.headers)) {
            if (!DROPPED.test(name) && value !== undefined) headers[name] = value;
          }
          res.writeHead(answer.statusCode ?? 502, headers);
          answer.on("error", () => res.destroy());
          answer.pipe(res);
        },
      );
      out.on("error", () => fail(res, 502, "the upstream cannot be reached"));
      res.on("close", () => out.destroy()); // the agent went away: so does the upstream request
      out.end(body);
    });
  });
  // A CONNECT request (a tunnel to a host the agent names) is refused, never answered.
  server.on("connect", (_req, socket) => {
    socket.on("error", () => {}); // a reset must not stop the proxy (round 1, N1)
    // Closed, not half-closed: a client that keeps its side open must not hold a slot (round 3, N1).
    socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n", () => socket.destroy());
  });
  server.maxConnections = MAX_CONNECTIONS;
  return new Promise<typeof server>((done, refuse) => {
    server.once("error", refuse);
    server.listen(c.listen, host, () => done(server));
  });
}

/** As a program: the configuration in argv, the key from the environment (then dropped). */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  delete process.env.ANTHROPIC_API_KEY;
  let config: ProxyConfig;
  try {
    config = parseConfig(process.argv[2]);
    if (!KEY_SHAPE.test(key))
      throw new Error("no key, or a key with a space or a control character");
  } catch (err) {
    warn(`spl proxy: ${(err as Error).message}`);
    process.exit(1);
  }
  Promise.all(startAddresses().map((host) => serve(config, key, host))).then(
    () => say(`listening ${config.listen}`),
    (err: Error) => {
      warn(`spl proxy: cannot listen: ${err.message}`);
      process.exit(1);
    },
  );
}
