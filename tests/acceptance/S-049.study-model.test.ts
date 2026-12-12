// Acceptance tests for S-049. Locked oracle: do not edit while S-049 is in progress.
//
// No test needs Docker or the network. AC1's runner part uses S-038's stub `docker` (first on
// PATH, logging every call, emulating the proxy's container); AC1's proxy part runs the proxy
// program on this host against a local stub upstream; AC2 drives the pinned CLI offline, through
// `spl bench run`, against a local stub of the Messages API; AC3 builds replicas as S-032's tests do.
// Run as root, the container tests run spl as uid 1001 (the runner refuses root), so they run
// everywhere.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const PROXY_JS = resolve("dist/bench/proxy.js");
const IMAGE_PROXY = "/usr/local/lib/node_modules/sprintloop/dist/bench/proxy.js";
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const AGENT = ROOT
  ? { uid: 1001, gid: 1001 }
  : { uid: process.getuid?.(), gid: process.getgid?.() };
const USER = `${AGENT.uid}:${AGENT.gid}`;
const IMAGES = { "bench:p": `sha256:${"c3".repeat(32)}` };
const ID = IMAGES["bench:p"];
// An obviously fake key: the runner's "real" one. Assembled at run
// time, so that no line of the source has a credential's shape (docs/security/secure-coding.md, 6).
const KEY = ["sk", "ant", "FAKE-s049-real-key-never-in-the-agent-4Vm"].join("-");
const UPSTREAM = "https://api.anthropic.com";
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s049-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  own("0:0");
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "docker-state");
const DOCKER_DIR = join(scratch, "docker-bin");
for (const d of [TMP, HOME, STATE, DOCKER_DIR]) mkdirSync(d);

const read = (path: string) => readFileSync(path, "utf8");
const lines = (text: string) => text.split("\n").filter((l) => l !== "");

// ---------------------------------------------------------------------------------------------
// The stub docker. STUB_FAIL names one failure: "create" (every `network create`), "create-egress"
// (the second one), "connect", "proxy-exit" (the proxy exits before it listens), "net-rm" (every
// `network rm`). STUB_PROXY_DIE names a file: the proxy exits once it exists.

writeFileSync(
  join(DOCKER_DIR, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const LOG = process.env.STUB_DOCKER_LOG;
const STATE = process.env.STUB_DOCKER_STATE;
const FAIL = process.env.STUB_FAIL ?? "";
const IMAGES = JSON.parse(process.env.STUB_IMAGES ?? "{}");
const log = (o) => appendFileSync(LOG, JSON.stringify({ argv, at: Date.now(), ...o }) + "\\n");
const stateOf = (name) => join(STATE, name + ".json");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const cmd = argv[0];
if (cmd === "image") {
  const id = IMAGES[argv.at(-1)];
  log({});
  if (!id) process.exit(1);
  console.log(id);
  process.exit(0);
}
if (cmd === "network") {
  const nets = join(STATE, "networks.json");
  const known = existsSync(nets) ? JSON.parse(readFileSync(nets, "utf8")) : [];
  if (argv[1] === "create") {
    const creates = known.length;
    const fail = FAIL === "create" || (FAIL === "create-egress" && !argv.includes("--internal"));
    log({ fail });
    if (fail) process.exit(1);
    known.push(argv.at(-1));
    writeFileSync(nets, JSON.stringify(known));
    process.exit(0);
  }
  if (argv[1] === "rm") {
    const fail = FAIL === "net-rm";
    log({ fail, known: known.includes(argv.at(-1)) });
    if (fail) process.exit(1);
    writeFileSync(nets, JSON.stringify(known.filter((n) => n !== argv.at(-1))));
    process.exit(0);
  }
  const fail = argv[1] === "connect" && FAIL === "connect";
  log({ fail });
  process.exit(fail ? 1 : 0);
}
if (cmd === "kill" || cmd === "rm") {
  const name = argv.at(-1);
  if (!existsSync(stateOf(name))) { log({ known: false }); process.exit(1); }
  const st = JSON.parse(readFileSync(stateOf(name), "utf8"));
  log({ known: true, name, alive: alive(st.pid) });
  try { process.kill(-st.pid, "SIGKILL"); } catch {}
  process.exit(0);
}
if (cmd === "run") {
  const VALUED = new Set(["--name", "--user", "--security-opt", "--tmpfs", "--pids-limit", "--mount", "--workdir", "-e"]);
  const o = { env: [] };
  let i = 1;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    if (VALUED.has(argv[i])) {
      if (argv[i] === "-e") o.env.push(argv[i + 1]);
      else o[argv[i]] = argv[i + 1];
      i++;
    }
  }
  const image = argv[i];
  const command = argv.slice(i + 1);
  if (!Object.values(IMAGES).includes(image)) { log({ noImage: image }); process.exit(125); }
  const env = { PATH: process.env.STUB_BIN + ":/usr/bin:/bin", IN_STUB_CONTAINER: "1" };
  for (const e of o.env) {
    const at = e.indexOf("=");
    if (at > 0) env[e.slice(0, at)] = e.slice(at + 1);
    else if (process.env[e] !== undefined) env[e] = process.env[e];
  }
  const proxy = command[0] === "node" && command[1] === ${JSON.stringify(IMAGE_PROXY)};
  let file = command[0], args = command.slice(1);
  if (proxy) {
    writeFileSync(join(STATE, o["--name"] + ".env.json"), JSON.stringify(env));
    const die = process.env.STUB_PROXY_DIE ?? "";
    const body = FAIL === "proxy-exit"
      ? "process.exit(1)"
      : "console.log('listening 8080'); setInterval(() => { if (" + JSON.stringify(die) + " && require('fs').existsSync(" + JSON.stringify(die) + ")) process.exit(1); }, 100)";
    file = process.execPath;
    args = ["-e", body];
  }
  const child = spawn(file, args, { cwd: o["--workdir"], env, stdio: ["ignore", "inherit", "inherit"], detached: true });
  writeFileSync(stateOf(o["--name"]), JSON.stringify({ pid: child.pid }));
  log({ name: o["--name"], proxy });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
chmodSync(join(DOCKER_DIR, "docker"), 0o755);

type Plan = Record<string, { sh?: string[] }>;
interface Call {
  argv: string[];
  at: number;
  name?: string;
  proxy?: boolean;
  known?: boolean;
  alive?: boolean;
  fail?: boolean;
}

let images = 0;
/** A stub image: its `claude` logs each start with its environment and runs the story's actions. */
function image(plan: Plan = {}) {
  const bin = join(scratch, "images", String(images++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "claude.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ story: "version", env: process.env }) + "\\n");
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ story, env: process.env }) + "\\n");
for (const sh of (${JSON.stringify(plan)})[story]?.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
  );
  writeFileSync(join(bin, "spl"), "#!/bin/sh\necho 7.7.7\n");
  chmodSync(join(bin, "claude"), 0o755);
  chmodSync(join(bin, "spl"), 0o755);
  return { bin, log, docker: join(bin, "docker.jsonl") };
}
type Img = ReturnType<typeof image>;

/**
 * As root, the scratch belongs to uid 1001 while spl runs, and to root while the test reads it, so
 * the tests also run as root without DAC override: a folder is given to root before its entries,
 * and to 1001 after them.
 */
function own(user = USER, path = scratch): void {
  if (!ROOT) return;
  const [uid, gid] = user.split(":").map(Number) as [number, number];
  const stat = lstatSync(path);
  if (uid === 0) lchownSync(path, uid, gid);
  if (stat.isDirectory()) for (const name of readdirSync(path)) own(user, join(path, name));
  if (uid !== 0) lchownSync(path, uid, gid);
}

function envFor(img: Img, extra: Record<string, string | undefined>, docker = img.docker) {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    ANTHROPIC_API_KEY: KEY,
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: undefined,
    NO_PROXY: undefined,
    PATH: `${DOCKER_DIR}:${process.env.PATH}`,
    STUB_BIN: img.bin,
    STUB_DOCKER_LOG: docker,
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify(IMAGES),
    ...extra,
  };
  for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
  return merged as NodeJS.ProcessEnv;
}

