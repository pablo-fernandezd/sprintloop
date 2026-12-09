// Reviewer-written acceptance tests for S-030 (ADR 0008). Locked once committed.
//
// AC2: "After every run, the runner removes the container before any host step starts." When
// `docker rm --force` fails, the container may still run, so no host step of that story (the
// boundary commit, the records) and no later story may start. Kills the mutant that ignores a
// failed removal. No test needs Docker: a stub `docker` first on PATH runs the container's command
// on this host, and its `rm` fails while STUB_RM_FAIL is set. Run as root, spl runs as uid 1001.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const ID = `sha256:${"c3".repeat(32)}`;
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
// As root, the folders spl writes are open to uid 1001 rather than given to it, so that a root
// without CAP_DAC_OVERRIDE still reads what spl left; uid 1001 removes its own files at the end.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s030-strict-")));
if (ROOT) chmodSync(scratch, 0o777);
afterAll(() => {
  if (ROOT) {
    const clean = 'chmod -R u+rwX "$1" 2>/dev/null; rm -rf "$1"/*';
    spawnSync(AS_1001[0] as string, [...AS_1001.slice(1), "sh", "-c", clean, "sh", scratch]);
  }
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const BIN = join(scratch, "bin");
const IMAGE_BIN = join(scratch, "image-bin");
const STATE = join(scratch, "state");
const HOME = join(scratch, "home");
const TMP = join(scratch, "tmp");
for (const d of [BIN, IMAGE_BIN, STATE, HOME, TMP]) {
  mkdirSync(d);
  if (ROOT) chmodSync(d, 0o777);
}
const DOCKER_LOG = join(scratch, "docker.jsonl");
const STARTS = join(scratch, "starts.txt");

// The stub docker: the options end at the image ID; `-e`, `--workdir` and `--name` are read.
writeFileSync(
  join(BIN, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const ID = ${JSON.stringify(ID)};
const log = (o) => appendFileSync(${JSON.stringify(DOCKER_LOG)}, JSON.stringify({ argv, ...o }) + "\\n");
const state = (name) => join(${JSON.stringify(STATE)}, name + ".json");
if (argv[0] === "image") { log({}); console.log(ID); process.exit(0); }
if (argv[0] === "kill" || argv[0] === "rm") {
  const name = argv.at(-1);
  const fail = argv[0] === "rm" && process.env.STUB_RM_FAIL === "1" && /S-\\d+$/.test(name);
  log({ name, fail });
  if (fail) { console.error("Error response from daemon: removal failed"); process.exit(1); }
  if (existsSync(state(name))) {
    try { process.kill(-JSON.parse(readFileSync(state(name), "utf8")).pid, "SIGKILL"); } catch {}
  }
  process.exit(0);
}
if (argv[0] === "run") {
  const at = argv.indexOf(ID);
  const opts = argv.slice(1, at);
  const command = argv.slice(at + 1);
  const env = { PATH: ${JSON.stringify(`${IMAGE_BIN}:/usr/bin:/bin`)} };
  if (process.env.STUB_SLEEP) env.STUB_SLEEP = "1";
  let name = "", cwd = "/";
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] === "-e") {
      const e = opts[++i];
      const eq = e.indexOf("=");
      if (eq > 0) env[e.slice(0, eq)] = e.slice(eq + 1);
      else if (process.env[e] !== undefined) env[e] = process.env[e];
    } else if (opts[i] === "--workdir") cwd = opts[++i];
    else if (opts[i] === "--name") name = opts[++i];
  }
  // S-038's proxy: in place of a file that only the image holds, it listens at once and runs until killed.
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...args] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], detached: true });
  writeFileSync(state(name), JSON.stringify({ pid: child.pid }));
  log({ name });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
// The stub image: `claude --version`, `spl --version`, and a run that logs its story.
writeFileSync(
  join(IMAGE_BIN, "claude"),
  `#!${process.execPath}
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
appendFileSync(${JSON.stringify(STARTS)}, story + "\\n");
if (process.env.STUB_SLEEP) await new Promise((r) => setTimeout(r, 60_000));
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
);
writeFileSync(join(IMAGE_BIN, "spl"), "#!/bin/sh\necho 7.7.7\n");
for (const f of [join(BIN, "docker"), join(IMAGE_BIN, "claude"), join(IMAGE_BIN, "spl")])
  chmodSync(f, 0o755);

type Run = { code: number | null; out: string };
function spl(args: string[], env: Record<string, string> = {}): Run {
  const command = ROOT ? [...AS_1001] : [];
  command.push(process.execPath, CLI, ...args);
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: {
      ...process.env,
      ...GIT_ENV,
      HOME,
      // S-038: run --container needs a key, and refuses a base URL of the runner's.
      ANTHROPIC_API_KEY: "sk-ant-fake-s030-strict-key",
      ANTHROPIC_BASE_URL: undefined,
      TMPDIR: TMP,
      SPL_BENCH_MODEL: "model-a",
      PATH: `${BIN}:${process.env.PATH}`,
      ...env,
    },
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepared(): string {
  const dir = join(scratch, `replica-${outs++}`);
  const r = spl([
    ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1"],
    ...["--out", dir, "--repo", BUNDLE, "--container", "bench:strict"],
  ]);
  expect(r.code, r.out).toBe(0);
  return dir;
}

const starts = () => (existsSync(STARTS) ? readFileSync(STARTS, "utf8").split("\n") : []);
const calls = () =>
  readFileSync(DOCKER_LOG, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { argv: string[]; name?: string; fail?: boolean });

function expectNoHostStep(dir: string, r: Run) {
  expect(r.code, r.out).not.toBe(0);
  const failed = calls().filter((c) => c.argv[0] === "rm" && c.fail);
  expect(failed.map((c) => c.name)).toHaveLength(1);
  expect(failed[0]?.name).toMatch(/S-001$/);
  // No boundary commit, no record of the story, no later story.
  const ref = spawnSync(
    "git",
    [
      ...["-c", "safe.directory=*", "--git-dir", join(dir, "harness.git")],
      ...["rev-parse", "--verify", "-q", "refs/bench/boundary/S-001"],
    ],
    { encoding: "utf8", env: { ...process.env, ...GIT_ENV } },
  );
  expect(ref.status).not.toBe(0);
  for (const name of ["result.json", "manifest.json", "transcripts"])
    expect(existsSync(join(dir, "runs", "S-001", name)), name).toBe(false);
  expect(starts().filter((s) => s !== "")).toEqual(["S-001"]);
}

describe("S-030 AC2 (strict): a container that cannot be removed stops the run before any host step", () => {
  it(
    "after a run that ends by itself",
    () => {
      const dir = prepared();
      rmSync(STARTS, { force: true });
      rmSync(DOCKER_LOG, { force: true });
      const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:strict"], {
        STUB_RM_FAIL: "1",
      });
      expectNoHostStep(dir, r);
    },
    LONG,
  );

  it(
    "after a run that times out",
    () => {
      const dir = prepared();
      rmSync(STARTS, { force: true });
      rmSync(DOCKER_LOG, { force: true });
      const r = spl(
        [
          ...["bench", "run", dir, "--benchmark", BENCH],
          ...["--container", "bench:strict", "--timeout", "2"],
        ],
        { STUB_RM_FAIL: "1", STUB_SLEEP: "1" },
      );
      expectNoHostStep(dir, r);
      expect(calls().some((c) => c.argv[0] === "kill")).toBe(true);
    },
    LONG,
  );
});
