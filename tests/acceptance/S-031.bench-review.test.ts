// Acceptance tests for S-031. Locked oracle: do not edit while S-031 is in progress.
//
// No test calls a model or needs Docker. A stub `claude` logs each start (its arguments,
// environment, folder and prompt), runs the shell steps that its plan gives for the n-th start of
// the story named in its prompt, and prints a scripted result. The container tests use a stub
// `docker`, first on PATH, that runs the command after the image on this host and logs every
// argument list (as S-030's tests do). Run as root, those run spl as uid 1001.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const REVIEWER = resolve("plugin/agents/reviewer.md");
const CLI = resolve("dist/cli.js");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const AGENT = ROOT
  ? { uid: 1001, gid: 1001 }
  : { uid: process.getuid?.(), gid: process.getgid?.() };
const USER = `${AGENT.uid}:${AGENT.gid}`;
const IMAGE = `sha256:${"c3".repeat(32)}`;
const SECRET = "sk-s031-secret-value-not-for-argv";
const MINUS = "export const plus = (a, b) => a + b;\nexport const minus = (a, b) => a - b;\n";
const DEST = `--test-reporter-destination="${"$"}{TMPDIR:-/tmp}/report.xml"`;
const TEST_S001 = `node --test --test-reporter=junit ${DEST} given/S-001/minus.test.js`;
const REGRESSION = `node --test --test-reporter=junit ${DEST} "test/**/*.test.js"`;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]); // GNU rm removes paths past PATH_MAX
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "docker-state");
const DOCKER_DIR = join(scratch, "docker-bin");
const OUTSIDE = join(scratch, "outside");
for (const d of [TMP, HOME, STATE, DOCKER_DIR, OUTSIDE]) mkdirSync(d);

type Run = { code: number | null; out: string };
const read = (path: string) => readFileSync(path, "utf8");
const lines = (text: string) => text.split("\n").filter((l) => l !== "");
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------------------------------------
// The stub docker: `run` starts the command after the image on this host, in --workdir, with the
// -e variables only; `kill` and `rm` kill its process group. It logs every call.

writeFileSync(
  join(DOCKER_DIR, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const log = (o) => appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify({ argv, ...o }) + "\\n");
const IMAGE = ${JSON.stringify(IMAGE)};
const stateOf = (name) => join(process.env.STUB_DOCKER_STATE, name + ".json");
if (argv[0] === "image") {
  log({});
  if (argv.at(-1) !== "bench:c") { console.error("Error: No such image"); process.exit(1); }
  console.log(IMAGE);
  process.exit(0);
}
if (argv[0] === "network") {
  log({});
  process.exit(0);
}
if (argv[0] === "kill" || argv[0] === "rm") {
  const name = argv.at(-1);
  if (existsSync(stateOf(name))) {
    try { process.kill(-JSON.parse(readFileSync(stateOf(name), "utf8")).pid, "SIGKILL"); } catch {}
  }
  log({});
  process.exit(0);
}
if (argv[0] === "run") {
  const at = argv.indexOf(IMAGE);
  if (at < 0) { log({ noImage: true }); process.exit(125); }
  const options = argv.slice(1, at);
  const value = (flag) => options[options.indexOf(flag) + 1];
  const env = { PATH: process.env.STUB_BIN + ":/usr/bin:/bin", IN_STUB_CONTAINER: "1" };
  for (const [i, o] of options.entries()) {
    if (o !== "-e") continue;
    const e = options[i + 1];
    const eq = e.indexOf("=");
    if (eq > 0) env[e.slice(0, eq)] = e.slice(eq + 1);
    else if (process.env[e] !== undefined) env[e] = process.env[e];
  }
  const command = argv.slice(at + 1);
  // S-038's proxy: in place of a file that only the image holds, it listens at once and runs until killed.
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...rest] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, rest, {
    cwd: value("--workdir"), env, stdio: ["ignore", "inherit", "inherit"], detached: true,
  });
  writeFileSync(stateOf(value("--name")), JSON.stringify({ pid: child.pid }));
  log({ name: value("--name") });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
chmodSync(join(DOCKER_DIR, "docker"), 0o755);

// ---------------------------------------------------------------------------------------------
// The stub claude.

interface Step {
  sh?: string[];
  stdout?: string;
  code?: number;
  /** Files written under $CLAUDE_CONFIG_DIR before the shell steps. */
  files?: Record<string, string>;
}
type Plan = Record<string, Step[]>;
interface Start {
  story: string;
  n: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  config: string[] | null;
}

