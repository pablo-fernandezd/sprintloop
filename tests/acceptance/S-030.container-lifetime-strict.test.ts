// Reviewer-written acceptance tests for S-030 (ADR 0008). Locked oracle once committed.
//
// They assert only what AC2 already requires: the runner removes each story's container before
// any host step starts (the `chmod -R` of the workspace included), a container that cannot be
// removed lets no host step start, the workspace and governance are refused before any story when
// `--mount` cannot hold their path, and the container never runs as root.
//
// No test needs Docker: a stub `docker` first on PATH records every call, starts the command after
// the image on this host with only the `-e` environment, and its `rm` records the mode of the
// workspace's `locked` folder (the agent makes it 000) before it kills the command's group.
// Run as root, spl runs as uid 1001 and the scratch is given back to root after each call, so the
// tests also run as root without DAC override.
import { spawnSync } from "node:child_process";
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
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const IMAGES = { "bench:a": `sha256:${"a1".repeat(32)}` };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s030s-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  if (ROOT) own(scratch, 0, 0);
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const HOME = join(scratch, "home");
const TMP = join(scratch, "tmp");
const STATE = join(scratch, "docker-state");
const DOCKER_DIR = join(scratch, "docker-bin");
for (const d of [HOME, TMP, STATE, DOCKER_DIR]) mkdirSync(d);

/** Gives `path` to uid:gid: a folder before its entries when it goes to root, after them else. */
function own(path: string, uid: number, gid: number): void {
  const stat = lstatSync(path);
  if (uid === 0) lchownSync(path, uid, gid);
  if (stat.isDirectory()) for (const name of readdirSync(path)) own(join(path, name), uid, gid);
  if (uid !== 0) lchownSync(path, uid, gid);
}

const read = (path: string) => readFileSync(path, "utf8");
const lines = (text: string) => text.split("\n").filter((l) => l !== "");

writeFileSync(
  join(DOCKER_DIR, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const log = (o) => appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify({ argv, ...o }) + "\\n");
const IMAGES = JSON.parse(process.env.STUB_IMAGES ?? "{}");
const stateOf = (name) => join(process.env.STUB_DOCKER_STATE, name + ".json");
const cmd = argv[0];
if (cmd === "image") {
  const id = IMAGES[argv.at(-1)];
  log({});
  if (!id) process.exit(1);
  console.log(id);
  process.exit(0);
}
if (cmd === "kill" || cmd === "rm") {
  const name = argv.at(-1);
  if (!existsSync(stateOf(name))) { log({ known: false }); process.exit(1); }
  const st = JSON.parse(readFileSync(stateOf(name), "utf8"));
  const locked = st.workdir ? join(st.workdir, "locked") : undefined;
  const mode = locked && existsSync(locked) ? lstatSync(locked).mode & 0o777 : null;
  try { process.kill(-st.pid, "SIGKILL"); } catch {}
  const fail = cmd === "rm" && process.env.STUB_RM_FAIL && name.endsWith("-" + process.env.STUB_RM_FAIL);
  log({ name, lockedMode: mode, failed: Boolean(fail) });
  process.exit(fail ? 1 : 0);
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
  // S-038's proxy: in place of a file that only the image holds, it listens at once and runs until killed.
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...args] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, args, { cwd: o["--workdir"], env, stdio: ["ignore", "inherit", "inherit"], detached: true });
  writeFileSync(stateOf(o["--name"]), JSON.stringify({ pid: child.pid, workdir: o["--workdir"] }));
  log({ name: o["--name"], user: o["--user"] });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
chmodSync(join(DOCKER_DIR, "docker"), 0o755);

type Plan = Record<string, { sh?: string }>;
type Call = { argv: string[]; name?: string; lockedMode?: number | null; failed?: boolean };
let images = 0;

/** A stub image: its `claude` logs each start and runs the story's shell action; `spl` prints a version. */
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
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ story, inStub: process.env.IN_STUB_CONTAINER }) + "\\n");
const sh = (${JSON.stringify(plan)})[story]?.sh;
if (sh) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
  );
  writeFileSync(join(bin, "spl"), "#!/bin/sh\necho 7.7.7\n");
  chmodSync(join(bin, "claude"), 0o755);
  chmodSync(join(bin, "spl"), 0o755);
  return { bin, log, docker: join(bin, "docker.jsonl") };
}

type Img = ReturnType<typeof image>;