const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];

function spl(
  args: string[],
  img: Img,
  extra: Record<string, string | undefined> = {},
  docker?: string,
) {
  own();
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: envFor(img, extra, docker),
    timeout: LONG,
  });
  own("0:0");
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepare(img: Img, bench = BENCH, condition = "full"): string {
  const dir = join(scratch, `rep-${outs++}`);
  const r = spl(
    [
      ...["bench", "prepare", bench, "--condition", condition, "--replica", "1"],
      ...["--out", dir, "--repo", BUNDLE, "--container", "bench:p"],
    ],
    img,
    {},
    `${img.docker}.prepare`,
  );
  expect(r.code, r.out).toBe(0);
  return dir;
}

const benchRun = (
  dir: string,
  img: Img,
  extra: Record<string, string | undefined> = {},
  more: string[] = [],
  docker?: string,
) =>
  spl(
    ["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:p", ...more],
    img,
    extra,
    docker,
  );

const calls = (log: string): Call[] =>
  existsSync(log) ? lines(read(log)).map((l) => JSON.parse(l) as Call) : [];
const starts = (img: Img) =>
  existsSync(img.log)
    ? lines(read(img.log))
        .map((l) => JSON.parse(l) as { story: string; env: Record<string, string> })
        .filter((e) => e.story !== "version")
    : [];

/** A `docker run` argument list: its options in order, the image and the command. */
function parseRun(argv: string[]) {
  const VALUED = [
    "--name",
    "--user",
    "--security-opt",
    "--tmpfs",
    "--pids-limit",
    "--mount",
    "--workdir",
    "-e",
  ];
  const options: string[][] = [];
  let i = 1;
  for (; i < argv.length && (argv[i] as string).startsWith("-"); i++) {
    if (VALUED.includes(argv[i] as string)) {
      options.push([argv[i] as string, argv[i + 1] as string]);
      i++;
    } else options.push([argv[i] as string]);
  }
  const of = (name: string) => options.filter((o) => o[0] === name).map((o) => o[1] as string);
  const flags = options.filter((o) => o.length === 1).map((o) => o[0] as string);
  return { options, of, flags, image: argv[i] as string, command: argv.slice(i + 1) };
}

const proxyRun = (log: string) => calls(log).filter((c) => c.argv[0] === "run" && c.proxy);

