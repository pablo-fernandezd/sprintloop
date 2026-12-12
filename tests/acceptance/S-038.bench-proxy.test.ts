// Acceptance tests for S-038. Locked oracle: do not edit while S-038 is in progress.
//
// No test needs Docker or the network. A stub `docker`, first on PATH, logs every call. Its `run`
// reads the options up to the image ID and starts the command after it on this host, with only
// the environment that the `-e` options give it. The proxy's container is emulated: it prints
// `listening 8080` and runs until killed (or exits, as a test asks), and records the environment
// it got. The proxy program itself is tested on this host against a local stub upstream.
// Run as root, the tests run spl as uid 1001 (the runner refuses root), so they run everywhere.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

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
// Obviously fake keys: the runner's "real" one, and a second for a second run. Assembled at run
// time, so that no line of the source has a credential's shape (docs/security/secure-coding.md, 6).
const KEY = ["sk", "ant", "FAKE-s038-real-key-never-in-the-agent-7Qz"].join("-");
const KEY_2 = ["sk", "ant", "FAKE-s038-second-key-9Wx"].join("-");
const PROXY_URL = "http://spl-model-api:8080";
const DNS = "192.0.2.1";
const UPSTREAM = "https://api.anthropic.com";
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s038-")));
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
) =>
  spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:p", ...more], img, extra);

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
const netOf = (argv: string[]) =>
  parseRun(argv)
    .flags.filter((f) => f.startsWith("--network=") || f === "--network")
    .map((f) => f.slice("--network=".length));

const proxyRun = (log: string) => calls(log).filter((c) => c.argv[0] === "run" && c.proxy);
const storyRuns = (log: string) =>
  calls(log).filter((c) => c.argv[0] === "run" && !c.proxy && !c.argv.includes("--version"));
const netCalls = (log: string) => calls(log).filter((c) => c.argv[0] === "network");

