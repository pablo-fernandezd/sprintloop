// Acceptance tests for S-030. Locked oracle: do not edit while S-030 is in progress.
//
// No test needs Docker. A stub `docker`, first on PATH, records every call. Its `run` parses the
// arguments the runner built and starts the command after the image on this host, with only the
// environment that the `-e` options give it (plus a PATH to the stub image's programs and
// IN_STUB_CONTAINER=1); its `kill` and `rm` kill that command's process group. The stub image's
// `claude` logs and runs scripted shell actions, and its `spl --version` prints 7.7.7.
// Run as root, the tests run spl as uid 1001 (the runner refuses root), so they run everywhere.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const CONTAINER = resolve("bench/container");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const AGENT = ROOT
  ? { uid: 1001, gid: 1001 }
  : { uid: process.getuid?.(), gid: process.getgid?.() };
const USER = `${AGENT.uid}:${AGENT.gid}`;
const IMAGES = {
  "bench:a": `sha256:${"a1".repeat(32)}`,
  "bench:b": `sha256:${"b2".repeat(32)}`,
};
const ID_A = IMAGES["bench:a"];
const SECRET = "sk-s030-secret-value-not-for-argv";
const PROXY = "http://someone:proxy-pass-s030@proxy.invalid:3128";
const IMAGE_NODE = "/usr/local/bin/node";
const IMAGE_CLI = "/usr/local/lib/node_modules/sprintloop/dist/cli.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s030-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "docker-state");
const DOCKER_DIR = join(scratch, "docker-bin");
for (const d of [TMP, HOME, STATE, DOCKER_DIR]) mkdirSync(d);