// ---------------------------------------------------------------------------------------------
// AC1, the runner's part: SPL_BENCH_MODEL is in the proxy's configuration, and a name the CLI would
// send as another one is refused before anything starts.

const configOf = (log: string) => {
  const p = proxyRun(log);
  expect(p).toHaveLength(1);
  const run = parseRun((p[0] as Call).argv);
  expect(run.image).toBe(ID);
  expect(run.command.slice(0, 2)).toEqual(["node", IMAGE_PROXY]);
  expect(run.command).toHaveLength(3);
  return { run, config: JSON.parse(run.command[2] as string) as Record<string, unknown> };
};

let plains = 0;
/** A replica prepared without --container, run with the image's stub claude on the host. */
function preparePlain(img: Img): string {
  const dir = join(scratch, `plain-${plains++}`);
  const r = spl(
    [
      ...["bench", "prepare", BENCH, "--condition", "baseline", "--replica", "1"],
      ...["--out", dir, "--repo", BUNDLE, "--claude", join(img.bin, "claude")],
    ],
    img,
    {},
    `${img.docker}.prepare`,
  );
  expect(r.code, r.out).toBe(0);
  return dir;
}

// Names the pinned CLI sends as another name (a short name, a suffix, another case), or that are
// no model's full name at all. None of them is in a locked or strict file's SPL_BENCH_MODEL.
const REFUSED = [
  "default",
  "best",
  "modela",
  "model-a[1m]",
  "Model-A",
  "MODEL-A",
  "model a",
  " model-a",
  "model-a ",
  "model-a\n",
  "-model-a",
  "model-a/b",
  "model-a:0",
  `m-${"a".repeat(200)}`,
];

describe("S-049 AC1: the runner gives the proxy the study's model", () => {
  it("puts SPL_BENCH_MODEL in the configuration: model-a for one replica, model-b for another", () => {
    for (const model of ["model-a", "model-b"]) {
      const img = image({ "S-001": { sh: ["echo one > one.txt"] } });
      const dir = prepare(img);
      const r = benchRun(dir, img, { SPL_BENCH_MODEL: model });
      expect(r.code, r.out).toBe(0);
      expect(starts(img).map((e) => e.story)).toEqual(STORIES);
      const { run, config } = configOf(img.docker);
      expect(config).toEqual({ listen: 8080, upstream: UPSTREAM, paths: PATHS, model });
      // The key still by name only; the configuration holds no secret.
      expect(run.of("-e")).toEqual(["ANTHROPIC_API_KEY"]);
      expect(run.command[2]).not.toContain(KEY);
      expect(r.out).not.toContain(KEY);
    }
  });

  it("accepts a full name with digits, dots and underscores", () => {
    const img = image();
    const dir = prepare(img);
    const r = benchRun(dir, img, { SPL_BENCH_MODEL: "m-0.1_b" });
    expect(r.code, r.out).toBe(0);
    expect(configOf(img.docker).config.model).toBe("m-0.1_b");
  });

  it("refuses a name the CLI would send as another one, before any network, proxy or story", () => {
    const img = image();
    const dir = prepare(img);
    REFUSED.forEach((model, i) => {
      const docker = `${img.docker}.refused-${i}`;
      const r = benchRun(dir, img, { SPL_BENCH_MODEL: model }, [], docker);
      expect(r.code, JSON.stringify(model)).not.toBe(0);
      expect(r.out).toContain("SPL_BENCH_MODEL");
      expect(r.out).not.toContain(KEY);
      const made = calls(docker).filter((c) => c.argv[0] === "run" || c.argv[0] === "network");
      expect(made, JSON.stringify(model)).toEqual([]);
      expect(existsSync(join(dir, "runs"))).toBe(false);
      expect(starts(img)).toEqual([]);
    });
    // The same replica then runs with a full name.
    const r = benchRun(dir, img, { SPL_BENCH_MODEL: "model-b" });
    expect(r.code, r.out).toBe(0);
    expect(starts(img).map((e) => e.story)).toEqual(STORIES);
  });

  it("refuses such a name without --container too, and runs the replica with a full name", () => {
    const img = image();
    const dir = preparePlain(img);
    const claude = join(img.bin, "claude");
    const plainRun = (model: string) =>
      spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", claude], img, {
        SPL_BENCH_MODEL: model,
      });
    for (const model of ["default", "model-b[1m]", "Model-B"]) {
      const r = plainRun(model);
      expect(r.code, model).not.toBe(0);
      expect(r.out).toContain("SPL_BENCH_MODEL");
      expect(existsSync(join(dir, "runs"))).toBe(false);
      expect(starts(img)).toEqual([]);
    }
    const r = plainRun("model-b");
    expect(r.code, r.out).toBe(0);
    expect(starts(img).map((e) => e.story)).toEqual(STORIES);
  });
});

// ---------------------------------------------------------------------------------------------
// AC1, the proxy's part: the proxy program on this host, against a local stub upstream.

interface Got {
  method?: string;
  url?: string;
  body: string;
}

const freePort = () =>
  new Promise<number>((done) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => done(typeof a === "object" && a ? a.port : 0));
    });
  });

