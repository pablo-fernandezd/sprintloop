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
import { fileURLToPath } from "node:url";

export interface ProxyConfig {
  /** The port it listens on, on every interface of its container. */
  listen: number;
  /** The one upstream, `https://<host>`: every allowed request goes there, whatever it names. */
  upstream: string;
  /** The paths it forwards (the query is kept); anything else gets 403. */
  paths: string[];
}

/** The most a request body may hold: the Messages API's own limit. */
export const MAX_BODY = 32 * 1024 * 1024;

/** Request headers passed on as they are. Every other one is dropped. */
const PASSED =
  /^(accept|accept-encoding|content-type|user-agent|anthropic-version|anthropic-beta|x-app|x-stainless-[a-z-]+|x-claude-code-session-id)$/;
/** Response headers never passed back: hop-by-hop ones and cookies. */
const DROPPED =
  /^(connection|keep-alive|transfer-encoding|te|trailer|upgrade|proxy-[a-z-]+|set-cookie|content-length)$/;

/** Why a request is refused, or undefined when it may go on. */
export function refusal(method: string, url: string, body: Buffer, c: ProxyConfig) {
  if (!url.startsWith("/")) return "only origin-form requests: the proxy chooses the host";
  if (method !== "POST") return "only POST";
  if (!c.paths.includes(url.split("?")[0] as string)) return "path not allowed";
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return "the body is not JSON";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return "the body is not a JSON object";
  const o = parsed as Record<string, unknown>;
  // The API reaches the outside for these: an MCP server it calls, or a server tool (web search,
  // web fetch, code execution). Only plain tools, which the CLI runs in the container, pass.
  if ("mcp_servers" in o) return "mcp_servers is not allowed";
  const tools = o.tools ?? [];
  if (!Array.isArray(tools)) return "tools is not a list";
  for (const t of tools) {
    const type = (t as { type?: unknown } | null)?.type;
    if (type !== undefined && type !== "custom") return "a server tool is not allowed";
  }
  return undefined;
}

/** The headers of the forwarded request: the allowed ones, the upstream's host and the key. */
export function forwardHeaders(req: IncomingMessage, host: string, key: string, length: number) {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (PASSED.test(name) && typeof value === "string") out[name] = value;
  }
  return { ...out, host, "x-api-key": key, "content-length": String(length) };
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
    c.paths.every((p) => typeof p === "string" && p.startsWith("/"));
  if (!ok) throw new Error("the proxy's configuration is not valid");
  return c;
}

/** Answers with an error, or cuts the answer when its head is already sent. */
const fail = (res: ServerResponse, status: number, message: string) => {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify({ type: "error", error: { type: "proxy_error", message } }));
};

/** Starts the proxy; resolves once it listens. */
export function serve(c: ProxyConfig, key: string) {
  const up = new URL(c.upstream);
  const send = up.protocol === "https:" ? httpsRequest : httpRequest;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        fail(res, 413, "the body is too large");
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const why = refusal(req.method ?? "", req.url ?? "", body, c);
      if (why !== undefined) return fail(res, 403, why);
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
    socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
  });
  return new Promise<typeof server>((done, refuse) => {
    server.once("error", refuse);
    server.listen(c.listen, () => done(server));
  });
}

/** As a program: the configuration in argv, the key from the environment (then dropped). */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  delete process.env.ANTHROPIC_API_KEY;
  let config: ProxyConfig;
  try {
    config = parseConfig(process.argv[2]);
    if (key === "") throw new Error("the proxy has no key");
  } catch (err) {
    console.error(`spl proxy: ${(err as Error).message}`);
    process.exit(1);
  }
  serve(config, key).then(
    () => console.log(`listening ${config.listen}`),
    (err: Error) => {
      console.error(`spl proxy: cannot listen: ${err.message}`);
      process.exit(1);
    },
  );
}