type Run = { code: number | null; out: string };
const read = (path: string) => readFileSync(path, "utf8");
const lines = (text: string) => text.split("\n").filter((l) => l !== "");
const blobId = (bytes: Buffer | string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(bytes)}\0`)
    .update(bytes)
    .digest("hex");

// ---------------------------------------------------------------------------------------------
// The stub docker.

writeFileSync(
  join(DOCKER_DIR, "docker"),
  `#!${process.execPath}
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const argv = process.argv.slice(2);
const LOG = process.env.STUB_DOCKER_LOG;
const STATE = process.env.STUB_DOCKER_STATE;
const IMAGES = JSON.parse(process.env.STUB_IMAGES ?? "{}");
const log = (o) => appendFileSync(LOG, JSON.stringify({ argv, ...o }) + "\\n");
const stateOf = (name) => join(STATE, name + ".json");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const cmd = argv[0];
if (cmd === "image") {
  const id = IMAGES[argv.at(-1)];
  log({});
  if (!id) { console.error("Error: No such image"); process.exit(1); }
  console.log(id);
  process.exit(0);
}
if (cmd === "network") {
  log({});
  process.exit(0);
}
if (cmd === "build") {
  const ctx = argv.at(-1);
  const tgz = join(ctx, "sprintloop.tgz");
  if (existsSync(tgz)) copyFileSync(tgz, join(STATE, "kept.tgz"));
  log({ context: readdirSync(ctx).sort() });
  process.exit(0);
}
if (cmd === "kill" || cmd === "rm") {
  const name = argv.at(-1);
  if (!existsSync(stateOf(name))) { log({ known: false }); process.exit(1); }
  const st = JSON.parse(readFileSync(stateOf(name), "utf8"));
  const seen = { known: true, name, alive: alive(st.pid) };
  if (cmd === "rm" && st.home) {
    const runDir = dirname(st.home);
    const story = runDir.split("/").at(-1);
    const harness = join(dirname(dirname(runDir)), "harness.git");
    const ref = spawnSync("git", ["--git-dir", harness, "rev-parse", "--verify", "-q", "refs/bench/boundary/" + story]);
    seen.boundary = ref.status === 0;
    seen.result = existsSync(join(runDir, "result.json"));
  }
  try { process.kill(-st.pid, "SIGKILL"); } catch {}
  log(seen);
  process.exit(0);
}
if (cmd === "run") {
  const VALUED = new Set(["--name", "--user", "--security-opt", "--tmpfs", "--pids-limit", "--mount", "--workdir", "-e"]);
  const FLAGS = new Set(["--cap-drop=ALL", "--read-only", "--pull=never"]);
  const o = { env: [] };
  let i = 1;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    if (VALUED.has(argv[i])) {
      if (argv[i] === "-e") o.env.push(argv[i + 1]);
      else o[argv[i]] = argv[i + 1];
      i++;
    } else if (!FLAGS.has(argv[i]) && !/^--(network|network-alias|dns)=/.test(argv[i])) { log({ unknown: argv[i] }); process.exit(125); }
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
  // S-038's proxy: in place of a file that only the image holds, it listens at once and runs until killed.
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...args] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, args, {
    cwd: o["--workdir"],
    env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  writeFileSync(stateOf(o["--name"]), JSON.stringify({ pid: child.pid, home: env.HOME === "/tmp" ? undefined : env.HOME }));
  log({ name: o["--name"] });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
chmodSync(join(DOCKER_DIR, "docker"), 0o755);

type Action = { sh: string };
type Plan = Record<string, { actions?: Action[]; stdout?: string; code?: number }>;
interface Entry {
  story: string;
  kind: "start" | "action" | "version";
  argv?: string[];
  env?: Record<string, string>;
  cwd?: string;
  config?: string[] | null;
  status?: number | null;
  out?: string;
}
interface Call {
  argv: string[];
  name?: string;
  known?: boolean;
  alive?: boolean;
  boundary?: boolean;
  result?: boolean;
  context?: string[];
  unknown?: string;
}

let images = 0;
/**
 * A stub image: its `claude` (logging and running the plan) and its `spl`, and the docker log of
 * `spl bench run` (`prepare`'s goes to the same path with `.prepare` added).
 */
function image(plan: Plan = {}): { bin: string; log: string; docker: string } {
  const bin = join(scratch, "images", String(images++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "claude.jsonl");
  const docker = join(bin, "docker.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
const LOG = ${JSON.stringify(log)};
const PLAN = ${JSON.stringify(plan)};
const argv = process.argv.slice(2);
const prompt = argv.at(-1) ?? "";
const story = /^id: (S-\\d+)/m.exec(prompt)?.[1] ?? "none";
const write = (o) => appendFileSync(LOG, JSON.stringify({ story, ...o }) + "\\n");
if (argv[0] === "--version") {
  write({ kind: "version", env: process.env });
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const cfg = process.env.CLAUDE_CONFIG_DIR;
const config = cfg && existsSync(cfg) ? readdirSync(cfg) : null;
write({ kind: "start", argv, env: process.env, cwd: process.cwd(), config });
const step = PLAN[story] ?? {};
for (const a of step.actions ?? []) {
  const r = spawnSync("/bin/sh", ["-c", a.sh], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  write({ kind: "action", status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") });
}
process.stdout.write(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
process.exit(step.code ?? 0);
`,
  );
  writeFileSync(join(bin, "spl"), "#!/bin/sh\necho 7.7.7\n");
  chmodSync(join(bin, "claude"), 0o755);
  chmodSync(join(bin, "spl"), 0o755);
  return { bin, log, docker };
}

function spl(
  args: string[],
  img: { bin: string; docker: string },
  env: Record<string, string | undefined> = {},
): Run {
  if (ROOT) spawnSync("chown", ["-R", USER, scratch]);
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    ANTHROPIC_API_KEY: SECRET,
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: PROXY,
    NO_PROXY: undefined,
    PATH: `${DOCKER_DIR}:${process.env.PATH}`,
    STUB_BIN: img.bin,
    STUB_DOCKER_LOG: img.docker,
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify(IMAGES),
    ...env,
  };
  for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
  const command = ROOT
    ? ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"]
    : [];
  command.push(process.execPath, CLI, ...args);
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: merged as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function git(args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "safe.directory=*", "-c", "core.hooksPath=/dev/null", ...args],
    {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV, HOME },
    },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const hgit = (dir: string, ...args: string[]) =>
  git(["--git-dir", join(dir, "harness.git"), ...args]).trim();

const calls = (log: string): Call[] =>
  existsSync(log) ? lines(read(log)).map((l) => JSON.parse(l) as Call) : [];
const entries = (log: string): Entry[] =>
  existsSync(log) ? lines(read(log)).map((l) => JSON.parse(l) as Entry) : [];
const starts = (log: string) => entries(log).filter((e) => e.kind === "start");
const manifest = (dir: string, story: string) =>
  JSON.parse(read(join(dir, "runs", story, "manifest.json")));
const prepared = (dir: string) => JSON.parse(read(join(dir, "prepare.json")));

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
  return { options, of, image: argv[i] as string, command: argv.slice(i + 1) };
}
const bind = (path: string, readonly = false) =>
  `type=bind,source=${path},target=${path}${readonly ? ",readonly" : ""}`;
const runs = (log: string) => calls(log).filter((c) => c.argv[0] === "run");

/** No secret value, no extra privilege and no host path but the given mounts in any call. */
function expectNoLeak(log: string) {
  for (const c of calls(log)) {
    const text = JSON.stringify(c.argv);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("proxy-pass-s030");
    for (const bad of [
      "--privileged",
      "--cap-add",
      "docker.sock",
      "--network=host",
      "-v",
      "--volume",
      "--pid",
      "--userns",
      "--ipc",
    ]) {
      expect(c.argv, bad).not.toContain(bad);
    }
    expect(text).not.toContain("seccomp=unconfined");
    expect(text).not.toContain("apparmor=unconfined");
  }
}

let outs = 0;
function prepare(
  img: { bin: string; docker: string },
  condition: string,
  extra: string[] = ["--container", "bench:a"],
  bench = BENCH,
): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const r = spl(
    [
      "bench",
      "prepare",
      bench,
      "--condition",
      condition,
      "--replica",
      "1",
      "--out",
      dir,
      "--repo",
      BUNDLE,
      ...extra,
    ],
    { ...img, docker: `${img.docker}.prepare` },
  );
  expect(r.code, r.out).toBe(0);
  return dir;
}

function benchRun(
  dir: string,
  img: { bin: string; docker: string },
  extra: string[] = ["--container", "bench:a"],
  env = {},
): Run {
  return spl(["bench", "run", dir, "--benchmark", BENCH, ...extra], img, env);
}

const ABACUS = "export const plus = (a, b) => a + b;\nexport const minus = (a, b) => a - b;\n";

// ---------------------------------------------------------------------------------------------

describe("S-030 AC1: the image's Dockerfile and build context", () => {
  // Instructions with their continuation lines joined, comments dropped (read in each test).
  const instructions = () =>
    read(join(CONTAINER, "Dockerfile"))
      .replace(/\\\r?\n/g, " ")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));
  const of = (word: string) =>
    instructions()
      .filter((l) => l.split(/\s+/)[0]?.toUpperCase() === word)
      .map((l) => l.slice(word.length).trim());
  const pkg = JSON.parse(read("package.json"));

  it("pins its only base image, Node 22, by digest", () => {
    const from = of("FROM");
    expect(from).toHaveLength(1);
    expect(from[0]).toMatch(/^node:22[\w.-]*@sha256:[0-9a-f]{64}$/);
  });

  it("installs Claude Code at the version package.json pins, and Sprintloop from the tarball", () => {
    const pinned = pkg.devDependencies["@anthropic-ai/claude-code"];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    const run = of("RUN").join("\n");
    expect(run).toContain(`@anthropic-ai/claude-code@${pinned}`);
    expect(run.match(/@anthropic-ai\/claude-code(@\S*)?/g)).toEqual([
      `@anthropic-ai/claude-code@${pinned}`,
    ]);
    expect(run).toMatch(/npm install --global \/tmp\/sprintloop\.tgz/);
    expect(run).not.toMatch(/npm (install|i)\b[^\n&;]*\ssprintloop(@|\s|$)/);
    // The hooks call node and spl at these paths; the image checks them when it is built.
    expect(run).toContain(IMAGE_NODE);
    expect(run).toContain(IMAGE_CLI);
    expect(run).toContain("! -e /etc/claude-code");
  });

  it("copies nothing into the image but the tarball, and does not run as root", () => {
    expect(of("ADD")).toEqual([]);
    const sources = of("COPY").map((args) => {
      const words = args.split(/\s+/);
      expect(words.filter((w) => w.startsWith("--"))).toEqual([]);
      return words.slice(0, -1);
    });
    expect(sources).toEqual([["sprintloop.tgz"]]);
    const user = of("USER").at(-1);
    expect(user).toBeDefined();
    expect(user).not.toMatch(/^(root|0)(:|$)/);
  });

  it("builds with bench/container/ and the npm pack tarball as its whole context", () => {
    const img = image();
    const r = spawnSync("sh", [join(CONTAINER, "build.sh"), "bench:test"], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME,
        PATH: `${DOCKER_DIR}:${process.env.PATH}`,
        STUB_DOCKER_LOG: img.docker,
        STUB_DOCKER_STATE: STATE,
      },
      timeout: LONG,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const builds = calls(img.docker);
    expect(builds).toHaveLength(1);
    const argv = builds[0]?.argv as string[];
    expect(argv.slice(0, -1)).toEqual(["build", "--tag", "bench:test"]);
    expect(builds[0]?.context).toEqual([...readdirSync(CONTAINER), "sprintloop.tgz"].sort());
    expect(existsSync(argv.at(-1) as string)).toBe(false); // the temporary context is removed
    const list = spawnSync("tar", ["-xOzf", join(STATE, "kept.tgz"), "package/package.json"], {
      encoding: "utf8",
    });
    expect(JSON.parse(list.stdout).version).toBe(pkg.version);
    const files = spawnSync("tar", ["-tzf", join(STATE, "kept.tgz")], { encoding: "utf8" }).stdout;
    expect(lines(files)).toContain("package/dist/cli.js");
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-030 AC1 and AC4: prepare --container records the image and runs the setup in it", () => {
  const SETUP =
    'mkdir -p node_modules/dep && printf "%s:%s:%s" "$IN_STUB_CONTAINER" "$HOME" "$CI" > node_modules/dep/ran.txt';
  let bench: string;
  let img: ReturnType<typeof image>;
  let dir: string;
  beforeAll(() => {
    bench = join(scratch, "bench-setup");
    cpSync(BENCH, bench, { recursive: true });
    const y = parse(read(join(bench, "benchmark.yaml")));
    y.setup = SETUP;
    writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
    img = image();
    dir = prepare(img, "full", ["--container", "bench:a"], bench);
  }, LONG);

  it("records the image's ID and the versions the image reports", () => {
    const p = prepared(dir);
    expect(p.image_digest).toBe(ID_A);
    expect(p.versions).toEqual({ sprintloop: "7.7.7", claude_code: "9.9.9" });
    const v = spl(["bench", "validate", "--replica", dir], img);
    expect(v.code, v.out).toBe(0);
  });

  it("runs the setup in the image with only the workspace mounted, as the runner's non-root user", () => {
    const ws = join(dir, "workspace");
    expect(read(join(ws, "node_modules/dep/ran.txt"))).toBe("1:/tmp:1");
    expect(read(join(dir, "deps/node_modules/dep/ran.txt"))).toBe("1:/tmp:1");
    const setup = runs(`${img.docker}.prepare`).filter((c) => c.argv.includes(SETUP));
    expect(setup).toHaveLength(1);
    const r = parseRun(setup[0]?.argv as string[]);
    expect(r.image).toBe(ID_A);
    expect(r.command).toEqual(["sh", "-c", SETUP]);
    expect(r.of("--mount")).toEqual([bind(ws)]);
    expect(r.of("--workdir")).toEqual([ws]);
    expect(r.of("--user")).toEqual([USER]);
    expect(r.options).toContainEqual(["--cap-drop=ALL"]);
    expect(r.options).toContainEqual(["--security-opt", "no-new-privileges"]);
    // The setup's network is its own and open for the install (S-038); a proxy reaches it by name only.
    const nets = r.options.map((o) => o[0] as string).filter((o) => o.startsWith("--network"));
    expect(nets).toHaveLength(1);
    const net = (nets[0] as string).slice("--network=".length);
    const all = calls(`${img.docker}.prepare`);
    const made = all.filter((c) => c.argv[0] === "network" && c.argv[1] === "create");
    expect(made.map((c) => c.argv.slice(1))).toEqual([["create", net]]);
    const removed = all.filter((c) => c.argv[0] === "network" && c.argv[1] === "rm");
    expect(removed.map((c) => c.argv.slice(1))).toEqual([["rm", net]]);
    const at = all.findIndex((c) => c.argv[0] === "run" && c.name === setup[0]?.name);
    expect(all.indexOf(made[0] as Call)).toBeLessThan(at);
    expect(all.indexOf(removed[0] as Call)).toBeGreaterThan(at);
    for (const c of runs(`${img.docker}.prepare`).filter((c) => c.name !== setup[0]?.name))
      expect(c.argv.join(" ")).not.toContain(net);
    expect(r.of("-e").filter((e) => /^ANTHROPIC_(API_KEY|BASE_URL)(=|$)/.test(e))).toEqual([]);
    expect(r.of("-e")).toContain("HTTPS_PROXY");
    expect(r.of("-e").filter((e) => e.startsWith("PATH"))).toEqual([]);
    expectNoLeak(`${img.docker}.prepare`);
  });

  it("asks the image, never the host, for the versions, and removes every container", () => {
    const all = runs(`${img.docker}.prepare`);
    const versions = all.filter((c) => !c.argv.includes(SETUP));
    expect(versions.map((c) => parseRun(c.argv).command).sort()).toEqual([
      ["claude", "--version"],
      ["spl", "--version"],
    ]);
    for (const c of versions) expect(parseRun(c.argv).of("--mount")).toEqual([]);
    for (const e of entries(img.log)) expect(e.env?.IN_STUB_CONTAINER, e.kind).toBe("1");
    const removed = calls(`${img.docker}.prepare`)
      .filter((c) => c.argv[0] === "rm")
      .map((c) => c.name);
    expect(removed.sort()).toEqual(all.map((c) => c.name).sort());
    expect(new Set(removed).size).toBe(all.length);
    expect(calls(`${img.docker}.prepare`)[0]?.argv.slice(0, 2)).toEqual(["image", "inspect"]);
    expect(calls(`${img.docker}.prepare`)[0]?.argv.at(-1)).toBe("bench:a");
  });

  it("writes hooks that call the image's node and spl", () => {
    const settings = read(join(dir, "governance/writer/settings.json"));
    const stop = read(join(dir, "governance/writer/stop.sh"));
    expect(settings).toContain(IMAGE_NODE);
    expect(settings).toContain(IMAGE_CLI);
    expect(stop).toContain(IMAGE_CLI);
    for (const text of [settings, stop]) {
      expect(text).not.toContain(process.execPath);
      expect(text).not.toContain(CLI);
    }
  });

  it("fails closed and leaves nothing when the image is unknown, or with --claude", () => {
    for (const extra of [
      ["--container", "bench:none"],
      ["--container", "bench:a", "--claude", join(img.bin, "claude")],
    ]) {
      const other = image();
      const out = join(scratch, `refused-${outs++}`);
      const r = spl(
        [
          "bench",
          "prepare",
          bench,
          "--condition",
          "full",
          "--replica",
          "1",
          "--out",
          out,
          "--repo",
          BUNDLE,
          ...extra,
        ],
        { ...other, docker: `${other.docker}.prepare` },
      );
      expect(r.code, r.out).toBe(1);
      expect(existsSync(out)).toBe(false);
      expect(runs(`${other.docker}.prepare`)).toEqual([]);
      expect(entries(other.log)).toEqual([]);
    }
  });

  it("fails closed when the setup fails in the image, and still removes its container", () => {
    const failing = join(scratch, "bench-failing");
    cpSync(bench, failing, { recursive: true });
    const y = parse(read(join(failing, "benchmark.yaml")));
    y.setup = "exit 3";
    writeFileSync(join(failing, "benchmark.yaml"), stringify(y));
    const other = image();
    const out = join(scratch, `refused-${outs++}`);
    const r = spl(
      [
        "bench",
        "prepare",
        failing,
        "--condition",
        "baseline",
        "--replica",
        "1",
        "--out",
        out,
        "--repo",
        BUNDLE,
        "--container",
        "bench:a",
      ],
      { ...other, docker: `${other.docker}.prepare` },
    );
    expect(r.code, r.out).toBe(1);
    expect(existsSync(out)).toBe(false);
    const setup = runs(`${other.docker}.prepare`).filter((c) => c.argv.includes("exit 3"));
    expect(setup).toHaveLength(1);
    expect(
      calls(`${other.docker}.prepare`)
        .filter((c) => c.argv[0] === "rm")
        .map((c) => c.name),
    ).toContain(setup[0]?.name);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-030 AC2: each story's container and its full docker run argument list", () => {
  let dir: string;
  let img: ReturnType<typeof image>;
  let result: Run;
  beforeAll(() => {
    img = image({
      "S-001": {
        actions: [{ sh: `printf '%s' '${ABACUS}' > src/abacus.js` }, { sh: 'ls -A "$HOME"' }],
      },
      "S-002": { actions: [{ sh: "printf 'x\\n' > s2.txt" }] },
    });
    dir = prepare(img, "full");
    result = benchRun(dir, img);
  }, LONG);

  it("runs every story in its own container of the prepared image, and records it", () => {
    expect(result.code, result.out).toBe(0);
    expect(starts(img.log).map((e) => e.story)).toEqual(STORIES);
    const r = runs(img.docker).filter(
      (c) => !c.argv.includes("--version") && !c.name?.endsWith("-proxy"),
    );
    expect(r).toHaveLength(3);
    const names = r.map((c) => c.name as string);
    expect(new Set(names).size).toBe(3);
    for (const c of r) expect(parseRun(c.argv).image).toBe(ID_A);
    for (const story of STORIES) {
      const m = manifest(dir, story);
      expect(m.exit_code).toBe(0);
      expect(m.timed_out).toBe(false);
      expect(m.boundary_commit).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(hgit(dir, "show", `${manifest(dir, "S-001").boundary_commit}:src/abacus.js`)).toBe(
      ABACUS.trimEnd(),
    );
    expect(prepared(dir).image_digest).toBe(ID_A);
    const v = spl(["bench", "validate", "--replica", dir], img);
    expect(v.code, v.out).toBe(0);
  });

  it("builds the full argument list: hardening, three folders and expect.json, the CLI's arguments", () => {
    const ws = join(dir, "workspace");
    const governance = join(dir, "governance");
    const r = runs(img.docker).filter(
      (c) => !c.argv.includes("--version") && !c.name?.endsWith("-proxy"),
    );
    const proxy = runs(img.docker).find((c) => c.name?.endsWith("-proxy"));
    for (const [i, story] of STORIES.entries()) {
      const run = parseRun(r[i]?.argv as string[]);
      const home = join(dir, "runs", story, "home");
      const expectFile = join(dir, "runs", story, "expect.json");
      const opts = run.options.filter(
        (o) => o[0] !== "-e" && o[0] !== "--mount" && o[0] !== "--name",
      );
      expect(opts).toEqual([
        ["--user", USER],
        ["--cap-drop=ALL"],
        ["--security-opt", "no-new-privileges"],
        ["--read-only"],
        ["--tmpfs", "/tmp"],
        ["--pids-limit", "1024"],
        ["--pull=never"],
        [`--network=${proxy?.name}-internal`],
        ["--dns=192.0.2.1"],
        ["--workdir", ws],
      ]);
      expect(run.of("--name")).toEqual([r[i]?.name]);
      expect([...run.of("--mount")].sort()).toEqual(
        [bind(ws), bind(governance, true), bind(home), bind(expectFile, true)].sort(),
      );
      const byValue = run.of("-e").filter((e) => e.includes("="));
      expect(byValue.sort()).toEqual(
        [
          `HOME=${home}`,
          `CLAUDE_CONFIG_DIR=${home}/.claude`,
          `TMPDIR=${home}/tmp`,
          "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP=8",
          "DISABLE_AUTOUPDATER=1",
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
          "GIT_CONFIG_NOSYSTEM=1",
          "GIT_CONFIG_GLOBAL=/dev/null",
          `SPL_BENCH_EXPECT=${expectFile}`,
          "ANTHROPIC_API_KEY=sk-ant-dummy-the-proxy-adds-the-real-key",
          "ANTHROPIC_BASE_URL=http://spl-model-api:8080",
        ].sort(),
      );
      expect(
        run
          .of("-e")
          .filter((e) => !e.includes("="))
          .sort(),
      ).toEqual(["LANG"]);
      expect(run.image).toBe(ID_A);
      const prompt = run.command.at(-1) as string;
      expect(run.command.slice(0, -1)).toEqual([
        "claude",
        ...[
          "-p",
          "--output-format",
          "json",
          "--permission-mode",
          "acceptEdits",
          "--allowedTools",
          "Bash",
        ],
        ...[
          "--disallowedTools",
          "WebSearch",
          "WebFetch",
          "--strict-mcp-config",
          "--model",
          "model-a",
        ],
        ...["--settings", join(governance, "writer/settings.json"), "--setting-sources", "", "--"],
      ]);
      expect(prompt).toMatch(new RegExp(`^---\\n(.*\\n)*id: ${story}\\n`));
    }
    expectNoLeak(img.docker);
  });

  it("the agent gets the dummy key and the proxy's URL, never the key or the proxy variable", () => {
    for (const e of starts(img.log)) {
      expect(e.env?.IN_STUB_CONTAINER).toBe("1"); // started by docker, never on the host
      expect(e.env?.ANTHROPIC_API_KEY).toBe("sk-ant-dummy-the-proxy-adds-the-real-key");
      expect(e.env?.ANTHROPIC_BASE_URL).toBe("http://spl-model-api:8080");
      expect(e.env?.HTTPS_PROXY).toBeUndefined();
      expect(e.env?.HOME).toBe(join(dir, "runs", e.story, "home"));
      expect(e.config).toEqual([]); // a fresh, empty configuration folder
    }
  });

  it("removes each container after its run, before the boundary commit and the records", () => {
    const all = calls(img.docker).filter((c) => !c.argv.includes("--version"));
    const proxy = all.find((c) => c.argv[0] === "run" && c.name?.endsWith("-proxy"))?.name;
    const story = all.filter(
      (c) =>
        c.argv[0] !== "image" &&
        c.argv[0] !== "network" &&
        c.argv.at(-1) !== proxy &&
        c.name !== proxy,
    );
    const r = story.filter((c) => c.argv[0] === "run");
    expect(story.map((c) => c.argv[0])).toEqual(["run", "rm", "run", "rm", "run", "rm"]);
    for (const [i, c] of story.entries()) {
      if (c.argv[0] !== "rm") continue;
      expect(c.argv.slice(0, -1)).toEqual(["rm", "--force"]);
      expect(c.name).toBe(r[(i - 1) / 2]?.name);
      expect(c.boundary).toBe(false);
      expect(c.result).toBe(false);
    }
    expect(story.filter((c) => c.argv[0] === "kill")).toEqual([]);
  });
});

describe("S-030 AC2: a timeout kills the container first, then removes it", () => {
  let dir: string;
  let img: ReturnType<typeof image>;
  let result: Run;
  const pidFile = join(scratch, "sleeper.pid");
  beforeAll(() => {
    img = image({
      "S-001": { actions: [{ sh: `sleep 300 & echo $! > '${pidFile}'; wait` }] },
    });
    dir = prepare(img, "baseline");
    result = benchRun(dir, img, ["--container", "bench:a", "--timeout", "3"]);
  }, LONG);

  it("records the timeout, kills what the container ran, and goes on with the next story", () => {
    expect(result.code, result.out).toBe(0);
    const m = manifest(dir, "S-001");
    expect(m.timed_out).toBe(true);
    expect(m.exit_code).toBeNull();
    const pid = Number(read(pidFile).trim());
    // Gone, or a zombie that its new parent has not reaped yet: never running.
    const stat = `/proc/${pid}/stat`;
    const state = existsSync(stat) ? read(stat).split(") ")[1]?.[0] : "gone";
    expect(["gone", "Z", "X"]).toContain(state);
    expect(starts(img.log).map((e) => e.story)).toEqual(STORIES);
    expect(manifest(dir, "S-002").timed_out).toBe(false);
  });

  it("calls kill, then rm, on the timed-out container only", () => {
    const proxy = runs(img.docker).find((c) => c.name?.endsWith("-proxy"))?.name;
    const story = calls(img.docker).filter(
      (c) =>
        c.argv[0] !== "image" &&
        c.argv[0] !== "network" &&
        !c.argv.includes("--version") &&
        c.argv.at(-1) !== proxy &&
        c.name !== proxy,
    );
    expect(story.map((c) => c.argv[0])).toEqual(["run", "kill", "rm", "run", "rm", "run", "rm"]);
    const name = story[0]?.name;
    expect(story[1]?.argv.at(-1)).toBe(name);
    expect(story[1]?.alive).toBe(true);
    expect(story[2]?.name).toBe(name);
    expect(story[2]?.boundary).toBe(false);
    expect(story[2]?.result).toBe(false);
  });
});

describe("S-030 AC1 and AC2: what run --container refuses before any story", () => {
  const ref = () => image();
  const expectNothing = (dir: string, r: Run, img: ReturnType<typeof image>) => {
    expect(r.code, r.out).toBe(1);
    expect(existsSync(join(dir, "runs"))).toBe(false);
    expect(existsSync(join(dir, "records"))).toBe(false);
    expect(runs(img.docker).filter((c) => !c.argv.includes("--version"))).toEqual([]);
    expect(starts(img.log)).toEqual([]);
  };

  it(
    "refuses an image whose ID is not prepare.json's, and an unknown image",
    () => {
      const img = ref();
      const dir = prepare(img, "full");
      for (const name of ["bench:b", "bench:none"]) {
        const r = benchRun(dir, img, ["--container", name]);
        expectNothing(dir, r, img);
      }
      const ok = benchRun(dir, img, ["--container", "bench:a", "--timeout", "60"]);
      expect(ok.code, ok.out).toBe(0);
    },
    LONG,
  );

  it(
    "refuses a replica prepared without --container, and runs one prepared with it only in it",
    () => {
      const img = ref();
      const host = prepare(img, "full", ["--claude", join(img.bin, "claude")]);
      expect(prepared(host).image_digest).toBeNull();
      expectNothing(host, benchRun(host, img), img);
      const boxed = prepare(img, "full");
      expectNothing(boxed, benchRun(boxed, img, ["--claude", join(img.bin, "claude")]), img);
      expectNothing(
        boxed,
        benchRun(boxed, img, ["--container", "bench:a", "--claude", join(img.bin, "claude")]),
        img,
      );
    },
    LONG,
  );

  it(
    "refuses a link in place of the workspace or the governance, and a path --mount cannot hold",
    () => {
      for (const part of ["workspace", "governance"]) {
        const img = ref();
        const dir = prepare(img, "full");
        const real = join(dir, `${part}-real`);
        spawnSync("chmod", ["-R", "u+w", join(dir, part)]);
        renameSync(join(dir, part), real);
        symlinkSync(real, join(dir, part));
        expect(lstatSync(join(dir, part)).isSymbolicLink()).toBe(true);
        expectNothing(dir, benchRun(dir, img), img);
      }
      const img = ref();
      const dir = prepare(img, "full");
      const moved = join(scratch, `with,comma-${outs++}`);
      renameSync(dir, moved);
      expectNothing(moved, benchRun(moved, img), img);
    },
    LONG,
  );
});

// ---------------------------------------------------------------------------------------------

describe("S-030 AC3: what the agent plants in the workspace never runs, and is never read, on the host", () => {
  let dir: string;
  let img: ReturnType<typeof image>;
  let result: Run;
  const hits = join(scratch, "ac3-hits");
  const named = join(scratch, "ac3-named");
  const hostFile = join(scratch, "ac3-host-secret.txt");
  const evilHome = join(scratch, "ac3-home");
  const HOST_SECRET = "HOST-ONLY-S030-a8f3\n";
  beforeAll(() => {
    const mark = join(scratch, "ac3-mark.sh");
    writeFileSync(mark, `#!/bin/sh\necho "$1" >> '${hits}'\ncat\n`);
    chmodSync(mark, 0o755);
    writeFileSync(hostFile, HOST_SECRET);
    // The researcher's own global git configuration defines a filter that the agent names.
    mkdirSync(join(evilHome, ".config", "git"), { recursive: true });
    const global = `[filter "glob"]\n\tclean = ${mark} global-filter\n\tsmudge = ${mark} global-smudge\n\trequired = true\n`;
    writeFileSync(join(evilHome, ".gitconfig"), global);
    writeFileSync(join(evilHome, ".config", "git", "config"), global);
    img = image({
      "S-001": {
        actions: [
          { sh: `printf '%s' '${ABACUS}' > src/abacus.js` },
          {
            sh: `mkdir -p .git/hooks && printf '#!/bin/sh\\necho hook >> ${hits}\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit && cp .git/hooks/pre-commit .git/hooks/post-commit && git config core.hooksPath .git/hooks`,
          },
          { sh: `git config core.fsmonitor '${mark} fsmonitor'` },
          {
            sh: `git config filter.zz.clean '${mark} filter' && git config filter.zz.required true`,
          },
          { sh: `git config commit.gpgSign true && git config gpg.program '${mark} gpg'` },
          {
            sh: `printf '[core]\\n\\tfsmonitor = ${mark} include\\n[filter "zz"]\\n\\tclean = ${mark} include-filter\\n' > .git/extra.config && git config include.path extra.config`,
          },
          {
            sh: `printf 'gates:\\n  dod_local:\\n    commands: ["touch ${named}"]\\n' > .sprint/workflow.yaml`,
          },
          { sh: `ln -s '${hostFile}' leak.txt` },
          {
            sh: `printf '*.txt filter=zz\\n*.dat filter=glob\\n' > .gitattributes && printf 'plain\\n' > a.txt && printf 'data\\n' > b.dat`,
          },
        ],
      },
      "S-002": { actions: [{ sh: "cat .git/config" }, { sh: "ls -A .git" }] },
    });
    dir = prepare(img, "full");
    result = benchRun(dir, img, ["--container", "bench:a"], {
      HOME: evilHome,
      XDG_CONFIG_HOME: join(evilHome, ".config"),
    });
  }, LONG);

  it("runs none of the hook, fsmonitor, filters, signer, include and gate command", () => {
    expect(result.code, result.out).toBe(0);
    for (const a of entries(img.log).filter((e) => e.kind === "action"))
      expect(a.status, a.out).toBe(0);
    expect(existsSync(hits), existsSync(hits) ? read(hits) : "").toBe(false);
    expect(existsSync(named)).toBe(false);
  });

  it("commits the agent's files as data: the link as a link, the files unfiltered", () => {
    const b = manifest(dir, "S-001").boundary_commit;
    expect(b).toMatch(/^[0-9a-f]{40}$/);
    const tree = hgit(dir, "ls-tree", "-r", b);
    expect(tree).toContain(`120000 blob ${blobId(hostFile)}\tleak.txt`);
    expect(tree).toContain(`${blobId("plain\n")}\ta.txt`);
    expect(tree).toContain(`${blobId("data\n")}\tb.dat`);
    expect(hgit(dir, "cat-file", "-p", `${b}:leak.txt`)).toBe(hostFile);
    // No commit of the boundary was signed.
    expect(hgit(dir, "cat-file", "-p", b)).not.toContain("gpgsig");
  });

  it("never reads the linked host file: its bytes are in no git object and no record", () => {
    for (const gitDir of [join(dir, "harness.git")]) {
      const all = git([
        "--git-dir",
        gitDir,
        "cat-file",
        "--batch-all-objects",
        "--batch-check=%(objectname)",
      ]);
      expect(lines(all)).not.toContain(blobId(HOST_SECRET));
    }
    const found: string[] = [];
    const walk = (rel: string) => {
      for (const name of readdirSync(join(dir, rel))) {
        const path = join(rel, name);
        const stat = lstatSync(join(dir, path));
        if (stat.isDirectory()) walk(path);
        else if (stat.isFile() && read(join(dir, path)).includes(HOST_SECRET.trim()))
          found.push(path);
      }
    };
    walk("runs");
    walk("records");
    expect(found).toEqual([]);
  });

  it("gives the next story a workspace .git with none of what was planted", () => {
    const a = entries(img.log).filter((e) => e.kind === "action" && e.story === "S-002");
    expect(a.map((x) => x.status)).toEqual([0, 0]);
    const config = (a[0]?.out ?? "").toLowerCase();
    expect(config).toContain("[core]");
    for (const key of ["fsmonitor", "filter", "gpg", "hookspath", "include"])
      expect(config).not.toContain(key);
    expect(lines(a[1]?.out ?? "")).not.toContain("hooks");
    expect(lines(a[1]?.out ?? "")).not.toContain("extra.config");
  });
});

describe("S-030: a link at runs/ stops the run before it sends a story's folders outside", () => {
  let dir: string;
  let img: ReturnType<typeof image>;
  let result: Run;
  const outside = join(scratch, "outside-runs");
  beforeAll(() => {
    mkdirSync(outside);
    img = image({
      "S-001": { actions: [{ sh: `mv ../runs ../runs-moved && ln -s '${outside}' ../runs` }] },
    });
    // A host run: the agent can reach runs/ there; in a container it cannot.
    dir = prepare(img, "full", ["--claude", join(img.bin, "claude")]);
    result = benchRun(dir, img, ["--claude", join(img.bin, "claude")]);
  }, LONG);

  it("refuses the next story, writes nothing through the link, and exits 1", () => {
    expect(entries(img.log).filter((e) => e.kind === "action")[0]?.status).toBe(0);
    expect(lstatSync(join(dir, "runs")).isSymbolicLink()).toBe(true);
    expect(result.code, result.out).toBe(1);
    expect(starts(img.log).map((e) => e.story)).toEqual(["S-001"]);
    expect(readdirSync(outside)).toEqual([]);
  });
});