function startProxyProgram(config: unknown) {
  return spawn(process.execPath, [PROXY_JS, JSON.stringify(config)], {
    env: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: KEY },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Resolves once the proxy prints that it listens; keeps everything it prints. */
function listening(proxy: ChildProcess, out: { text: string }) {
  return new Promise<void>((done, fail) => {
    proxy.stdout?.on("data", (c: Buffer) => {
      out.text += c.toString();
      if (/^listening \d+$/m.test(out.text)) done();
    });
    proxy.stderr?.on("data", (c: Buffer) => {
      out.text += c.toString();
    });
    proxy.on("exit", () => fail(new Error(`the proxy exited: ${out.text}`)));
  });
}

type Answer = { status: number; text: string };

/** Sends a request; `chunks` are written one by one (chunked) unless `length` is set. */
function send(
  port: number,
  path: string,
  chunks: Buffer[],
  o: { method?: string; headers?: Record<string, string>; chunked?: boolean } = {},
) {
  return new Promise<Answer>((done) => {
    const size = chunks.reduce((n, c) => n + c.length, 0);
    const r = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: o.method ?? "POST",
        path,
        headers: {
          "content-type": "application/json",
          ...(o.chunked ? { "transfer-encoding": "chunked" } : { "content-length": size }),
          ...o.headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (c: Buffer) => {
          text += c.toString();
        });
        res.on("end", () => done({ status: res.statusCode ?? 0, text }));
        res.on("error", () => done({ status: res.statusCode ?? 0, text }));
      },
    );
    r.on("error", () => done({ status: 0, text: "" }));
    for (const c of chunks) r.write(c);
    r.end();
  });
}
const json = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v));