/** Every file under `dir`, never following a link; git objects are read decompressed too. */
function findIn(dir: string, needle: string): string[] {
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
  for (const gitDir of [join(dir, "harness.git"), join(dir, "workspace", ".git")]) {
    if (!existsSync(gitDir)) continue;
    const all = spawnSync(
      "git",
      ["-c", "safe.directory=*", "--git-dir", gitDir, "cat-file", "--batch-all-objects", "--batch"],
      {
        env: { ...process.env, ...GIT_ENV, HOME },
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    if (String(all.stdout).includes(needle)) hits.push(`${gitDir} (objects)`);
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------

describe("S-038 AC1: the proxy's configuration, its container and the networks", () => {
  let img: Img;
  let dir: string;
  let result: { code: number | null; out: string };
  beforeAll(() => {
    img = image({ "S-001": { sh: ["echo one > one.txt"] } });
    dir = prepare(img);
    result = benchRun(dir, img);
  }, LONG);

  it("runs every story, and ships the proxy program in Sprintloop's dist/", () => {
    expect(result.code, result.out).toBe(0);
    expect(starts(img).map((e) => e.story)).toEqual(STORIES);
    expect(existsSync(PROXY_JS)).toBe(true);
  });

  it("generates the proxy's configuration: one upstream, the API host, and only the Messages paths", () => {
    const p = proxyRun(img.docker);
    expect(p).toHaveLength(1);
    const run = parseRun(p[0]?.argv as string[]);
    expect(run.image).toBe(ID);
    expect(run.command.slice(0, 2)).toEqual(["node", IMAGE_PROXY]);
    expect(run.command).toHaveLength(3);
    const config = JSON.parse(run.command[2] as string);
    expect(config).toEqual({ listen: 8080, upstream: UPSTREAM, paths: PATHS, model: "model-a" });
  });

  it("starts the proxy hardened, unmounted, as the runner's user, on the internal network as spl-model-api", () => {
    const p = proxyRun(img.docker)[0] as Call;
    const run = parseRun(p.argv);
    expect(run.of("--user")).toEqual([USER]);
    expect(run.of("--mount")).toEqual([]);
    for (const f of ["--cap-drop=ALL", "--read-only", "--pull=never"])
      expect(run.flags).toContain(f);
    expect(run.options).toContainEqual(["--security-opt", "no-new-privileges"]);
    expect(run.of("--pids-limit")).toEqual(["1024"]);
    expect(run.flags.filter((f) => f.startsWith("--network-alias"))).toEqual([
      "--network-alias=spl-model-api",
    ]);
    // The key by name only, nothing else of the runner's environment.
    expect(run.of("-e")).toEqual(["ANTHROPIC_API_KEY"]);
    const internal = netOf(p.argv);
    expect(internal).toHaveLength(1);
    const creates = netCalls(img.docker).filter((c) => c.argv[1] === "create");
    expect(creates.map((c) => c.argv.slice(1))).toEqual([
      ["create", "--internal", internal[0]],
      ["create", expect.not.stringMatching(/^--internal$/)],
    ]);
    const egress = creates[1]?.argv.at(-1) as string;
    expect(egress).not.toBe(internal[0]);
    expect(creates[1]?.argv).not.toContain("--internal");
    // Joined to the open network only after it started, and only it.
    const connects = netCalls(img.docker).filter((c) => c.argv[1] === "connect");
    expect(connects.map((c) => c.argv.slice(1))).toEqual([["connect", egress, p.name]]);
    expect((connects[0] as Call).at).toBeGreaterThanOrEqual(p.at);
    // The proxy got the key; nothing else of the host's but what docker reads by name.
    const env = JSON.parse(read(join(STATE, `${p.name}.env.json`)));
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
  });

  it("puts every story's container on the internal network only, with the DNS sink, no way out", () => {
    const internal = netOf((proxyRun(img.docker)[0] as Call).argv)[0];
    const egress = netCalls(img.docker)
      .filter((c) => c.argv[1] === "create")[1]
      ?.argv.at(-1);
    const runs = storyRuns(img.docker);
    expect(runs).toHaveLength(3);
    for (const c of runs) {
      const run = parseRun(c.argv);
      expect(netOf(c.argv)).toEqual([internal]);
      expect(run.flags.filter((f) => f.startsWith("--dns"))).toEqual([`--dns=${DNS}`]);
      expect(c.argv.join(" ")).not.toContain(egress as string);
      for (const bad of [
        "--network-alias",
        "--add-host",
        "--publish",
        "-p",
        "-P",
        "--publish-all",
        "--link",
      ]) {
        expect(
          run.flags.some((f) => f === bad || f.startsWith(`${bad}=`)),
          bad,
        ).toBe(false);
        expect(
          run.options.some((o) => o[0] === bad),
          bad,
        ).toBe(false);
      }
      expect(c.argv).not.toContain("--network=host");
      expect(c.argv).not.toContain("--network=bridge");
      expect(c.argv).not.toContain("--network");
    }
    // No other container joins the internal network, and no network is joined to a story's.
    const joined = netCalls(img.docker).filter((c) => c.argv[1] === "connect");
    expect(joined.every((c) => c.argv.at(-1) === proxyRun(img.docker)[0]?.name)).toBe(true);
  });

  it("gives the agent the dummy key and the proxy's URL, and none of the runner's own", () => {
    for (const e of starts(img)) {
      expect(e.env.IN_STUB_CONTAINER).toBe("1");
      expect(e.env.ANTHROPIC_BASE_URL).toBe(PROXY_URL);
      expect(e.env.ANTHROPIC_API_KEY).toMatch(/^sk-ant-/);
      expect(e.env.ANTHROPIC_API_KEY).not.toBe(KEY);
      expect(JSON.stringify(e.env)).not.toContain(KEY);
    }
    const keys = new Set(starts(img).map((e) => e.env.ANTHROPIC_API_KEY));
    expect(keys.size).toBe(1); // a fixed dummy
    for (const c of storyRuns(img.docker)) {
      const named = parseRun(c.argv)
        .of("-e")
        .filter((e) => !e.includes("="));
      expect(named).toEqual(["LANG"]);
    }
  });

  it("names the networks and the proxy per run: a second run makes new ones", () => {
    const img2 = image();
    const dir2 = prepare(img2);
    const r = benchRun(dir2, img2, { ANTHROPIC_API_KEY: KEY_2 });
    expect(r.code, r.out).toBe(0);
    const names = (log: string) => [
      proxyRun(log)[0]?.name,
      ...netCalls(log)
        .filter((c) => c.argv[1] === "create")
        .map((c) => c.argv.at(-1)),
    ];
    const a = names(img.docker);
    const b = names(img2.docker);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(3);
    for (const n of b) expect(a).not.toContain(n);
    expect(new Set([...a, ...b]).size).toBe(6);
    expect(dir2).not.toBe(dir);
  });
});

// ---------------------------------------------------------------------------------------------
// The proxy program, on this host, against a local upstream that records what it gets.

interface Got {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
  body: string;
}

describe("S-038 AC1 and AC2: the proxy forwards only allowed requests, to its one upstream, with the key", () => {
  let upstream: Server;
  let upstreamPort = 0;
  let proxy: ChildProcess;
  let port = 0;
  const got: Got[] = [];

  const freePort = () =>
    new Promise<number>((done) => {
      const s = createNetServer();
      s.listen(0, "127.0.0.1", () => {
        const a = s.address();
        s.close(() => done(typeof a === "object" && a ? a.port : 0));
      });
    });

  const startProxy = (config: unknown, env: Record<string, string | undefined>) => {
    const merged: Record<string, string | undefined> = { PATH: process.env.PATH, ...env };
    for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
    return spawn(process.execPath, [PROXY_JS, JSON.stringify(config)], {
      env: merged as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
  };

  /** Sends raw bytes to the proxy; resolves with the whole answer. */
  const raw = (text: string) =>
    new Promise<string>((done) => {
      const s = connect(port, "127.0.0.1", () => s.write(text));
      let out = "";
      s.on("data", (c) => {
        out += c.toString();
      });
      s.on("close", () => done(out));
      s.on("error", () => done(out));
      setTimeout(() => s.destroy(), 3000);
    });

  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
    method = "POST",
  ) =>
    new Promise<{ status: number; text: string; headers: IncomingHttpHeaders }>((done, fail) => {
      const data = body === null ? "" : typeof body === "string" ? body : JSON.stringify(body);
      const r = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(data),
            ...headers,
          },
        },
        (res) => {
          let text = "";
          res.on("data", (c: Buffer) => {
            text += c.toString();
          });
          res.on("end", () => done({ status: res.statusCode ?? 0, text, headers: res.headers }));
        },
      );
      r.on("error", fail);
      r.end(data);
    });

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => {
        body += c.toString();
      });
      req.on("end", () => {
        got.push({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(201, {
          "content-type": "text/event-stream",
          "x-upstream": "yes",
          "set-cookie": "a=b",
        });
        res.end("event: message_stop\ndata: {}\n\n");
      });
    });
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", () => done()));
    const a = upstream.address();
    upstreamPort = typeof a === "object" && a ? a.port : 0;
    port = await freePort();
    proxy = startProxy(
      {
        listen: port,
        upstream: `http://127.0.0.1:${upstreamPort}`,
        paths: PATHS,
        model: "model-a",
      },
      { ANTHROPIC_API_KEY: KEY },
    );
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

  it("forwards an allowed request with the real key in place of the agent's, and streams the answer back", async () => {
    got.length = 0;
    const body = {
      model: "model-a",
      max_tokens: 1,
      messages: [],
      tools: [{ name: "Bash", input_schema: {} }],
    };
    const r = await post("/v1/messages?beta=true", body, {
      "x-api-key": "sk-ant-dummy-of-the-agent",
      authorization: "Bearer agent-token",
      "proxy-authorization": "Basic eDp5",
      cookie: "c=d",
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "beta-a",
      "x-stainless-os": "Linux",
      "x-custom-leak": "nope",
      host: "evil.invalid",
    });
    expect(r.status).toBe(201);
    expect(r.text).toBe("event: message_stop\ndata: {}\n\n");
    expect(r.headers["x-upstream"]).toBe("yes");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(got).toHaveLength(1);
    const g = got[0] as Got;
    expect(g.method).toBe("POST");
    expect(g.url).toBe("/v1/messages?beta=true");
    expect(JSON.parse(g.body)).toEqual(body);
    expect(g.headers["x-api-key"]).toBe(KEY);
    expect(g.headers.host).toBe(`127.0.0.1:${upstreamPort}`);
    expect(g.headers["anthropic-version"]).toBe("2023-06-01");
    expect(g.headers["anthropic-beta"]).toBe("beta-a");
    expect(g.headers["x-stainless-os"]).toBe("Linux");
    for (const dropped of ["authorization", "proxy-authorization", "cookie", "x-custom-leak"]) {
      expect(g.headers[dropped], dropped).toBeUndefined();
    }
    expect(JSON.stringify(g.headers)).not.toContain("dummy-of-the-agent");
  });

  it("allows count_tokens, and nothing but the two paths", async () => {
    got.length = 0;
    const ok = await post("/v1/messages/count_tokens", { model: "model-a", messages: [] });
    expect(ok.status).toBe(201);
    expect(got.map((g) => g.url)).toEqual(["/v1/messages/count_tokens"]);
    got.length = 0;
    for (const path of [
      "/v1/files",
      "/v1/messages/batches",
      "/api/hello",
      "/v1/models",
      "/v1/messages/../files",
      "/V1/messages",
      "/v1/messagesx",
    ]) {
      const r = await post(path, { model: "model-a" });
      expect(r.status, path).toBe(403);
    }
    expect(got).toEqual([]);
  });

  it("refuses another method, a body that is not a JSON object, and one over 32 MiB", async () => {
    got.length = 0;
    expect((await post("/v1/messages", null, {}, "GET")).status).toBe(403);
    expect((await post("/v1/messages", {}, {}, "PUT")).status).toBe(403);
    expect((await post("/v1/messages", "not json")).status).toBe(403);
    expect((await post("/v1/messages", "[1,2]")).status).toBe(403);
    const big = `{"x":"${"a".repeat(33 * 1024 * 1024)}"}`;
    const r = await post("/v1/messages", big).catch(() => ({ status: 413 }));
    expect([403, 413]).toContain(r.status);
    expect(got).toEqual([]);
  });

  it("refuses MCP servers and server tools, which the API would answer from the outside", async () => {
    got.length = 0;
    const base = { model: "model-a", max_tokens: 1, messages: [] };
    for (const extra of [
      { mcp_servers: [{ type: "url", url: "https://example.invalid/mcp", name: "x" }] },
      { mcp_servers: [] },
      { tools: [{ type: "web_search_20250305", name: "web_search" }] },
      {
        tools: [
          { name: "Bash", input_schema: {} },
          { type: "web_fetch_20250910", name: "web_fetch" },
        ],
      },
      { tools: [{ type: "code_execution_20250825", name: "code_execution" }] },
      { tools: "web_search" },
    ]) {
      const r = await post("/v1/messages", { ...base, ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(403);
    }
    expect(got).toEqual([]);
    const plain = await post("/v1/messages", {
      ...base,
      tools: [{ type: "custom", name: "t", input_schema: {} }],
    });
    expect(plain.status).toBe(201);
    expect(got).toHaveLength(1);
  });

  it("refuses a request for another host, in absolute form or as a CONNECT tunnel", async () => {
    got.length = 0;
    const body = JSON.stringify({ model: "model-a", messages: [] });
    const absolute = await raw(
      `POST http://other.invalid/v1/messages HTTP/1.1\r\nHost: other.invalid\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
    );
    expect(absolute).toMatch(/^HTTP\/1\.1 403 /);
    const tunnel = await raw(
      "CONNECT other.invalid:443 HTTP/1.1\r\nHost: other.invalid:443\r\n\r\n",
    );
    expect(tunnel).not.toMatch(/^HTTP\/1\.[01] 2\d\d/);
    expect(got).toEqual([]);
  });

  it("refuses to start without a key, or with a configuration that is not exactly valid", () => {
    const config = { listen: 1, upstream: UPSTREAM, paths: PATHS, model: "model-a" };
    const run = (args: string[], env: Record<string, string>) =>
      spawnSync(process.execPath, [PROXY_JS, ...args], {
        env: { PATH: process.env.PATH ?? "", ...env },
        encoding: "utf8",
        timeout: 20_000,
      });
    for (const env of [{}, { ANTHROPIC_API_KEY: "" }]) {
      const r = run([JSON.stringify(config)], env);
      expect(r.status).not.toBe(0);
      expect(`${r.stdout}`).not.toMatch(/listening/);
    }
    for (const bad of [
      "not json",
      JSON.stringify({ ...config, upstream: "ftp://api.anthropic.com" }),
      JSON.stringify({ ...config, upstream: "https://u:p@api.anthropic.com" }),
      JSON.stringify({ ...config, upstream: "https://api.anthropic.com/v1" }),
      JSON.stringify({ ...config, listen: 0 }),
      JSON.stringify({ ...config, paths: ["v1/messages"] }),
    ]) {
      const r = run([bad], { ANTHROPIC_API_KEY: KEY });
      expect(r.status, bad).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`).not.toContain(KEY);
    }
    const none = run([], { ANTHROPIC_API_KEY: KEY });
    expect(none.status).not.toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-038 AC2: the real key reaches the proxy only", () => {
  let img: Img;
  let dir: string;
  let result: { code: number | null; out: string };
  beforeAll(() => {
    // The agent looks everywhere it can and writes what it finds into every place that is kept.
    const leak = [
      "env > env.txt",
      'printf "%s" "$ANTHROPIC_API_KEY" > key.txt',
      "cat /proc/self/environ > environ.bin 2>/dev/null; true",
      'mkdir -p "$CLAUDE_CONFIG_DIR/projects/p" && env > "$CLAUDE_CONFIG_DIR/projects/p/s-leak.jsonl"',
      'git add -A >/dev/null 2>&1; git -c user.name=a -c user.email=a@b commit -qm "$ANTHROPIC_API_KEY" >/dev/null 2>&1; true',
    ];
    img = image({ "S-001": { sh: leak }, "S-002": { sh: leak } });
    const bench = join(scratch, "bench-ac2");
    cpSync(BENCH, bench, { recursive: true });
    const y = parse(read(join(bench, "benchmark.yaml")));
    y.setup = 'env > setup-env.txt; printf "%s" "$ANTHROPIC_API_KEY" > setup-key.txt';
    writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
    dir = join(scratch, `rep-${outs++}`);
    const p = spl(
      [
        ...["bench", "prepare", bench, "--condition", "full", "--replica", "1"],
        ...["--out", dir, "--repo", BUNDLE, "--container", "bench:p"],
      ],
      img,
      {},
      `${img.docker}.prepare`,
    );
    expect(p.code, p.out).toBe(0);
    result = spl(
      ["bench", "run", dir, "--benchmark", bench, "--repo", BUNDLE, "--container", "bench:p"],
      img,
    );
  }, LONG);

  it("runs the whole path, and the agent saw only the dummy", () => {
    expect(result.code, result.out).toBe(0);
    expect(starts(img).map((e) => e.story)).toEqual(STORIES);
    const ws = join(dir, "workspace");
    const seen = read(join(ws, "key.txt"));
    expect(seen).toMatch(/^sk-ant-/);
    expect(seen).not.toBe(KEY);
    // The scan below finds what the agent wrote: the dummy is there.
    expect(findIn(dir, seen).length).toBeGreaterThan(0);
  });

  it("leaves the key's value nowhere in the replica: workspace, boundary commits, transcripts, manifests, prepare.json, records", () => {
    expect(findIn(dir, KEY)).toEqual([]);
    for (const story of ["S-001", "S-002"]) {
      expect(existsSync(join(dir, "runs", story, "manifest.json"))).toBe(true);
      const boundary = JSON.parse(read(join(dir, "runs", story, "manifest.json"))).boundary_commit;
      expect(boundary).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(existsSync(join(dir, "prepare.json"))).toBe(true);
    expect(read(join(dir, "prepare.json"))).not.toContain(KEY);
  });

  it("keeps the key out of every docker argument list, the proxy's configuration included, and out of the setup", () => {
    for (const log of [img.docker, `${img.docker}.prepare`]) {
      for (const c of calls(log)) expect(JSON.stringify(c.argv)).not.toContain(KEY);
    }
    const p = proxyRun(img.docker)[0] as Call;
    expect(parseRun(p.argv).command.join(" ")).not.toContain(KEY);
    const ws = join(dir, "workspace");
    expect(read(join(ws, "setup-key.txt"))).toBe("");
    expect(read(join(ws, "setup-env.txt"))).not.toContain("ANTHROPIC_");
    expect(findIn(join(scratch, "images"), KEY)).toEqual([]); // the image's recorded inputs
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-038 AC3: the setup gets a network of its own, open, and no key or base URL", () => {
  let img: Img;
  let dir: string;
  const SETUP = "mkdir -p node_modules/dep && echo ok > node_modules/dep/ran.txt";
  beforeAll(() => {
    img = image();
    const bench = join(scratch, "bench-ac3");
    cpSync(BENCH, bench, { recursive: true });
    const y = parse(read(join(bench, "benchmark.yaml")));
    y.setup = SETUP;
    writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
    dir = join(scratch, `rep-${outs++}`);
    const r = spl(
      [
        ...["bench", "prepare", bench, "--condition", "full", "--replica", "1"],
        ...["--out", dir, "--repo", BUNDLE, "--container", "bench:p"],
      ],
      img,
      { ANTHROPIC_BASE_URL: "http://base.invalid:9", HTTPS_PROXY: "http://proxy.invalid:3128" },
      `${img.docker}.prepare`,
    );
    expect(r.code, r.out).toBe(0);
  }, LONG);

  it("makes the setup's network before its container, open, and removes it after", () => {
    const log = `${img.docker}.prepare`;
    const all = calls(log);
    const setup = all.filter((c) => c.argv[0] === "run" && c.argv.includes(SETUP));
    expect(setup).toHaveLength(1);
    const nets = netOf((setup[0] as Call).argv);
    expect(nets).toHaveLength(1);
    const net = nets[0] as string;
    expect(["none", "host", "bridge", "default", ""]).not.toContain(net);
    const creates = all.filter((c) => c.argv[0] === "network" && c.argv[1] === "create");
    expect(creates.map((c) => c.argv.slice(1))).toEqual([["create", net]]);
    const removes = all.filter((c) => c.argv[0] === "network" && c.argv[1] === "rm");
    expect(removes.map((c) => c.argv.slice(1))).toEqual([["rm", net]]);
    const at = (c: Call) => all.indexOf(c);
    expect(at(creates[0] as Call)).toBeLessThan(at(setup[0] as Call));
    const rmSetup = all.findIndex((c) => c.argv[0] === "rm" && c.name === setup[0]?.name);
    expect(rmSetup).toBeGreaterThan(at(setup[0] as Call));
    expect(at(removes[0] as Call)).toBeGreaterThan(rmSetup);
    // No other container of prepare joins it; the version runs get no network at all.
    for (const c of all.filter((c) => c.argv[0] === "run" && !c.argv.includes(SETUP))) {
      expect(netOf(c.argv)).toEqual(["none"]);
    }
    expect(all.filter((c) => c.argv[0] === "network" && c.argv[1] === "connect")).toEqual([]);
    expect(read(join(dir, "workspace", "node_modules/dep/ran.txt"))).toBe("ok\n");
  });

  it("passes no key and no base URL by any route, though prepare's environment holds both", () => {
    const setup = calls(`${img.docker}.prepare`).find(
      (c) => c.argv[0] === "run" && c.argv.includes(SETUP),
    ) as Call;
    const env = parseRun(setup.argv).of("-e");
    for (const e of env) expect(e).not.toMatch(/^ANTHROPIC_/);
    expect(JSON.stringify(setup.argv)).not.toContain(KEY);
    expect(JSON.stringify(setup.argv)).not.toContain("base.invalid");
    for (const c of calls(`${img.docker}.prepare`))
      expect(JSON.stringify(c.argv)).not.toContain(KEY);
  });

  it("removes the setup's network when the setup fails too", () => {
    const other = image();
    const bench = join(scratch, "bench-ac3-fail");
    cpSync(BENCH, bench, { recursive: true });
    const y = parse(read(join(bench, "benchmark.yaml")));
    y.setup = "exit 3";
    writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
    const out = join(scratch, `rep-${outs++}`);
    const r = spl(
      [
        ...["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"],
        ...["--out", out, "--repo", BUNDLE, "--container", "bench:p"],
      ],
      other,
      {},
      `${other.docker}.prepare`,
    );
    expect(r.code, r.out).toBe(1);
    const all = calls(`${other.docker}.prepare`).filter((c) => c.argv[0] === "network");
    const made = all.filter((c) => c.argv[1] === "create").map((c) => c.argv.at(-1));
    const removed = all.filter((c) => c.argv[1] === "rm").map((c) => c.argv.at(-1));
    expect(made).toHaveLength(1);
    expect(removed).toEqual(made);
  });
});

// ---------------------------------------------------------------------------------------------

/** The run's teardown calls after the last story: the proxy's kill and rm, then both networks. */
function teardown(log: string) {
  const all = calls(log);
  const proxy = proxyRun(log)[0] as Call;
  const nets = all
    .filter((c) => c.argv[0] === "network" && c.argv[1] === "create")
    .map((c) => c.argv.at(-1));
  return { all, proxy, nets };
}

describe("S-038 lifetime: the proxy and the networks are removed after the run, a timeout and a signal", () => {
  it(
    "after a run that ends by itself: the stories' containers, then the proxy (kill, rm), then both networks",
    () => {
      const img = image();
      const dir = prepare(img);
      const r = benchRun(dir, img);
      expect(r.code, r.out).toBe(0);
      const { all, proxy, nets } = teardown(img.docker);
      const lastStoryRm = all
        .map((c) => c.argv[0] === "rm" && c.name !== proxy.name)
        .lastIndexOf(true);
      const tail = all.slice(lastStoryRm + 1).map((c) => [c.argv[0], c.argv[1], c.argv.at(-1)]);
      expect(tail).toEqual([
        ["kill", proxy.name, proxy.name],
        ["rm", "--force", proxy.name],
        ["network", "rm", nets[0]],
        ["network", "rm", nets[1]],
      ]);
      expect(all.find((c) => c.argv[0] === "kill" && c.name === proxy.name)?.alive).toBe(true);
      // The proxy lived across the stories: no kill of it before the last story's rm.
      expect(
        all.slice(0, lastStoryRm).some((c) => c.name === proxy.name && c.argv[0] !== "run"),
      ).toBe(false);
    },
    LONG,
  );

  it(
    "after a story that times out: the story's container goes, the proxy stays for the next stories",
    () => {
      const img = image({ "S-001": { sh: ["sleep 300"] } });
      const dir = prepare(img, BENCH, "baseline");
      const r = benchRun(dir, img, {}, ["--timeout", "3"]);
      expect(r.code, r.out).toBe(0);
      expect(starts(img).map((e) => e.story)).toEqual(STORIES);
      const { all, proxy } = teardown(img.docker);
      const first = storyRuns(img.docker)[0]?.name;
      const kills = all.filter((c) => c.argv[0] === "kill").map((c) => c.argv.at(-1));
      expect(kills).toEqual([first, proxy.name]);
      expect(all.at(-1)?.argv.slice(0, 2)).toEqual(["network", "rm"]);
    },
    LONG,
  );

  it(
    "on SIGTERM mid-story: the client's group, the story's container, the proxy and both networks, exit 143",
    async () => {
      const ready = join(scratch, "sigterm-ready");
      const img = image({ "S-001": { sh: [`touch '${ready}'; sleep 300`] } });
      const dir = prepare(img);
      own();
      const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI];
      command.push("bench", "run", dir, "--benchmark", BENCH, "--container", "bench:p");
      const child = spawn(command[0] as string, command.slice(1), {
        env: envFor(img, {}),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const deadline = Date.now() + 60_000;
      while (!existsSync(ready) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 100));
      expect(existsSync(ready)).toBe(true);
      const code = await new Promise<number | null>((done) => {
        child.on("exit", (c, signal) => done(c ?? (signal ? -1 : null)));
        child.kill("SIGTERM");
      });
      own("0:0");
      expect(code).toBe(143);
      const { all, proxy, nets } = teardown(img.docker);
      const story = storyRuns(img.docker)[0]?.name;
      const after = all.filter((c) => c.argv[0] !== "run" && c.argv[0] !== "image");
      const order = after
        .filter(
          (c) => !(c.argv[0] === "network" && (c.argv[1] === "create" || c.argv[1] === "connect")),
        )
        .map((c) => [c.argv[0], c.argv.at(-1)]);
      expect(order).toEqual([
        ["kill", story],
        ["rm", story],
        ["kill", proxy.name],
        ["rm", proxy.name],
        ["network", nets[0]],
        ["network", nets[1]],
      ]);
      expect(starts(img).map((e) => e.story)).toEqual(["S-001"]);
    },
    LONG,
  );
});

// ---------------------------------------------------------------------------------------------

describe("S-038 fail closed: no story starts without the key, the networks and a listening proxy", () => {
  const expectNoStory = (dir: string, r: { code: number | null; out: string }, img: Img) => {
    expect(r.code, r.out).toBe(1);
    expect(starts(img)).toEqual([]);
    expect(storyRuns(img.docker)).toEqual([]);
    expect(existsSync(join(dir, "runs"))).toBe(false);
    expect(existsSync(join(dir, "records"))).toBe(false);
  };
  /** Every network made was removed, and every container started was removed. */
  const expectNothingLeft = (img: Img) => {
    const all = calls(img.docker);
    const made = all.filter((c) => c.argv[0] === "network" && c.argv[1] === "create" && !c.fail);
    const removed = all
      .filter((c) => c.argv[0] === "network" && c.argv[1] === "rm")
      .map((c) => c.argv.at(-1));
    expect(removed.sort()).toEqual(made.map((c) => c.argv.at(-1)).sort());
    for (const run of all.filter((c) => c.argv[0] === "run")) {
      expect(
        all.some((c) => c.argv[0] === "rm" && c.argv.at(-1) === run.name),
        run.name,
      ).toBe(true);
    }
  };

  it(
    "refuses a missing or empty key, and a base URL of the runner's, before docker makes anything",
    () => {
      for (const extra of [
        { ANTHROPIC_API_KEY: undefined },
        { ANTHROPIC_API_KEY: "" },
        { ANTHROPIC_BASE_URL: "http://base.invalid:9" },
      ]) {
        const img = image();
        const dir = prepare(img);
        const r = benchRun(dir, img, extra);
        expectNoStory(dir, r, img);
        expect(calls(img.docker).filter((c) => c.argv[0] !== "image")).toEqual([]);
        expect(r.out).toMatch(/ANTHROPIC_(API_KEY|BASE_URL)/);
      }
    },
    LONG,
  );

  for (const [what, fail] of [
    ["the internal network cannot be made", "create"],
    ["the open network cannot be made", "create-egress"],
    ["the proxy exits before it listens", "proxy-exit"],
    ["the proxy cannot join the open network", "connect"],
  ] as const) {
    it(
      `stops before the first story when ${what}, and leaves nothing`,
      () => {
        const img = image();
        const dir = prepare(img);
        const r = benchRun(dir, img, { STUB_FAIL: fail });
        expectNoStory(dir, r, img);
        expectNothingLeft(img);
        expect(r.out.length).toBeGreaterThan(0);
      },
      LONG,
    );
  }

  it(
    "stops before the next story when the proxy stops during the run",
    () => {
      const die = join(scratch, "proxy-die");
      const img = image({ "S-001": { sh: [`touch '${die}'`, "sleep 1"] } });
      const dir = prepare(img);
      const r = benchRun(dir, img, { STUB_PROXY_DIE: die });
      expect(r.code, r.out).toBe(1);
      expect(starts(img).map((e) => e.story)).toEqual(["S-001"]);
      expect(storyRuns(img.docker)).toHaveLength(1);
      expectNothingLeft(img);
    },
    LONG,
  );

  it(
    "exits 1 when a network cannot be removed after the run",
    () => {
      const img = image();
      const dir = prepare(img);
      const r = benchRun(dir, img, { STUB_FAIL: "net-rm" });
      expect(r.code, r.out).toBe(1);
      expect(starts(img).map((e) => e.story)).toEqual(STORIES);
    },
    LONG,
  );
});

// ---------------------------------------------------------------------------------------------

describe("S-038 AC1: the live check is written down for a person with Docker", () => {
  it("container.md gives the commands of the dry run's live check", () => {
    const doc = read("docs/bench/container.md");
    const live = doc.slice(doc.indexOf("## The live check"));
    expect(doc).toContain("## The live check");
    expect(live).toContain("api.anthropic.com");
    expect(live).toMatch(/docker network create --internal/);
    expect(live).toMatch(/example\.com|another host/);
    expect(doc).not.toMatch(/Open, for development only, until S-038/);
  });
});