/** Runs spl (as uid 1001 when the test runs as root, unless `asRoot`). */
function spl(args: string[], img: Img, extra: Record<string, string> = {}, asRoot = false) {
  if (ROOT && !asRoot) own(scratch, 1001, 1001);
  const env = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    // S-038: run --container needs a key, and refuses a base URL of the runner's.
    ANTHROPIC_API_KEY: "sk-ant-fake-s030-strict-key",
    ANTHROPIC_BASE_URL: undefined,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    PATH: `${DOCKER_DIR}:${process.env.PATH}`,
    STUB_BIN: img.bin,
    STUB_DOCKER_LOG: img.docker,
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify(IMAGES),
    ...extra,
  };
  const command =
    ROOT && !asRoot
      ? ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"]
      : [];
  command.push(process.execPath, CLI, ...args);
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env,
    timeout: LONG,
  });
  if (ROOT) own(scratch, 0, 0); // root without DAC override reads the results as their owner
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepare(img: Img, out = join(scratch, `rep-${outs++}`)): string {
  const r = spl(
    [
      ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1"],
      ...["--out", out, "--repo", BUNDLE, "--container", "bench:a"],
    ],
    img,
  );
  expect(r.code, r.out).toBe(0);
  return out;
}

const calls = (log: string): Call[] =>
  existsSync(log) ? lines(read(log)).map((l) => JSON.parse(l) as Call) : [];
const storyRuns = (log: string) =>
  calls(log).filter(
    (c) => c.argv[0] === "run" && !c.argv.includes("--version") && !c.name?.endsWith("-proxy"),
  );
const started = (img: Img) =>
  existsSync(img.log) ? lines(read(img.log)).map((l) => JSON.parse(l).story) : [];
const boundary = (dir: string, story: string) =>
  spawnSync(
    "git",
    [
      ...["--git-dir", join(dir, "harness.git"), "rev-parse", "--verify", "-q"],
      `refs/bench/boundary/${story}`,
    ],
    { encoding: "utf8", env: { ...process.env, ...GIT_ENV, HOME } },
  ).status === 0;

describe("S-030 AC2 (strict): the container is removed before the runner's first host step", () => {
  let dir: string;
  let img: Img;
  let result: { code: number | null; out: string };
  beforeAll(() => {
    img = image({ "S-001": { sh: "mkdir locked && echo x > locked/f && chmod 000 locked" } });
    dir = prepare(img);
    result = spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:a"], img);
  }, LONG);

  it("removes the container while the folder the agent locked is still as it left it", () => {
    expect(result.code, result.out).toBe(0);
    expect(started(img)).toEqual(["S-001", "S-002", "S-003"]);
    const first = storyRuns(img.docker)[0]?.name;
    const rm = calls(img.docker).filter((c) => c.argv[0] === "rm" && c.name === first);
    expect(rm).toHaveLength(1);
    // 000 at the rm: the runner's chmod -R, a host step, had not run yet.
    expect(rm[0]?.lockedMode).toBe(0);
    expect(boundary(dir, "S-001")).toBe(true);
  });
});

describe("S-030 AC2 (strict): a container that cannot be removed lets no host step start", () => {
  let dir: string;
  let img: Img;
  let result: { code: number | null; out: string };
  beforeAll(() => {
    img = image();
    dir = prepare(img);
    result = spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:a"], img, {
      STUB_RM_FAIL: "S-001",
    });
  }, LONG);

  it("stops the run: no boundary commit, no manifest, and no later story", () => {
    const rm = calls(img.docker).filter((c) => c.argv[0] === "rm" && c.failed);
    expect(rm).toHaveLength(1);
    expect(result.code, result.out).toBe(1);
    expect(boundary(dir, "S-001")).toBe(false);
    expect(existsSync(join(dir, "runs", "S-001", "manifest.json"))).toBe(false);
    expect(started(img)).toEqual(["S-001"]);
    expect(storyRuns(img.docker)).toHaveLength(1);
  });
});

describe("S-030 AC2 (strict): what run --container refuses before any story", () => {
  it(
    "refuses a replica whose path --mount cannot hold, though it is otherwise whole",
    () => {
      const img = image();
      const parent = join(scratch, "with,comma");
      mkdirSync(parent);
      const dir = prepare(img, join(parent, "rep"));
      const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:a"], img);
      expect(r.code, r.out).toBe(1);
      expect(existsSync(join(dir, "runs"))).toBe(false);
      expect(existsSync(join(dir, "records"))).toBe(false);
      expect(storyRuns(img.docker)).toEqual([]);
      expect(started(img)).toEqual([]);
    },
    LONG,
  );

  it(
    "never runs the agent as root",
    async () => {
      const { containerUser } = await import(
        pathToFileURL(resolve("dist/bench/container.js")).href
      );
      expect(() => containerUser(0, 0)).toThrow();
      expect(() => containerUser(0, 1001)).toThrow();
      expect(containerUser(1001, 1001)).toBe("1001:1001");
      if (!ROOT) return;
      // As root, the runner itself refuses before any story.
      const img = image();
      const dir = prepare(img);
      const r = spl(
        ["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:a"],
        img,
        {},
        true,
      );
      expect(r.code, r.out).toBe(1);
      expect(existsSync(join(dir, "runs"))).toBe(false);
      expect(storyRuns(img.docker)).toEqual([]);
    },
    LONG,
  );
});