describe("S-049 AC1: the proxy forwards a body for the study's model only", () => {
  let upstream: Server;
  let upstreamPort = 0;
  const got: Got[] = [];
  const proxies: Record<string, { port: number; proc: ChildProcess; out: { text: string } }> = {};

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        got.push({ method: req.method, url: req.url, body: Buffer.concat(parts).toString() });
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"upstream":"yes"}');
      });
    });
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", () => done()));
    const a = upstream.address();
    upstreamPort = typeof a === "object" && a ? a.port : 0;
    for (const model of ["model-a", "model-b"]) {
      const port = await freePort();
      const proc = startProxyProgram({
        listen: port,
        upstream: `http://127.0.0.1:${upstreamPort}`,
        paths: PATHS,
        model,
      });
      const out = { text: "" };
      proxies[model] = { port, proc, out };
      await listening(proc, out);
    }
  }, LONG);

  afterAll(() => {
    for (const p of Object.values(proxies)) p.proc.kill("SIGKILL");
    upstream?.close();
  });

  const portOf = (model: string) => (proxies[model] as { port: number }).port;

  it("forwards a body for its model on both paths, the query kept and the body unchanged", async () => {
    for (const [model, other] of [
      ["model-a", "model-b"],
      ["model-b", "model-a"],
    ] as const) {
      for (const path of ["/v1/messages?beta=true", "/v1/messages/count_tokens"]) {
        got.length = 0;
        const body = { model, max_tokens: 1, messages: [{ role: "user", content: "hi" }] };
        const ok = await send(portOf(model), path, [json(body)]);
        expect(ok.status, `${model} ${path}`).toBe(200);
        expect(ok.text).toBe('{"upstream":"yes"}');
        expect(got).toHaveLength(1);
        expect(got[0]?.url).toBe(path);
        expect(JSON.parse(got[0]?.body as string)).toEqual(body);
        // The other model, on the same path, reaches nothing.
        got.length = 0;
        const no = await send(portOf(model), path, [json({ ...body, model: other })]);
        expect(no.status, `${other} to ${model}'s proxy`).toBe(403);
        expect(got).toEqual([]);
      }
    }
  });

  it("refuses a body whose model is another name, missing or not a string, and forwards nothing", async () => {
    const base = { max_tokens: 1, messages: [] };
    const bodies: unknown[] = [
      { ...base, model: "model-c" },
      { ...base, model: "MODEL-A" },
      { ...base, model: "model-a " },
      { ...base, model: " model-a" },
      { ...base, model: "model-a\u0000" },
      { ...base, model: "" },
      base,
      { ...base, model: null },
      { ...base, model: 1 },
      { ...base, model: true },
      { ...base, model: ["model-a"] },
      { ...base, model: { id: "model-a" } },
      { ...base, Model: "model-a" },
      { ...base, metadata: { model: "model-a" } },
      '{"model":"model-a","messages":[],"model":"model-c"}',
      '{"\\u006dodel":"model-c","messages":[]}',
    ];
    for (const path of PATHS) {
      got.length = 0;
      for (const b of bodies) {
        const r = await send(portOf("model-a"), path, [json(b)]);
        expect(r.status, `${path} ${JSON.stringify(b)}`).toBe(403);
        expect(r.text).not.toContain(KEY);
      }
      expect(got).toEqual([]);
    }
  });

  it("checks and forwards the last of duplicate keys, so the body reads one way only", async () => {
    got.length = 0;
    const r = await send(portOf("model-a"), "/v1/messages", [
      json('{"model":"model-c","messages":[],"model":"model-a"}'),
    ]);
    expect(r.status).toBe(200);
    expect(got).toHaveLength(1);
    expect(got[0]?.body.match(/"model"/g)).toHaveLength(1);
    expect(JSON.parse(got[0]?.body as string)).toEqual({ model: "model-a", messages: [] });
    got.length = 0;
    const escaped = await send(portOf("model-a"), "/v1/messages", [
      json('{"\\u006dodel":"model-a","messages":[]}'),
    ]);
    expect(escaped.status).toBe(200);
    expect(JSON.parse(got[0]?.body as string)).toEqual({ model: "model-a", messages: [] });
  });

  it("reads a chunked body whole: forwards it for its model, refuses it for another", async () => {
    const pieces = (text: string) => [...text].map((c) => Buffer.from(c));
    got.length = 0;
    const no = await send(portOf("model-a"), "/v1/messages", pieces('{"model":"model-c"}'), {
      chunked: true,
    });
    expect(no.status).toBe(403);
    // The study's model first, another one last, across chunks.
    const late = '{"model":"model-a","messages":[],"model":"model-c"}';
    const split = await send(portOf("model-a"), "/v1/messages", pieces(late), { chunked: true });
    expect(split.status).toBe(403);
    expect(got).toEqual([]);
    const yes = await send(
      portOf("model-a"),
      "/v1/messages",
      pieces('{"model":"model-a","messages":[]}'),
      { chunked: true },
    );
    expect(yes.status).toBe(200);
    expect(got.map((g) => JSON.parse(g.body))).toEqual([{ model: "model-a", messages: [] }]);
  });

  it("refuses an encoded body it cannot read, whatever model it names, and forwards nothing", async () => {
    got.length = 0;
    for (const model of ["model-a", "model-c"]) {
      const body = gzipSync(json({ model, messages: [] }));
      for (const encoding of ["gzip", "identity"]) {
        const r = await send(portOf("model-a"), "/v1/messages", [body], {
          headers: { "content-encoding": encoding },
        });
        expect(r.status, `${model} ${encoding}`).toBe(403);
      }
    }
    expect(got).toEqual([]);
  });

  it("refuses a body over the limit, another method or another path, even for its model", async () => {
    got.length = 0;
    const big = `{"model":"model-a","messages":[],"x":"${"a".repeat(33 * 1024 * 1024)}"}`;
    const r = await send(portOf("model-a"), "/v1/messages", [Buffer.from(big)]);
    expect([0, 403, 413]).toContain(r.status);
    const body = json({ model: "model-a", messages: [] });
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await send(portOf("model-a"), "/v1/messages", [body], { method })).status).toBe(403);
    }
    for (const path of [
      "/v1/messages/",
      "/v1/messages/count_tokens/",
      "/v1/messages/batches",
      "/v1/complete",
      "/v1/messages%2F",
    ]) {
      expect((await send(portOf("model-a"), path, [body])).status, path).toBe(403);
    }
    // A query string does not change what is checked.
    const other = json({ model: "model-c", messages: [] });
    for (const path of ["/v1/messages?beta=true", "/v1/messages/count_tokens?model=model-a"]) {
      expect((await send(portOf("model-a"), path, [other])).status, path).toBe(403);
    }
    expect(got).toEqual([]);
  });

  it("refuses a request for another host even for its model", async () => {
    got.length = 0;
    const body = JSON.stringify({ model: "model-a", messages: [] });
    const answer = await new Promise<string>((done) => {
      const s = connect(portOf("model-a"), "127.0.0.1", () =>
        s.write(
          `POST http://other.invalid/v1/messages HTTP/1.1\r\nHost: other.invalid\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
        ),
      );
      let out = "";
      s.on("data", (c) => {
        out += c.toString();
      });
      s.on("close", () => done(out));
      s.on("error", () => done(out));
      setTimeout(() => s.destroy(), 3000);
    });
    expect(answer).toMatch(/^HTTP\/1\.1 403 /);
    expect(got).toEqual([]);
  });

  it("prints only that it listens: no key, no body, no model", () => {
    for (const [model, p] of Object.entries(proxies)) {
      expect(p.out.text, model).toBe(`listening ${p.port}\n`);
    }
  });

  it("refuses to start without the model, or with one that is not a non-empty string", () => {
    const config = { listen: 1, upstream: UPSTREAM, paths: PATHS };
    for (const bad of [
      config,
      { ...config, model: "" },
      { ...config, model: null },
      { ...config, model: 1 },
      { ...config, model: ["model-a"] },
      { ...config, model: { name: "model-a" } },
    ]) {
      const r = spawnSync(process.execPath, [PROXY_JS, JSON.stringify(bad)], {
        env: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: KEY },
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(r.status, JSON.stringify(bad)).not.toBe(0);
      expect(`${r.stdout}`).not.toMatch(/listening/);
      expect(`${r.stdout}${r.stderr}`).not.toContain(KEY);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: the pinned CLI, under the runner's flags (`spl bench run --claude <pinned CLI>`), offline
// against a local stub of the Messages API. Every request it sends is recorded.

const PINNED_CLAUDE = resolve("node_modules/.bin/claude");
const MARK = "SUBTASK-7f3: read the files and say what you see";

interface Sent {
  method?: string;
  url?: string;
  model: unknown;
  hasModel: boolean;
  sub: boolean;
  review: boolean;
}
interface Turn {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

/** As spl, without blocking the event loop (the stub runs in this process). */
function splAsync(args: string[], img: Img, extra: Record<string, string | undefined>) {
  own();
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  return new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(command[0] as string, command.slice(1), {
      env: envFor(img, extra),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString();
    });
    child.stderr.on("data", (c: Buffer) => {
      out += c.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), LONG);
    child.on("close", (code) => {
      clearTimeout(timer);
      own("0:0");
      done({ code, out });
    });
  });
}

function preparePinned(img: Img, condition: string, replica: number): string {
  const dir = join(scratch, `pinned-${condition}-${replica}`);
  const rounds = condition === "baseline" ? [] : ["--review-rounds", "1"];
  const r = spl(
    [
      ...["bench", "prepare", BENCH, "--condition", condition, "--replica", String(replica)],
      ...["--out", dir, "--repo", BUNDLE, "--claude", PINNED_CLAUDE, ...rounds],
    ],
    img,
    {},
    `${img.docker}.prepare`,
  );
  expect(r.code, r.out).toBe(0);
  return dir;
}

/** Every file under `dir` that holds `needle`, never following a link. */
function filesWith(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && readFileSync(p).includes(needle)) hits.push(p);
    }
  };
  walk(dir);
  return hits;
}

describe("S-049 AC2: every request the pinned CLI sends names the study's model", () => {
  let server: Server;
  let port = 0;
  const sent: Sent[] = [];
  const turns: Record<string, number> = {};
  const agent = (input: Record<string, unknown>): Turn => ({
    tool: { name: "Agent", input: { description: "look", prompt: MARK, ...input } },
  });
  // Each story's writer starts a subagent of another kind: Explore, general-purpose, the default.
  const SCRIPT: Record<string, Turn[]> = {
    "S-001": [agent({ subagent_type: "Explore" }), { text: "done" }],
    "S-002": [
      agent({ subagent_type: "general-purpose" }),
      { text: "BLOCKED: the visible test contradicts AC2" },
    ],
    "S-003": [
      agent({}),
      { tool: { name: "Bash", input: { command: "true", description: "step" } } },
      { text: "done" },
    ],
  };

  const sse = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

  function answer(req: IncomingMessage, body: string) {
    let p: {
      model?: unknown;
      tools?: Array<{ name?: string }>;
      stream?: boolean;
      messages?: unknown[];
    } = {};
    try {
      p = JSON.parse(body);
    } catch {}
    const text = JSON.stringify(p.messages ?? []);
    const sub = text.includes(MARK.slice(0, 12)) && !/id: S-\d+/.test(text);
    sent.push({
      method: req.method,
      url: req.url,
      model: p.model,
      hasModel: typeof p === "object" && p !== null && "model" in p,
      sub,
      review: text.includes("Diff from the story"),
    });
    let step: Turn = { text: "done" };
    const tools = Array.isArray(p.tools) ? p.tools.map((t) => t?.name) : [];
    const story = /id: (S-\d+)/.exec(text)?.[1];
    if (story && tools.includes("Agent") && !sub) {
      turns[story] = (turns[story] ?? 0) + 1;
      step = SCRIPT[story]?.[(turns[story] as number) - 1] ?? { text: "done" };
    }
    return { p, step };
  }

  function reply(res: ServerResponse, p: { model?: unknown; stream?: boolean }, step: Turn) {
    const usage = {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const blocks: Array<Record<string, unknown>> = [];
    if (step.text !== undefined) blocks.push({ type: "text", text: step.text });
    if (step.tool)
      blocks.push({
        type: "tool_use",
        id: `toolu_${Math.random().toString(36).slice(2)}`,
        ...step.tool,
      });
    const stop = step.tool ? "tool_use" : "end_turn";
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    if (!p.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id,
          type: "message",
          role: "assistant",
          model: p.model,
          content: blocks,
          stop_reason: stop,
          usage,
        }),
      );
      return;
    }
    let out = sse("message_start", {
      message: {
        id,
        type: "message",
        role: "assistant",
        model: p.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    blocks.forEach((b, index) => {
      if (b.type === "text") {
        out += sse("content_block_start", { index, content_block: { type: "text", text: "" } });
        out += sse("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
      } else {
        const { input, ...head } = b;
        out += sse("content_block_start", { index, content_block: { ...head, input: {} } });
        out += sse("content_block_delta", {
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
        });
      }
      out += sse("content_block_stop", { index });
    });
    out += sse("message_delta", {
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    out += sse("message_stop", {});
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(out);
  }

  interface Pinned {
    dir: string;
    code: number | null;
    out: string;
    sent: Sent[];
  }
  async function pinned(condition: string, replica: number, model: string, base: string) {
    const img = image();
    const dir = preparePinned(img, condition, replica);
    sent.length = 0;
    for (const k of Object.keys(turns)) delete turns[k];
    const r = await splAsync(
      ["bench", "run", dir, "--benchmark", BENCH, "--claude", PINNED_CLAUDE],
      img,
      { SPL_BENCH_MODEL: model, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-not-a-key" },
    );
    return { dir, ...r, sent: [...sent] } as Pinned;
  }

  let direct: Pinned;
  let proxied: Pinned;
  let refused: Pinned;
  let proxy: ChildProcess | undefined;
  let wrong: ChildProcess | undefined;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => {
        body += c.toString();
      });
      req.on("end", () => {
        const { p, step } = answer(req, body);
        if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ input_tokens: 1 }));
          return;
        }
        reply(res, p, step);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    port = address.port;
    // One replica straight to the stub, under full (writer, Stop hook, review).
    direct = await pinned("full", 1, "model-a", `http://127.0.0.1:${port}`);
    // One through the proxy for its model, under baseline.
    const start = async (model: string) => {
      const listen = await freePort();
      const proc = startProxyProgram({
        listen,
        upstream: `http://127.0.0.1:${port}`,
        paths: PATHS,
        model,
      });
      await listening(proc, { text: "" });
      return { proc, url: `http://127.0.0.1:${listen}` };
    };
    const b = await start("model-b");
    proxy = b.proc;
    proxied = await pinned("baseline", 2, "model-b", b.url);
    // The control: a proxy for model-a in front of a run for model-b refuses every request.
    const w = await start("model-a");
    wrong = w.proc;
    refused = await pinned("baseline", 3, "model-b", w.url);
  }, 3 * LONG);

  afterAll(async () => {
    proxy?.kill("SIGKILL");
    wrong?.kill("SIGKILL");
    await new Promise<void>((done) => server.close(() => done()));
  });

  const kinds = (p: Pinned) => ({
    sub: p.sent.filter((s) => s.sub).length,
    review: p.sent.filter((s) => s.review).length,
  });

  it("names model-a in every request of a full replica: writer, subagents, Stop hook turns, review", () => {
    expect(direct.code, direct.out).toBe(0);
    expect(direct.sent.length).toBeGreaterThan(0);
    for (const s of direct.sent) {
      expect(s.method).toBe("POST");
      expect(PATHS).toContain((s.url ?? "").split("?")[0]);
      expect(s.hasModel).toBe(true);
      expect(s.model).toBe("model-a");
    }
    // Not vacuous: each story's subagent and the review sent requests of their own.
    expect(kinds(direct).sub).toBeGreaterThanOrEqual(STORIES.length);
    expect(kinds(direct).review).toBeGreaterThan(0);
  });

  it("names model-b in every request of a replica through the proxy, which refuses none of them", () => {
    expect(proxied.code, proxied.out).toBe(0);
    expect(proxied.sent.length).toBeGreaterThan(0);
    for (const s of proxied.sent) {
      expect(s.method).toBe("POST");
      expect(s.model).toBe("model-b");
    }
    expect(kinds(proxied).sub).toBeGreaterThanOrEqual(STORIES.length);
    expect(filesWith(proxied.dir, "proxy_error")).toEqual([]);
  });

  it("would show a refused request: a proxy for another model lets nothing through", () => {
    expect(refused.sent).toEqual([]);
    expect(filesWith(refused.dir, "proxy_error").length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------
// AC3: `spl bench summary --model <name>`. Replicas are a prepare.json and a results.jsonl.

type Line = Record<string, unknown>;
const usage = (names: string[]) => ({
  models: Object.fromEntries(
    names.map((n) => [
      n,
      { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10, cost_usd: 0.5 },
    ]),
  ),
  tokens: {
    input: 10 * names.length,
    output: 0,
    cache_creation: 0,
    cache_read: 0,
    total: 10 * names.length,
  },
  cost_usd: 0.5 * names.length,
});
function scoredLine(story: string, names: string[], resolved = true): Line {
  const pass = resolved ? "pass" : "fail";
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    ...usage(names),
    wall_time_ms: 1000,
    ended_normally: true,
    rework: null,
    review: null,
    result: "scored",
    resolved,
    layers: { visible_as_left: pass, visible_as_given: pass, holdout: pass, regression: "pass" },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [],
  };
}
function errorLine(story: string, names: string[]): Line {
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    ...usage(names),
    wall_time_ms: null,
    ended_normally: null,
    rework: null,
    review: null,
    result: "error",
    error: "the boundary commit is missing",
  };
}

let summaries = 0;
function summaryReplica(condition: string, number: number, lines: Array<Line | string>) {
  const dir = join(scratch, `summary-${summaries++}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition,
    replica: number,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  const text = lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join("");
  writeFileSync(join(dir, "results.jsonl"), text);
  return join(dir, "results.jsonl");
}

function summary(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const problemLines = (stderr: string) =>
  stderr.split("\n").filter((l) => l.includes("results.jsonl") && /line \d+/.test(l));
const at = (listed: string[], file: string, line: number) =>
  listed.filter((l) => l.includes(file) && new RegExp(`\\bline ${line}\\b`).test(l));

describe("S-049 AC3: summary --model lists every line that names another model as a problem", () => {
  const A = "model-a";
  const B = "model-b";
  // Two replicas of one condition; lines 2 and 4 of the first, and 1 of the second, name another.
  const mixed = () => [
    summaryReplica("full", 1, [
      scoredLine("S-501", [A]),
      scoredLine("S-502", [B]),
      errorLine("S-503", [A]),
      scoredLine("S-504", [A, B]),
    ]),
    summaryReplica("full", 2, [
      errorLine("S-501", [B]),
      scoredLine("S-502", [A]),
      scoredLine("S-503", [A]),
      scoredLine("S-504", [A]),
    ]),
  ];

  it("lists each such line, and only those, of two replicas, and prints no table", () => {
    const [one, two] = mixed() as [string, string];
    for (const format of ["text", "md", "json"]) {
      const s = summary(one, two, "--model", A, "--format", format, "--resamples", "10");
      expect(s.code, s.stderr).toBe(1);
      expect(s.stdout).toBe("");
      const listed = problemLines(s.stderr);
      expect(listed).toHaveLength(3);
      expect(at(listed, one, 2)).toHaveLength(1);
      expect(at(listed, one, 4)).toHaveLength(1);
      expect(at(listed, two, 1)).toHaveLength(1);
    }
  });

  it("judges by the model given: with model-b, the lines that name model-a are the problems", () => {
    const one = summaryReplica("baseline", 1, [
      scoredLine("S-501", [B]),
      scoredLine("S-502", [A]),
      errorLine("S-503", [B]),
    ]);
    const two = summaryReplica("baseline", 2, [
      scoredLine("S-501", [B]),
      scoredLine("S-502", [B]),
      scoredLine("S-503", [B, A]),
    ]);
    const s = summary(one, two, "--model", B, "--resamples", "10");
    expect(s.code, s.stderr).toBe(1);
    expect(s.stdout).toBe("");
    const listed = problemLines(s.stderr);
    expect(listed).toHaveLength(2);
    expect(at(listed, one, 2)).toHaveLength(1);
    expect(at(listed, two, 3)).toHaveLength(1);
  });

  it("reads the line's own keys: a model named __proto__ is another model", () => {
    const line = JSON.stringify(scoredLine("S-502", [A])).replace(
      `"models":{"${A}":`,
      `"models":{"__proto__":{"input":10,"output":0,"cache_creation":0,"cache_read":0,"total":10,"cost_usd":0.5},"${A}":`,
    );
    const one = summaryReplica("full", 1, [scoredLine("S-501", [A]), line]);
    const s = summary(one, "--model", A, "--resamples", "10");
    expect(s.code, s.stderr).toBe(1);
    expect(at(problemLines(s.stderr), one, 2)).toHaveLength(1);
    expect(problemLines(s.stderr)).toHaveLength(1);
  });

  it("summarises as without the option when every line names the study's model or none", () => {
    const one = summaryReplica("full", 1, [
      scoredLine("S-501", [A]),
      scoredLine("S-502", [A], false),
      errorLine("S-503", []),
    ]);
    const two = summaryReplica("baseline", 1, [
      scoredLine("S-501", [A]),
      errorLine("S-502", [A]),
      scoredLine("S-503", [A]),
    ]);
    for (const format of ["text", "md", "json"]) {
      const plain = summary(one, two, "--format", format, "--resamples", "50");
      const given = summary(one, two, "--format", format, "--resamples", "50", "--model", A);
      expect(plain.code, plain.stderr).toBe(0);
      expect(given.code, given.stderr).toBe(0);
      expect(given.stdout).toBe(plain.stdout);
      expect(given.stderr).toBe("");
    }
    const rows = (
      JSON.parse(summary(one, two, "--format", "json", "--model", A).stdout) as {
        rows: Array<{ condition: string; models: string[]; replicas: number; stories: number }>;
      }
    ).rows;
    expect(rows.map((r) => [r.condition, r.models, r.replicas, r.stories])).toEqual([
      ["baseline", [A], 1, 3],
      ["full", [A], 1, 3],
    ]);
  });

  it("without the option, summarises a replica that names another model in a row of its own, as today", () => {
    const one = summaryReplica("full", 1, [scoredLine("S-501", [A]), scoredLine("S-502", [A])]);
    const two = summaryReplica("full", 2, [scoredLine("S-501", [A]), scoredLine("S-502", [B])]);
    const s = summary(one, two, "--format", "json", "--resamples", "10");
    expect(s.code, s.stderr).toBe(0);
    const rows = (JSON.parse(s.stdout) as { rows: Array<{ condition: string; models: string[] }> })
      .rows;
    expect(rows.map((r) => [r.condition, r.models])).toEqual([
      ["full", [A]],
      ["full", [A, B]],
    ]);
  });

  it("refuses an empty model or one with a space, and prints nothing", () => {
    const one = summaryReplica("full", 1, [scoredLine("S-501", [A])]);
    for (const bad of ["", "model a", "model-a\n"]) {
      const s = summary(one, "--model", bad);
      expect(s.code, JSON.stringify(bad)).toBe(1);
      expect(s.stdout).toBe("");
      expect(s.stderr).toContain("--model");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The docs that S-052's workflow follows.

describe("S-049: docs/bench names the model rule", () => {
  it("run.md says SPL_BENCH_MODEL is the full name the proxy compares, and summary.md has --model", () => {
    const run = readFileSync(resolve("docs/bench/run.md"), "utf8");
    const container = readFileSync(resolve("docs/bench/container.md"), "utf8");
    const sum = readFileSync(resolve("docs/bench/summary.md"), "utf8");
    expect(run).toMatch(/SPL_BENCH_MODEL[^\n]*full name/);
    expect(container).toMatch(/403[^\n]*model|model[^\n]*403/);
    expect(sum).toContain("--model <name>");
  });
});