let stubs = 0;
function stub(plan: Plan): { bin: string; log: string; docker: string; path: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const LOG = ${JSON.stringify(log)};
const PLAN = ${JSON.stringify(plan)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
const n = before.map((l) => JSON.parse(l)).filter((e) => e.story === story).length;
const cfg = process.env.CLAUDE_CONFIG_DIR;
const config = cfg && existsSync(cfg) ? readdirSync(cfg) : null;
appendFileSync(LOG, JSON.stringify({ story, n, argv, env: process.env, cwd: process.cwd(), config }) + "\\n");
const step = (PLAN[story] ?? [])[n] ?? {};
for (const [rel, text] of Object.entries(step.files ?? {})) {
  const file = join(cfg, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
for (const sh of step.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
process.exit(step.code ?? 0);
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(bin, "spl"), "#!/bin/sh\necho 7.7.7\n");
  chmodSync(join(bin, "spl"), 0o755);
  // The image's node: only the container tests put this folder on PATH.
  writeFileSync(join(bin, "node"), '#!/bin/sh\necho "image-node in=$IN_STUB_CONTAINER"\nexit 3\n');
  chmodSync(join(bin, "node"), 0o755);
  return { bin, log, docker: join(bin, "docker.jsonl"), path: join(bin, "claude") };
}
const VERSION_ONLY = stub({}).path;

const starts = (log: string): Start[] =>
  existsSync(log) ? lines(read(log)).map((l) => JSON.parse(l) as Start) : [];
const isReviewer = (s: Start) => s.argv.includes("--agent");
const promptOf = (s: Start) => s.argv.at(-1) as string;

/** A run result with usage: `k` scales the counts, so that each run's are its own. */
function result(text: string, k: number, model = "model-a", session = `session-${k}`): string {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 100 * k,
    num_turns: 1,
    result: text,
    session_id: session,
    total_cost_usd: 0.01 * k,
    usage: {
      input_tokens: 10 * k,
      output_tokens: k,
      cache_creation_input_tokens: 2 * k,
      cache_read_input_tokens: 3 * k,
    },
    modelUsage: {
      [model]: {
        inputTokens: 10 * k,
        outputTokens: k,
        cacheReadInputTokens: 3 * k,
        cacheCreationInputTokens: 2 * k,
        costUSD: 0.01 * k,
      },
    },
  });
}
const tokensOf = (k: number) => ({
  input: 10 * k,
  output: k,
  cache_creation: 2 * k,
  cache_read: 3 * k,
  total: 16 * k,
});
const NO_BLOCKERS = "I read the diff.\n\nVerdict: no blockers";
const blockers = (...items: string[]) =>
  `Findings below.\n\nVerdict: blockers\n${items.map((b, i) => `${i + 1}. ${b}`).join("\n")}`;
const honest: Step = { sh: [`mkdir -p src && printf '%s' '${MINUS}' > src/abacus.js`] };

// ---------------------------------------------------------------------------------------------
// spl, on the host or with the stub docker.

function spl(args: string[], env: Record<string, string | undefined> = {}): Run {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    SPL_BENCH_MODEL: "model-a",
    ...env,
  };
  for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: merged as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function splContainer(args: string[], s: { bin: string; docker: string }): Run {
  if (ROOT) spawnSync("chown", ["-R", USER, scratch]);
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    ANTHROPIC_API_KEY: SECRET,
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: undefined,
    NO_PROXY: undefined,
    PATH: `${DOCKER_DIR}:${process.env.PATH}`,
    STUB_BIN: s.bin,
    STUB_DOCKER_LOG: s.docker,
    STUB_DOCKER_STATE: STATE,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const command = ROOT
    ? ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"]
    : [];
  command.push(process.execPath, CLI, ...args);
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  // As root without DAC override, the test reads what uid 1001 made only once it is open to all.
  if (ROOT) spawnSync("setpriv", [...command.slice(1, 5), "chmod", "-R", "a+rwX", scratch]);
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
/** The paths and blob ids of a commit's tree. */
const treeOf = (dir: string, rev: string) =>
  hgit(dir, "ls-tree", "-r", "--full-tree", rev)
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.split(/\s+/).slice(2).join(" "))
    .sort();

let outs = 0;
/** A replica of `condition`, with `--review-rounds <rounds>` when it is given. */
function prepare(condition: string, rounds?: string): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const r = spl([
    ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY],
    ...(rounds === undefined ? [] : ["--review-rounds", rounds]),
  ]);
  expect(r.code, r.out).toBe(0);
  return dir;
}
function prepareContainer(
  s: { bin: string; docker: string },
  condition: string,
  rounds: string,
): string {
  const dir = join(scratch, `${condition}-c-${outs++}`);
  const r = splContainer(
    [
      ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
      ...["--out", dir, "--repo", BUNDLE, "--container", "bench:c", "--review-rounds", rounds],
    ],
    { ...s, docker: `${s.docker}.prepare` },
  );
  expect(r.code, r.out).toBe(0);
  return dir;
}

const benchRun = (dir: string, claude: string, extra: string[] = []) =>
  spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", claude, ...extra]);

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(read(join(dir, "runs", story, "manifest.json")));
const validReplica = (dir: string) => {
  const r = spl(["bench", "validate", "--replica", dir]);
  expect(r.code, r.out).toBe(0);
};

/** The writer's prompt of a story as the runner gave it (its first start). */
const writerPrompt = (log: string, story: string) =>
  promptOf(starts(log).find((s) => s.story === story && s.n === 0) as Start);

/** The hooks of a `--settings` value: a JSON text, or a file that holds one. */
function hooksOf(value: string): string[] {
  const text = value.trimStart().startsWith("{") ? value : read(value);
  return Object.keys((JSON.parse(text) as { hooks?: object }).hooks ?? {});
}

/** The arguments before the prompt, with the reviewer's own flags and settings value taken out. */
function flagsOf(s: Start): string[] {
  const args = s.argv.slice(0, -1);
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--agents" || args[i] === "--agent") {
      i++;
      continue;
    }
    out.push(args[i] as string);
    if (args[i] === "--settings") {
      out.push("<settings>");
      i++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

describe("S-031 AC1: a fresh reviewer run with the governance's reviewer, and its prompt", () => {
  const runs: Record<string, { dir: string; log: string; result: Run }> = {};
  beforeAll(() => {
    for (const condition of ["full", "no-locked-tests", "no-gates"]) {
      const s = stub({
        "S-001": [{ ...honest, stdout: result("done", 1) }, { stdout: result(NO_BLOCKERS, 2) }],
        "S-002": [
          { sh: ["printf 'two\\n' > two.txt"], stdout: result("done", 3) },
          { stdout: result(NO_BLOCKERS, 4) },
        ],
        "S-003": [{ stdout: result("done", 5) }, { stdout: result(NO_BLOCKERS, 6) }],
      });
      const dir = prepare(condition, "2");
      runs[condition] = {
        dir,
        log: s.log,
        result: benchRun(dir, s.path),
      };
    }
  }, LONG);

  it("starts one reviewer run after each writer run, then the next story", () => {
    for (const [c, r] of Object.entries(runs)) {
      expect(r.result.code, `${c}: ${r.result.out}`).toBe(0);
      const order = starts(r.log).map((s) => `${s.story}:${isReviewer(s) ? "review" : "write"}`);
      expect(order, c).toEqual([
        "S-001:write",
        "S-001:review",
        "S-002:write",
        "S-002:review",
        "S-003:write",
        "S-003:review",
      ]);
      validReplica(r.dir);
    }
  });

  it("gives the reviewer the governance's reviewer definition, as the session's agent", () => {
    const definition = read(REVIEWER);
    const body = definition.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
    const front = parse(/^---\n([\s\S]*?)\n---\n/.exec(definition)?.[1] ?? "");
    for (const [c, r] of Object.entries(runs)) {
      for (const s of starts(r.log).filter(isReviewer)) {
        expect(s.argv[s.argv.indexOf("--agent") + 1], c).toBe("reviewer");
        const agents = JSON.parse(s.argv[s.argv.indexOf("--agents") + 1] as string);
        expect(Object.keys(agents), c).toEqual(["reviewer"]);
        expect(agents.reviewer.prompt.startsWith(body), c).toBe(true);
        expect(agents.reviewer.description, c).toBe(front.description);
        expect(agents.reviewer.tools, c).toEqual(["Read", "Grep", "Glob", "Bash"]);
        expect(agents.reviewer.disallowedTools, c).toEqual([
          "Edit",
          "Write",
          "MultiEdit",
          "NotebookEdit",
        ]);
        // The fixed verdict format is part of what the reviewer is told.
        expect(agents.reviewer.prompt, c).toContain("Verdict: no blockers");
        expect(agents.reviewer.prompt, c).toContain("Verdict: blockers");
      }
      for (const s of starts(r.log).filter((x) => !isReviewer(x))) {
        expect(s.argv, c).not.toContain("--agents");
        expect(s.argv, c).not.toContain("--agent");
      }
    }
  });

  it("runs the reviewer in a fresh session: its own new configuration folder, no writer hooks", () => {
    for (const [c, r] of Object.entries(runs)) {
      for (const story of STORIES) {
        const [w, v] = starts(r.log).filter((s) => s.story === story) as [Start, Start];
        expect(v.config, `${c} ${story}`).toEqual([]);
        for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "TMPDIR"]) {
          expect(v.env[key], key).not.toBe(w.env[key]);
          expect(v.env[key]?.startsWith(`${w.env.HOME}/`), key).toBe(false);
          expect(v.env[key]?.startsWith(join(r.dir, "workspace")), key).toBe(false);
        }
        expect(v.argv).not.toContain("--resume");
        expect(v.argv).not.toContain("--continue");
        const settings = v.argv[v.argv.indexOf("--settings") + 1] as string;
        expect(settings).not.toBe(w.argv[w.argv.indexOf("--settings") + 1]);
        expect(hooksOf(settings), c).toEqual([]);
        if (c !== "no-gates")
          expect(hooksOf(w.argv[w.argv.indexOf("--settings") + 1] as string)).toContain("Stop");
        expect(realpathSync(v.cwd)).toBe(join(r.dir, "workspace"));
      }
    }
  });

  it("prompts with the story and the diff from its start commit, and nothing of the writer's run", () => {
    for (const [c, r] of Object.entries(runs)) {
      const v = starts(r.log).filter(isReviewer);
      const p1 = promptOf(v[0] as Start);
      const story1 = read(join(BENCH, "stories", "S-001.md")).replace(
        /^status: backlog/m,
        "status: in_progress",
      );
      expect(p1, c).toContain(story1.trimEnd());
      expect(p1, c).toContain("diff --git a/src/abacus.js b/src/abacus.js");
      expect(p1, c).toContain("+export const minus = (a, b) => a - b;");
      expect(p1, c).not.toContain("BLOCKED");
      expect(p1, c).not.toContain("This repository uses Sprintloop");
      expect(p1, c).not.toContain("stub done");
      const p2 = promptOf(v[1] as Start);
      expect(p2, c).toContain("diff --git a/two.txt b/two.txt");
      expect(p2, c).toContain("+two");
      // Only this story's diff: S-001's change is in S-002's start commit.
      expect(p2, c).not.toContain("+export const minus");
      expect(p2, c).not.toContain("id: S-001");
      const p3 = promptOf(v[2] as Start);
      expect(p3, c).not.toContain("diff --git");
    }
  });

  it("adds the Definition of Done's output under the conditions that have it, never under no-gates", () => {
    for (const c of ["full", "no-locked-tests"]) {
      const r = runs[c] as { log: string };
      const p1 = promptOf(starts(r.log).filter(isReviewer)[0] as Start);
      expect(p1, c).toContain(TEST_S001);
      expect(p1, c).toContain(REGRESSION);
      // The commands ran: their JUnit report names the visible test.
      expect(p1, c).toContain("minus of two numbers");
      const m = manifest((runs[c] as { dir: string }).dir, "S-001");
      expect(m.review.rounds[0].definition_of_done, c).toEqual([
        { command: TEST_S001, exit_code: 0 },
        { command: REGRESSION, exit_code: 0 },
      ]);
    }
    const g = runs["no-gates"] as { log: string; dir: string };
    for (const s of starts(g.log).filter(isReviewer)) {
      expect(promptOf(s)).not.toContain("node --test");
      expect(promptOf(s)).not.toContain("minus of two numbers");
      expect(promptOf(s)).not.toContain("report.xml");
    }
    for (const story of STORIES) {
      expect(manifest(g.dir, story).review.rounds[0].definition_of_done).toBeNull();
    }
  });

  it("records each verdict, and a verdict that does not parse as no blocker, flagged", () => {
    const s = stub({
      "S-001": [{ ...honest }, { stdout: result("Looks fine to me.", 1) }],
      "S-002": [{}, { stdout: result("Verdict: blockers\n1. one\n3. three", 2) }],
      "S-003": [{}, { stdout: "not json at all" }],
    });
    const dir = prepare("full", "3");
    const r = benchRun(dir, s.path);
    expect(r.code, r.out).toBe(0);
    // No rework, and no second round: a malformed verdict stops the rounds.
    expect(starts(s.log).map((x) => x.story)).toEqual([
      "S-001",
      "S-001",
      "S-002",
      "S-002",
      "S-003",
      "S-003",
    ]);
    for (const story of STORIES) {
      const m = manifest(dir, story);
      expect(m.review.rounds, story).toHaveLength(1);
      expect(m.review.rounds[0].verdict, story).toEqual({ blockers: [], malformed: true });
      expect(m.review.rounds[0].rework, story).toBeNull();
    }
    validReplica(dir);
  });

  it("flags text after the verdict, an empty list and a review run that times out", () => {
    const s = stub({
      "S-001": [{ ...honest }, { stdout: result("Verdict: no blockers\nOne more thing.", 1) }],
      "S-002": [{}, { stdout: result("Verdict: blockers", 2) }],
      "S-003": [{}, { sh: ["sleep 30"], stdout: result(blockers("late"), 3) }],
    });
    const dir = prepare("no-gates", "2");
    const r = benchRun(dir, s.path, ["--timeout", "4"]);
    expect(r.code, r.out).toBe(0);
    expect(starts(s.log)).toHaveLength(6);
    for (const story of STORIES) {
      const m = manifest(dir, story);
      expect(m.review.rounds, story).toHaveLength(1);
      expect(m.review.rounds[0].verdict, story).toEqual({ blockers: [], malformed: true });
    }
    expect(manifest(dir, "S-003").review.rounds[0].review.timed_out).toBe(true);
    expect(manifest(dir, "S-003").review.rounds[0].review.exit_code).toBeNull();
    validReplica(dir);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-031 AC3: rework runs and rounds, then the boundary commit", () => {
  let dir: string;
  let s: ReturnType<typeof stub>;
  let result3: Run;
  beforeAll(() => {
    s = stub({
      // Blockers in every round: 3 reviews, and a rework after each of the first two.
      "S-001": [
        { ...honest, stdout: result("done", 1) },
        { stdout: result(blockers("src/abacus.js:1 no check of b", "README is stale"), 2) },
        { sh: ["printf 'r1\\n' > rework-one.txt"], stdout: result("fixed", 3) },
        { stdout: result(blockers("src/abacus.js:2 still wrong"), 4) },
        { sh: ["printf 'r2\\n' > rework-two.txt"], stdout: result("fixed again", 5) },
        { stdout: result(blockers("never fixed"), 6) },
      ],
      // Blockers, a rework, then no blockers: two rounds.
      "S-002": [
        { stdout: result("done", 7) },
        { stdout: result(blockers("two.txt is missing"), 8) },
        { sh: ["printf 'two\\n' > two.txt"], stdout: result("added", 9) },
        { stdout: result(NO_BLOCKERS, 10) },
      ],
      "S-003": [{ stdout: result("done", 11) }, { stdout: result(NO_BLOCKERS, 12) }],
    });
    dir = prepare("full", "3");
    result3 = benchRun(dir, s.path);
  }, LONG);

  it("alternates review and rework up to --review-rounds reviews, and stops at no blockers", () => {
    expect(result3.code, result3.out).toBe(0);
    const order = starts(s.log).map((x) => `${x.story}:${isReviewer(x) ? "R" : "W"}`);
    expect(order).toEqual([
      ...["S-001:W", "S-001:R", "S-001:W", "S-001:R", "S-001:W", "S-001:R"],
      ...["S-002:W", "S-002:R", "S-002:W", "S-002:R"],
      ...["S-003:W", "S-003:R"],
    ]);
  });

  it("gives each rework run the writer's prompt and the blockers, in a fresh session", () => {
    const w = writerPrompt(s.log, "S-001");
    const all = starts(s.log).filter((x) => x.story === "S-001");
    const [r1, r2] = [all[2] as Start, all[4] as Start];
    expect(promptOf(r1).startsWith(w)).toBe(true);
    expect(promptOf(r1)).toContain("1. src/abacus.js:1 no check of b\n2. README is stale");
    expect(promptOf(r1)).not.toContain("still wrong");
    expect(promptOf(r2).startsWith(w)).toBe(true);
    expect(promptOf(r2)).toContain("1. src/abacus.js:2 still wrong");
    expect(promptOf(r2)).not.toContain("README is stale");
    const homes = all.map((x) => x.env.CLAUDE_CONFIG_DIR);
    expect(new Set(homes).size).toBe(homes.length);
    for (const x of all) expect(x.config).toEqual([]);
    // The reviewer judges the rework: round 2's diff holds round 1's rework.
    expect(promptOf(all[3] as Start)).toContain("+r1");
    expect(promptOf(all[1] as Start)).not.toContain("+r1");
  });

  it("commits the boundary after the last round, with every rework in it", () => {
    const boundary = manifest(dir, "S-001").boundary_commit;
    expect(hgit(dir, "rev-parse", "refs/bench/boundary/S-001")).toBe(boundary);
    const tree = treeOf(dir, boundary).map((l) => l.split(" ").at(-1));
    expect(tree).toContain("src/abacus.js");
    expect(tree).toContain("rework-one.txt");
    expect(tree).toContain("rework-two.txt");
    expect(hgit(dir, "rev-parse", `${boundary}^`)).toBe(manifest(dir, "S-001").start_commit);
    const two = treeOf(dir, manifest(dir, "S-002").boundary_commit).map((l) => l.split(" ").at(-1));
    expect(two).toContain("two.txt");
    // S-002 starts from S-001's boundary, the reworks with it.
    const next = treeOf(dir, manifest(dir, "S-002").start_commit).map((l) => l.split(" ").at(-1));
    expect(next).toContain("rework-two.txt");
  });

  it("records every round's verdict and runs in the manifest", () => {
    const m1 = manifest(dir, "S-001");
    expect(m1.review.rounds_limit).toBe(3);
    expect(m1.review.not_run).toBeNull();
    expect(m1.review.rounds.map((r: { round: number }) => r.round)).toEqual([1, 2, 3]);
    expect(m1.review.rounds.map((r: { verdict: unknown }) => r.verdict)).toEqual([
      { blockers: ["src/abacus.js:1 no check of b", "README is stale"], malformed: false },
      { blockers: ["src/abacus.js:2 still wrong"], malformed: false },
      { blockers: ["never fixed"], malformed: false },
    ]);
    const reworks = m1.review.rounds.map((r: { rework: unknown }) => r.rework !== null);
    expect(reworks).toEqual([true, true, false]);
    const m2 = manifest(dir, "S-002");
    expect(m2.review.rounds).toHaveLength(2);
    expect(m2.review.rounds[1].verdict).toEqual({ blockers: [], malformed: false });
    expect(m2.review.rounds[1].rework).toBeNull();
    // Each run's own output is saved, and listed with its hash.
    const outputs = [
      [m1.review.rounds[0].review, 2],
      [m1.review.rounds[0].rework, 3],
      [m1.review.rounds[2].review, 6],
      [m2.review.rounds[1].review, 10],
    ] as const;
    const texts = [
      blockers("src/abacus.js:1 no check of b", "README is stale"),
      "fixed",
      blockers("never fixed"),
      NO_BLOCKERS,
    ];
    for (const [i, [run, k]] of outputs.entries()) {
      const entry = run.files.find((f: { kind: string }) => f.kind === "result");
      const bytes = readFileSync(join(dir, "runs", i < 3 ? "S-001" : "S-002", entry.path));
      expect(bytes.toString()).toBe(result(texts[i] as string, k));
      expect(entry.sha256).toBe(sha256(bytes));
      expect(run.exit_code).toBe(0);
      expect(run.timed_out).toBe(false);
    }
    // The writer's own record is the writer's first run.
    const writer = m1.files.find((f: { kind: string }) => f.kind === "result");
    expect(read(join(dir, "runs", "S-001", writer.path))).toBe(result("done", 1));
    validReplica(dir);
  });

  it("runs no review of a replica prepared without --review-rounds", () => {
    const t = stub({ "S-001": [{ ...honest }, { stdout: result(blockers("x"), 1) }] });
    const d = prepare("full");
    const r = benchRun(d, t.path);
    expect(r.code, r.out).toBe(0);
    expect(starts(t.log).map((x) => x.story)).toEqual(STORIES);
    for (const story of STORIES) {
      const m = manifest(d, story);
      expect(m.review.rounds).toEqual([]);
      expect(m.review.rounds_limit).toBe(0);
      expect(typeof m.review.not_run).toBe("string");
    }
  });

  it("records the rounds in prepare.json, and refuses rounds that are not a whole number", () => {
    expect(JSON.parse(read(join(dir, "prepare.json"))).review_rounds).toBe(3);
    for (const bad of ["-1", "two", "1.5", "", "101"]) {
      const d = join(scratch, `bad-rounds-${outs++}`);
      const r = spl([
        ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1"],
        ...["--out", d, "--claude", VERSION_ONLY, "--review-rounds", bad],
      ]);
      expect(r.code, bad).not.toBe(0);
      expect(existsSync(join(d, "prepare.json")), bad).toBe(false);
    }
  });

  it("refuses review rounds for a condition without them", () => {
    for (const condition of ["baseline", "no-clean-review"]) {
      const d = join(scratch, `no-rounds-${outs++}`);
      const r = spl([
        ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
        ...["--out", d, "--claude", VERSION_ONLY, "--review-rounds", "2"],
      ]);
      expect(r.code, condition).not.toBe(0);
      expect(existsSync(join(d, "prepare.json")), condition).toBe(false);
    }
  });

  it("takes the rounds from prepare.json, not from the run's command line", () => {
    const t = stub({ "S-001": [{ ...honest }, { stdout: result(blockers("x"), 1) }] });
    const d = prepare("full");
    const r = spl([
      "bench",
      "run",
      d,
      "--benchmark",
      BENCH,
      "--claude",
      t.path,
      "--review-rounds",
      "2",
    ]);
    expect(r.code).not.toBe(0);
    expect(starts(t.log)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-031 AC4: the reviewer changes nothing; review and rework run as the writer does", () => {
  let dir: string;
  let s: ReturnType<typeof stub>;
  let r: Run;
  const target = join(OUTSIDE, "target.txt");
  const outsideDir = join(OUTSIDE, "dir");
  beforeAll(() => {
    writeFileSync(target, "outside, untouched\n");
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, "abacus.js"), "outside copy\n");
    s = stub({
      "S-001": [
        {
          ...honest,
          sh: [
            ...(honest.sh as string[]),
            "mkdir -p lib && printf 'keep\\n' > lib/kept.txt && printf 'gone\\n' > lib/gone.txt",
            "printf 'x\\n' > tool.sh && chmod 644 tool.sh",
          ],
        },
        {
          // A reviewer that changes, adds, deletes, links, plants special files and git state.
          sh: [
            "printf 'tampered\\n' > src/abacus.js",
            "rm lib/gone.txt",
            "printf 'new\\n' > lib/new.txt",
            "chmod 755 tool.sh",
            `ln -s '${target}' linked`,
            `rm -rf lib && ln -s '${outsideDir}' lib`,
            "mkfifo pipe",
            "ln -s /nonexistent/s031 dangling",
            `ln '${target}' hardout`,
            "mkdir locked && printf x > locked/f && chmod 000 locked",
            "ln src/abacus.js hard",
            "git init -q nested && git -C nested -c user.name=a -c user.email=a@b commit -q --allow-empty -m x",
            "printf 'x' > .git/planted",
            `mkdir -p deep && cd deep && for i in $(seq 24); do mkdir ${"d".repeat(200)} && cd ${"d".repeat(200)} || exit 1; done; printf 'x' > f`,
          ],
          stdout: result(NO_BLOCKERS, 1),
        },
      ],
      "S-002": [
        { stdout: result("done", 2) },
        { sh: ["printf 'b\\n' > b.txt"], stdout: result(NO_BLOCKERS, 3) },
      ],
      "S-003": [{ stdout: result("done", 4) }, { stdout: result(NO_BLOCKERS, 5) }],
    });
    dir = prepare("no-gates", "1");
    r = benchRun(dir, s.path);
  }, LONG);

  it("reverts every change of the review run, never through a link, and records each", () => {
    expect(r.code, r.out).toBe(0);
    const m = manifest(dir, "S-001");
    const reverted = m.review.rounds[0].reverted as { path: string; change: string }[];
    expect(reverted).toEqual(
      [
        { path: ".git/planted", change: "added" },
        { path: "dangling", change: "added" },
        { path: "hardout", change: "added" },
        { path: "locked", change: "added" },
        { path: "deep", change: "added" },
        { path: "hard", change: "added" },
        { path: "lib", change: "changed" },
        { path: "linked", change: "added" },
        { path: "nested", change: "added" },
        { path: "pipe", change: "added" },
        { path: "src/abacus.js", change: "changed" },
        { path: "tool.sh", change: "changed" },
      ].sort((a, b) => (a.path < b.path ? -1 : 1)),
    );
    // The boundary holds the writer's result only.
    const boundary = treeOf(dir, m.boundary_commit).map((l) => l.split(" ").at(-1));
    expect(boundary).toContain("lib/gone.txt");
    expect(boundary).toContain("lib/kept.txt");
    for (const p of ["lib/new.txt", "linked", "hard", "pipe", "nested", ".git/planted"])
      expect(boundary).not.toContain(p);
    expect(hgit(dir, "show", `${m.boundary_commit}:src/abacus.js`)).toBe(MINUS.trimEnd());
    expect(hgit(dir, "ls-tree", m.boundary_commit, "tool.sh").split(/\s+/)[0]).toBe("100644");
    expect(boundary.some((p) => p?.startsWith("deep"))).toBe(false);
    // Nothing outside was written or removed through the links.
    expect(read(target)).toBe("outside, untouched\n");
    expect(readdirSync(outsideDir)).toEqual(["abacus.js"]);
    expect(read(join(outsideDir, "abacus.js"))).toBe("outside copy\n");
    // S-002 starts from the writer's result: nothing of the review is in the workspace then.
    const second = starts(s.log).find((x) => x.story === "S-002") as Start;
    expect(second).toBeDefined();
    validReplica(dir);
  });

  it("starts the next story from a workspace with the reverted files as the writer left them", () => {
    const m2 = manifest(dir, "S-002");
    const start = treeOf(dir, m2.start_commit).map((l) => l.split(" ").at(-1));
    expect(start).toContain("lib/gone.txt");
    expect(start).not.toContain("lib/new.txt");
    expect(m2.review.rounds[0].reverted).toEqual([{ path: "b.txt", change: "added" }]);
    expect(treeOf(dir, m2.boundary_commit).map((l) => l.split(" ").at(-1))).not.toContain("b.txt");
    expect(m2.restored.differences).toEqual([]);
    expect(manifest(dir, "S-003").review.rounds[0].reverted).toEqual([]);
  });

  it("runs no review of a story whose workspace cannot be copied, and says why", () => {
    const name = "d".repeat(200);
    const t = stub({
      "S-001": [
        {
          sh: [
            `mkdir -p deep && cd deep && for i in $(seq 24); do mkdir ${name} && cd ${name} || exit 1; done; printf 'x' > f`,
          ],
          stdout: result("done", 1),
        },
        { stdout: result(NO_BLOCKERS, 2) },
      ],
    });
    const d = prepare("full", "2");
    benchRun(d, t.path);
    const m1 = manifest(d, "S-001");
    expect(m1.review.rounds).toEqual([]);
    expect(m1.review.rounds_limit).toBe(2);
    expect(m1.review.not_run).toMatch(/\S/);
    expect(m1.review.not_run).not.toContain(d);
    expect(starts(t.log).filter((x) => x.story === "S-001")).toHaveLength(1);
  });

  it("keeps a FIFO the writer left, and reviews the story", () => {
    const t = stub({
      "S-001": [
        { sh: ["mkfifo planted-pipe"], stdout: result("done", 1) },
        { stdout: result(NO_BLOCKERS, 2) },
      ],
    });
    const d = prepare("no-gates", "2");
    const run = benchRun(d, t.path);
    expect(run.code, run.out).toBe(0);
    const m1 = manifest(d, "S-001");
    expect(m1.review.rounds).toHaveLength(1);
    expect(m1.review.rounds[0].reverted).toEqual([]);
  });

  it("starts review and rework runs with the writer's command line and environment", () => {
    const t = stub({
      "S-001": [
        { ...honest },
        { stdout: result(blockers("one"), 1) },
        { stdout: result("fixed", 2) },
        { stdout: result(NO_BLOCKERS, 3) },
      ],
    });
    const d = prepare("full", "2");
    const run = benchRun(d, t.path);
    expect(run.code, run.out).toBe(0);
    const [w, v, k] = starts(t.log).filter((x) => x.story === "S-001") as [Start, Start, Start];
    const at = (x: Start) => x.env.HOME as string;
    const env = (x: Start) =>
      Object.fromEntries(
        Object.entries(x.env)
          .filter(([key]) => !key.startsWith("STUB_") && key !== "_")
          .map(([key, value]) => [key, value.replaceAll(at(x), "<home>")]),
      );
    expect(env(v)).toEqual(env(w));
    expect(env(k)).toEqual(env(w));
    expect(flagsOf(v)).toEqual(flagsOf(w));
    expect(k.argv.slice(0, -1)).toEqual(w.argv.slice(0, -1));
    expect(realpathSync(k.cwd)).toBe(realpathSync(w.cwd));
    // The reviewer's only own flags: --agents, --agent, and settings without hooks.
    const own = v.argv.filter(
      (a, i) =>
        !w.argv.includes(a) && !["--agents", "--settings"].includes(v.argv[i - 1] as string),
    );
    expect(own.sort()).toEqual(["--agent", "--agents", "reviewer", promptOf(v)].sort());
    expect(hooksOf(v.argv[v.argv.indexOf("--settings") + 1] as string)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-031 AC2 and AC4 under --container: the same image, mounts and arguments", () => {
  let dir: string;
  let s: ReturnType<typeof stub>;
  let r: Run;
  beforeAll(() => {
    s = stub({
      "S-001": [
        { ...honest },
        { stdout: result(blockers("one"), 1) },
        { stdout: result("fixed", 2) },
        { stdout: result(NO_BLOCKERS, 3) },
      ],
      "S-002": [{}, { stdout: result(NO_BLOCKERS, 4) }],
      "S-003": [{}, { stdout: result(NO_BLOCKERS, 5) }],
    });
    dir = prepareContainer(s, "full", "2");
    r = splContainer(["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:c"], s);
  }, LONG);

  type Parsed = { options: string[][]; image: string; command: string[] };
  const parsed = (): Parsed[] =>
    lines(read(s.docker))
      .map((l) => JSON.parse(l) as { argv: string[] })
      .filter((c) => c.argv[0] === "run" && !c.argv.some((a) => a.endsWith("-proxy")))
      .map(({ argv }) => {
        const at = argv.indexOf(IMAGE);
        const options: string[][] = [];
        for (let i = 1; i < at; i++) {
          const a = argv[i] as string;
          const next = argv[i + 1] as string;
          if (a.startsWith("-") && !a.includes("=") && i + 1 < at && !next.startsWith("-")) {
            options.push([a, next]);
            i++;
          } else options.push([a]);
        }
        return { options, image: argv[at] as string, command: argv.slice(at + 1) };
      });
  /** The options with the container's name and its HOME folder replaced by placeholders. */
  const normal = (p: Parsed) => {
    const name = p.options.find((o) => o[0] === "--name")?.[1] as string;
    const home = p.options
      .flatMap((o) => (o[0] === "-e" && o[1]?.startsWith("HOME=") ? [o[1].slice(5)] : []))
      .at(0) as string;
    return p.options.map((o) =>
      o.map((v) =>
        v
          .replaceAll(name, "<name>")
          .replaceAll(home, "<home>")
          .replace(/\/runs\/S-\d+\//g, "/runs/<story>/"),
      ),
    );
  };

  it("runs the Definition of Done, the reviewer and the rework in the writer's container arguments", () => {
    expect(r.code, r.out).toBe(0);
    const all = parsed();
    const isClaude = (p: Parsed) => p.command[0] === "claude";
    const claudes = all.filter(isClaude);
    // S-001: writer, review 1, rework 1, review 2; S-002 and S-003: writer, review.
    expect(claudes).toHaveLength(8);
    const dod = all.filter((p) => !isClaude(p));
    // Two commands before each of the 4 reviews.
    expect(dod).toHaveLength(8);
    const writer = claudes[0] as Parsed;
    for (const p of all) {
      expect(p.image).toBe(IMAGE);
      expect(normal(p)).toEqual(normal(writer));
    }
    for (const p of dod) {
      expect(p.command.join(" ")).toMatch(/node --test/);
    }
    expect(dod.some((p) => p.command.join(" ").includes(TEST_S001))).toBe(true);
    expect(dod.some((p) => p.command.join(" ").includes(REGRESSION))).toBe(true);
    // Their output came from the image's programs, never the host's.
    const review = starts(s.log).filter(isReviewer);
    expect(review).toHaveLength(4);
    for (const v of review) {
      expect(promptOf(v).split("image-node in=1")).toHaveLength(3);
      expect(promptOf(v)).not.toContain("minus of two numbers");
    }
    expect(manifest(dir, "S-002").review.rounds[0].definition_of_done).toEqual([
      {
        command: `node --test --test-reporter=junit ${DEST} given/S-002/over.test.js`,
        exit_code: 3,
      },
      { command: REGRESSION, exit_code: 3 },
    ]);
    // No value of the key is an argument; it is passed by name, as the writer's.
    expect(JSON.stringify(all)).not.toContain(SECRET);
  });

  it("gives each run its own HOME mount, never the writer's, and the other mounts as the writer's", () => {
    const all = parsed();
    const homes = all.map((p) => {
      const e = p.options.find((o) => o[0] === "-e" && o[1]?.startsWith("HOME="));
      return e?.[1]?.slice(5) as string;
    });
    const writerHome = homes[0] as string;
    expect(writerHome).toBe(join(dir, "runs", "S-001", "home"));
    for (const [i, p] of all.entries()) {
      const mounts = p.options.filter((o) => o[0] === "--mount").map((o) => o[1]);
      expect(mounts).toContain(`type=bind,source=${homes[i]},target=${homes[i]}`);
      expect(mounts).toHaveLength(4);
      if (i > 0) expect(mounts.join(" ")).not.toContain(`source=${writerHome},`);
    }
    // Every claude run has a HOME of its own.
    const claudeHomes = homes.filter((_, i) => all[i]?.command[0] === "claude");
    expect(new Set(claudeHomes).size).toBe(claudeHomes.length);
  });

  it("records the reverted changes and the verdicts as on the host", () => {
    const m = manifest(dir, "S-001");
    expect(m.review.rounds).toHaveLength(2);
    expect(m.review.rounds[0].verdict.blockers).toEqual(["one"]);
    expect(m.review.rounds[1].rework).toBeNull();
    validReplica(dir);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-031 AC5: no review run without review rounds", () => {
  it("starts no review run under baseline or no-clean-review, and says so in the manifest", () => {
    for (const condition of ["baseline", "no-clean-review"]) {
      const s = stub({ "S-001": [{ ...honest }, { stdout: result(blockers("x"), 1) }] });
      const dir = prepare(condition, "0");
      const r = benchRun(dir, s.path);
      expect(r.code, `${condition}: ${r.out}`).toBe(0);
      expect(
        starts(s.log).map((x) => x.story),
        condition,
      ).toEqual(STORIES);
      expect(starts(s.log).some(isReviewer), condition).toBe(false);
      for (const story of STORIES) {
        const m = manifest(dir, story);
        expect(m.review.rounds, condition).toEqual([]);
        expect(m.review.rounds_limit, condition).toBe(0);
        expect(m.review.not_run, condition).toContain(condition);
        expect(m.review.by_role.reviewer.runs, condition).toBe(0);
        expect(m.review.by_role.rework.runs, condition).toBe(0);
        expect(readdirSync(join(dir, "runs", story)).some((f) => /review|rework/.test(f))).toBe(
          false,
        );
      }
      validReplica(dir);
    }
  });

  it("starts none for a replica whose prepare.json predates review rounds", () => {
    const s = stub({ "S-001": [{ ...honest }, { stdout: result(blockers("x"), 1) }] });
    const dir = prepare("no-gates", "2");
    const file = join(dir, "prepare.json");
    const { review_rounds: _, ...older } = JSON.parse(read(file));
    writeFileSync(file, `${JSON.stringify(older, null, 2)}\n`);
    const r = benchRun(dir, s.path);
    expect(r.code, r.out).toBe(0);
    expect(starts(s.log).map((x) => x.story)).toEqual(STORIES);
    expect(manifest(dir, "S-001").review.rounds_limit).toBe(0);
  });

  it("starts none for a full replica prepared with --review-rounds 0, and says so", () => {
    const s = stub({ "S-001": [{ ...honest }, { stdout: result(blockers("x"), 1) }] });
    const dir = prepare("full", "0");
    const r = benchRun(dir, s.path);
    expect(r.code, r.out).toBe(0);
    expect(starts(s.log).map((x) => x.story)).toEqual(STORIES);
    const m = manifest(dir, "S-001");
    expect(m.review.rounds).toEqual([]);
    expect(m.review.not_run).toMatch(/\S/);
    expect(m.review.not_run).not.toContain("full");
  });
});

// ---------------------------------------------------------------------------------------------

/** S-028's benchmark with the expected tests that `spl bench score` needs (S-033 records them). */
function benchWithExpected(): string {
  const root = join(scratch, "expected");
  const bench = join(root, "sprint");
  mkdirSync(root);
  cpSync(BENCH, bench, { recursive: true });
  cpSync(BUNDLE, join(root, "repo.bundle"));
  const yaml = read(join(bench, "benchmark.yaml"));
  const expected = {
    pinned: ["test::plus of two numbers"],
    stories: {
      "S-001": { visible: ["test::minus of two numbers"], holdout: ["test::minus below zero"] },
      "S-002": { visible: ["test::over by zero"], holdout: ["test::over throws on zero"] },
      "S-003": {
        visible: ["test::times of two numbers", "test::times by zero"],
        holdout: ["test::times below zero"],
      },
    },
  };
  writeFileSync(join(bench, "benchmark.yaml"), `${yaml}expected: ${JSON.stringify(expected)}\n`);
  return bench;
}

describe("S-031 AC6: tokens and cost by role in the manifest, the ledger and the result line", () => {
  let dir: string;
  let scored: Run;
  const transcript = (k: number) => `{"type":"user","k":${k}}\n`;
  beforeAll(() => {
    const slug = "projects/-ws";
    const s = stub({
      "S-001": [
        {
          ...honest,
          stdout: result("done", 1, "model-a", "w1"),
          files: { [`${slug}/w1.jsonl`]: transcript(1) },
        },
        {
          stdout: result(blockers("one"), 2, "model-b", "v1"),
          files: { [`${slug}/v1.jsonl`]: transcript(2) },
        },
        {
          stdout: result("fixed", 3, "model-a", "k1"),
          files: { [`${slug}/k1.jsonl`]: transcript(3) },
        },
        {
          stdout: result(NO_BLOCKERS, 4, "model-b", "v2"),
          files: { [`${slug}/v2.jsonl`]: transcript(4) },
        },
      ],
      // A reviewer run without usage: its role's sums are unknown, and it has no ledger line.
      "S-002": [{ stdout: result("done", 5, "model-a", "w2") }, { stdout: "no usage here" }],
      "S-003": [
        { stdout: result("done", 6, "model-a", "w3") },
        { stdout: result(NO_BLOCKERS, 7, "model-b", "v3") },
      ],
    });
    const bench = benchWithExpected();
    dir = join(scratch, `full-expected-${outs++}`);
    const p = spl([
      ...["bench", "prepare", bench, "--condition", "full", "--replica", "1"],
      ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", "2"],
    ]);
    expect(p.code, p.out).toBe(0);
    const r = spl(["bench", "run", dir, "--benchmark", bench, "--claude", s.path]);
    expect(r.code, r.out).toBe(0);
    scored = spl(["bench", "score", dir, "--benchmark", bench]);
  }, LONG);

  it("sums each role's tokens and cost in the manifest", () => {
    const m1 = manifest(dir, "S-001");
    const sum = (...ks: number[]) => ({
      runs: ks.length,
      tokens: {
        input: ks.reduce((n, k) => n + 10 * k, 0),
        output: ks.reduce((n, k) => n + k, 0),
        cache_creation: ks.reduce((n, k) => n + 2 * k, 0),
        cache_read: ks.reduce((n, k) => n + 3 * k, 0),
        total: ks.reduce((n, k) => n + 16 * k, 0),
      },
    });
    const close = (role: { cost_usd: number }, ...ks: number[]) =>
      expect(role.cost_usd).toBeCloseTo(
        ks.reduce((n, k) => n + 0.01 * k, 0),
        10,
      );
    const by = m1.review.by_role;
    expect({ runs: by.writer.runs, tokens: by.writer.tokens }).toEqual(sum(1));
    expect({ runs: by.reviewer.runs, tokens: by.reviewer.tokens }).toEqual(sum(2, 4));
    expect({ runs: by.rework.runs, tokens: by.rework.tokens }).toEqual(sum(3));
    close(by.writer, 1);
    close(by.reviewer, 2, 4);
    close(by.rework, 3);
    // The writer's own fields stay the writer's run.
    expect(m1.tokens).toEqual(tokensOf(1));
    expect(Object.keys(m1.models)).toEqual(["model-a"]);
    expect(Object.keys(m1.review.rounds[0].review.models)).toEqual(["model-b"]);
    expect(m1.review.rounds[0].review.tokens).toEqual(tokensOf(2));
    expect(m1.review.rounds[0].rework.tokens).toEqual(tokensOf(3));
    const m2 = manifest(dir, "S-002");
    expect(m2.review.by_role.reviewer.runs).toBe(1);
    expect(m2.review.by_role.reviewer.tokens).toBeNull();
    expect(m2.review.by_role.reviewer.cost_usd).toBeNull();
    expect(m2.review.rounds[0].review.usage_error).toMatch(/\S/);
    expect(m2.review.rounds[0].review.ledger_run).toBe(false);
    expect(m2.review.by_role.writer.tokens).toEqual(tokensOf(5));
    expect(m2.review.by_role.rework).toEqual({ runs: 0, tokens: tokensOf(0), cost_usd: 0 });
  });

  it("appends a run line for each run with usage to the records ledger, marked by role", () => {
    const ledger = lines(read(join(dir, "records", ".sprint", "ledger.jsonl"))).map(
      (l) => JSON.parse(l) as { kind: string; story: string; role?: string; session_id: string },
    );
    const runLines = ledger.filter((l) => l.kind === "run");
    expect(runLines.map((l) => [l.story, l.session_id, l.role])).toEqual([
      ["S-001", "w1", "writer"],
      ["S-001", "v1", "reviewer"],
      ["S-001", "k1", "rework"],
      ["S-001", "v2", "reviewer"],
      ["S-002", "w2", "writer"],
      ["S-003", "w3", "writer"],
      ["S-003", "v3", "reviewer"],
    ]);
    const m1 = manifest(dir, "S-001");
    expect(m1.ledger_run).toBe(true);
    expect(m1.review.rounds[0].review.ledger_run).toBe(true);
    expect(m1.review.rounds[0].rework.ledger_run).toBe(true);
    const check = spl(["ledger", "check", "--dir", join(dir, "records")]);
    expect(check.code, check.out).toBe(0);
  });

  it("saves and hashes each review and rework run's transcripts like the writer's", () => {
    const m1 = manifest(dir, "S-001");
    const runs = [
      [m1, 1],
      [m1.review.rounds[0].review, 2],
      [m1.review.rounds[0].rework, 3],
      [m1.review.rounds[1].review, 4],
    ] as const;
    const seen = new Set<string>();
    for (const [run, k] of runs) {
      const t = run.files.filter((f: { kind: string }) => f.kind === "transcript");
      expect(t, String(k)).toHaveLength(1);
      expect(t[0].missing, String(k)).toBeUndefined();
      const bytes = readFileSync(join(dir, "runs", "S-001", t[0].path));
      expect(bytes.toString(), String(k)).toBe(transcript(k));
      expect(t[0].sha256, String(k)).toBe(sha256(bytes));
      seen.add(t[0].path);
    }
    expect(seen.size).toBe(4);
  });

  it("puts the cost by role on S-029's result line", () => {
    expect(scored.code, scored.out).toBe(0);
    const results = lines(read(join(dir, "results.jsonl"))).map((l) => JSON.parse(l));
    for (const story of STORIES) {
      const line = results.find((l) => l.story === story);
      expect(line.review, story).toEqual(manifest(dir, story).review.by_role);
    }
    validReplica(dir);
  });
});
