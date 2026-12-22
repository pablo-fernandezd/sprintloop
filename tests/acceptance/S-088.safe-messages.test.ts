// Acceptance tests for S-088: every message of `spl` is shown in one safe form, and an error that
// no command handles ends in one line.
// Locked oracle: do not edit after the spec commit.
//
// Every test runs the built CLI (`dist/cli.js`) on projects, benchmarks and replicas in a temp
// folder. The list of commands comes from `createProgram()`. Hidden characters (Cc, Cf, U+2028 and
// U+2029) are written as escapes, never as themselves. As root, the CLI runs as uid 1001, since
// root reads a closed folder.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  lchownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const FIXTURES = resolve("tests/fixtures/locked");
const WJ = "\u2060";
const TIMEOUT = 180_000;

/** Text with every kind of character that a message must not show, and how a message shows it. */
const ODD = "a\u001b[1mb\n::c\u2028d\u202ee::f##[g\u200bh\u0085i";
const SHOWN = `a?[1mb?:${WJ}:c?d?e:${WJ}:f#${WJ}#[g?h?i`;
/** Text that a message shows as it is: joiners between two letters, an emoji without one. */
const PLAIN = "Zo\u00eb e\u0301 \u65e5\u672c \u0645\u06cc\u200c\u062e a\u200db \u{1f680} \u05e9";

// ---------------------------------------------------------------------------------------------
// Running the CLI
// ---------------------------------------------------------------------------------------------

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    openAll(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Opens every folder below `dir`, so that it can be removed. */
function openAll(dir: string): void {
  chmodSync(dir, 0o755);
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isDirectory()) openAll(join(dir, entry.name));
}

/** A new folder called `name` in a temp folder of its own. */
function temp(name = "p"): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s088-")));
  dirs.push(base);
  const dir = join(base, name);
  mkdirSync(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const ROOT = process.getuid?.() === 0;
/** Gives `path` and what it holds to the user that the CLI runs as. */
function giveAway(path: string, isFolder = true): void {
  lchownSync(path, 1001, 1001);
  for (const entry of isFolder ? readdirSync(path, { withFileTypes: true }) : [])
    giveAway(join(path, entry.name), entry.isDirectory());
}

const ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  NO_COLOR: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
  GITHUB_TOKEN: "stubTokenForTheLocalServer01",
  GITHUB_API_URL: "http://127.0.0.1:9",
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}
interface Options {
  input?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

function start(file: string, args: string[], { input = "", cwd, env }: Options = {}): Promise<Run> {
  if (ROOT) for (const dir of dirs) giveAway(dir);
  const home = dirs[0] ?? temp();
  return new Promise((done, fail) => {
    const child = spawn(file, args, {
      cwd: cwd ?? home,
      env: { ...ENV, HOME: home, TMPDIR: home, ...env },
      ...(ROOT ? { uid: 1001, gid: 1001 } : {}),
    });
    const run: Run = { status: null, stdout: "", stderr: "" };
    child.stdout.setEncoding("utf8").on("data", (c) => {
      run.stdout += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c) => {
      run.stderr += c;
    });
    child.stdin.on("error", () => {}); // a command that does not read it
    child.stdin.end(input);
    child.on("error", fail);
    child.on("close", (status) => done({ ...run, status }));
  });
}
const spl = (args: string[], options?: Options) => start(process.execPath, [CLI, ...args], options);

/** Git in a repository that another user may own, since the CLI's temp folders are given away. */
function git(cwd: string, ...args: string[]): string {
  const safeDirectory = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: "*",
  };
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...ENV, ...safeDirectory } });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout;
}

/** Commits `dir` on main, then S-001's spec commit and `files` on its branch. */
function storyBranch(dir: string, files: Record<string, string>): void {
  const commit = (message: string) => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
  };
  git(dir, "init", "-q", "-b", "main");
  commit("base");
  git(dir, "checkout", "-q", "-b", "s-001-one");
  write(dir, { "tests/acceptance/S-001.one.test.ts": "1\n" });
  commit("test(S-001): one");
  write(dir, { ...files, ".sprint/stories/S-001.md": story("in_progress") });
  commit("feat(S-001): one");
}

// ---------------------------------------------------------------------------------------------
// What an output may hold
// ---------------------------------------------------------------------------------------------

/** The lines of a stream, which ends with a line feed when it holds anything. */
function linesOf(text: string): string[] {
  if (text === "") return [];
  expect(text.endsWith("\n"), JSON.stringify(text)).toBe(true);
  return text.slice(0, -1).split("\n");
}

const TRACE = /^\s+at .*[:(]|node:internal|^Node\.js v/m;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** What stays: line feeds, U+2060 in a break, and a joiner between two letters. */
const KEPT = /\n|(?<=:)\u2060(?=:)|(?<=#)\u2060(?=#\[)|(?<=\p{L})[\u200c\u200d](?=\p{L})/gu;

/** AC1's rule for all that a command printed; the texts in `ids` may keep their `::`. */
function expectSafe(run: Run, ids: string[] = []): void {
  const all = `${run.stdout}${run.stderr}`;
  const about = JSON.stringify(run);
  expect(all, about).not.toMatch(TRACE);
  expect(all.replace(KEPT, ""), about).not.toMatch(HIDDEN);
  expect(all, about).not.toContain("##[");
  expect(all, about).not.toMatch(/^\s*::/m);
  let rest = all;
  for (const id of ids) rest = rest.replaceAll(id, "");
  expect(rest, about).not.toContain("::");
}

// ---------------------------------------------------------------------------------------------
// Projects and benchmarks
// ---------------------------------------------------------------------------------------------

/** `text` in YAML's double quotes, with its hidden characters as escapes. */
const quoted = (text: string) =>
  JSON.stringify(text).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const STATES = ["backlog", "refined", "specified", "in_progress", "verified", "merged"];
const TESTS = "tests/acceptance";
/** A workflow.yaml (as JSON, which is YAML) whose move from backlog to refined has `gates`. */
const workflow = (gates: Record<string, object>, states = STATES) =>
  `${JSON.stringify({
    version: 1,
    states: states.map((id) => ({ id })),
    transitions: [{ from: "backlog", to: "refined", gates: Object.keys(gates) }],
    gates,
    oracle: { protected_paths: [`${TESTS}/**`] },
  })}\n`;
/** A workflow.yaml whose stories go from backlog to the state `name`, with no gate. */
const openTo = (name: string) =>
  `${JSON.stringify({
    version: 1,
    states: [{ id: "backlog" }, { id: name }],
    transitions: [{ from: "backlog", to: name, gates: [] }],
    gates: {},
    oracle: { protected_paths: [`${TESTS}/**`] },
  })}\n`;
const story = (status = "backlog", more = "") =>
  `---\nid: S-001\ntitle: One\nepic: E1\nstatus: ${status}\nrisk: low\nsprint: 1\n${more}scope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`;
/** YAML that does not parse: the parser's message has several lines, and quotes `text`. */
const unparsable = (text: string) => `a: "b" ${text.replaceAll("\n", " ")}\nh: 1\n`;

/** A project in a folder called `name`: one story in the backlog, and `files`. */
const project = (name: string, files: Record<string, string> = {}) =>
  write(temp(name), {
    ".sprint/workflow.yaml": workflow({ dod_local: { commands: ["true"] } }),
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    ".sprint/stories/S-001.md": story(),
    ".sprint/sprints/sprint-01.md": "---\nid: sprint-01\nstories: [S-001]\n---\n",
    ...files,
  });

/** A benchmark in a folder called `name`, whose list of pinned tests holds `id` twice. */
function benchmark(name: string, id = "one"): string {
  const dir = temp(name);
  cpSync(join(FIXTURES, "S-026/valid"), dir, { recursive: true });
  const file = join(dir, "benchmark.yaml");
  const text = readFileSync(file, "utf8");
  const twice = `  pinned: [${quoted(id)}, ${quoted(id)}]`;
  const changed = text.replace(/^ {2}pinned: \[.*\]$/m, () => twice);
  expect(changed).not.toBe(text);
  writeFileSync(file, changed);
  return dir;
}

/** What a hook reads on its stdin. */
const event = (cwd: string, more: object = {}) =>
  JSON.stringify({ session_id: "s", transcript_path: join(cwd, "t"), cwd, ...more });

/** A session line of the ledger, with one agent that used `model`; its tokens are not a record. */
function sessionLine(model: string): string {
  const tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  const none = { agent_type: null, role: null, tier: null, effort: null };
  const agent = { agent_id: "a", ...none, tokens, models: { [model]: 1 } };
  const line = { session_id: "s", story: null, reason: null, ended_at: "2026-01-01T00:00:00Z" };
  return `${JSON.stringify({ ...line, duration_s: null, tokens: null, agents: [agent] })}\n`;
}

// ---------------------------------------------------------------------------------------------
// AC1 and AC4: messages about files called `name`
// ---------------------------------------------------------------------------------------------

/** What a command prints: its status, the lines on each stream, and how often `name` is shown. */
interface Expected {
  status: number;
  stdout?: number;
  /** "problems" is a list of problems, an empty line and their number. */
  stderr?: number | "problems";
  names: number;
}
type Case = (name: string) => { args: string[]; options?: Options; expected: Expected };

const PREPARE = ["--condition", "full", "--replica", "1", "--out"];
/** A shell command that names `name`, prints one line and fails. */
const failing = (name: string) => `echo out; : '${name}'; exit 3`;

/** Each message quotes `name`: a path, a key, a name or a value. */
const CASES: Record<string, Case> = {
  "validate: a file's name, a key and text that does not parse": (name) => ({
    args: [
      "validate",
      "-d",
      project(name, {
        ".sprint/workflow.yaml": unparsable(name),
        [`.sprint/stories/${name}.md`]: "no front matter\n",
        ".sprint/stories/S-001.md": story("backlog", `${quoted(name)}: 1\n`),
      }),
    ],
    expected: { status: 1, stderr: 5, names: 5 },
  }),
  "check dor: a workflow.yaml that does not parse": (name) => ({
    args: [
      "check",
      "dor",
      "S-001",
      "-d",
      project(name, { ".sprint/workflow.yaml": unparsable(name) }),
    ],
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "check dor: a list of what is missing": (name) => ({
    args: [
      "check",
      "dor",
      "S-001",
      "-d",
      project("p", {
        ".sprint/stories/S-001.md": story("backlog", `depends_on: ["x", ${quoted(name)}]\n`),
      }),
    ],
    // The value is quoted as JSON, so that its line break and ESC are escapes already.
    expected: { status: 1, stdout: 3, names: 0 },
  }),
  "check dod: a command": (name) => ({
    args: [
      "check",
      "dod",
      "S-001",
      "--no-oracle",
      "-d",
      project("p", {
        ".sprint/workflow.yaml": workflow({ dod_local: { commands: [failing(name)] } }),
      }),
    ],
    expected: { status: 1, stdout: 3, names: 1 },
  }),
  "check dod --stop-hook: a command": (name) => ({
    args: [
      "check",
      "dod",
      "S-001",
      "--no-oracle",
      "--stop-hook",
      "-d",
      project("p", {
        ".sprint/workflow.yaml": workflow({ dod_local: { commands: [failing(name)] } }),
      }),
    ],
    expected: { status: 2, stderr: 3, names: 1 },
  }),
  "move: a project with problems": (name) => ({
    args: [
      "move",
      "S-001",
      "refined",
      "-d",
      project(name, { [`.sprint/stories/${name}.md`]: "no front matter\n" }),
    ],
    expected: { status: 1, stderr: 3, names: 2 },
  }),
  "move: a gate's name, its conditions and its command": (name) => ({
    args: [
      "move",
      "S-001",
      "refined",
      "-d",
      project("p", {
        ".sprint/workflow.yaml": workflow({
          [name]: { requires: [`r ${name}`] },
          two: { commands: [failing(name)], requires: [`u ${name}`] },
        }),
      }),
    ],
    // The last line on stdout says that a folder with no git has no approved exceptions.
    expected: { status: 1, stdout: 8, stderr: 1, names: 6 },
  }),
  "move: a state's name": (name) => ({
    args: [
      "move",
      "S-001",
      "nowhere",
      "-d",
      project("p", { ".sprint/workflow.yaml": workflow({}, [...STATES, name]) }),
    ],
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "move: a ledger that cannot be written": (name) => ({
    args: [
      "move",
      "S-001",
      "refined",
      "-d",
      project(name, {
        ".sprint/workflow.yaml": workflow({ manual: {} }),
        ".sprint/ledger.jsonl/x": "",
      }),
    ],
    expected: { status: 1, stdout: 3, stderr: 2, names: 1 },
  }),
  "report: a sprint file that does not parse": (name) => ({
    args: [
      "report",
      "sprint-01",
      "-d",
      project("p", { ".sprint/sprints/sprint-01.md": `---\n${unparsable(name)}---\n` }),
    ],
    expected: { status: 1, stderr: 1, names: 0 },
  }),
  "move: the name of the state that a story is moved to": (name) => ({
    args: ["move", "S-001", name, "-d", project("p", { ".sprint/workflow.yaml": openTo(name) })],
    expected: { status: 0, stdout: 1, names: 1 },
  }),
  "ledger check: a file's name and a key": (name) => ({
    args: ["ledger", "check", "-d", project(name, { ".sprint/ledger.jsonl": sessionLine(name) })],
    expected: { status: 1, stderr: 1, names: 2 },
  }),
  "ledger add-run: a file that is not there": (name) => ({
    args: ["ledger", "add-run", join(temp(name), name)],
    expected: { status: 1, stderr: 1, names: 2 },
  }),
  "init: a folder that has a .sprint": (name) => ({
    args: ["init", "-d", project(name)],
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "init: a folder that is not there": (name) => ({
    args: ["init", "-d", join(temp(), name)],
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "bench validate: a folder's name, a key and a value": (name) => ({
    args: [
      "bench",
      "validate",
      write(benchmark(name, name), {
        "stories/S-101.md": `---\n${quoted(name)}: 1\n---\n`,
        "stories/S-102.md": `---\n${unparsable(name)}---\n`,
      }),
    ],
    expected: { status: 1, stderr: "problems", names: 8 },
  }),
  "bench validate: a benchmark.yaml that does not parse": (name) => ({
    args: ["bench", "validate", write(temp(name), { "benchmark.yaml": unparsable(name) })],
    expected: { status: 1, stderr: "problems", names: 1 },
  }),
  "bench validate --replica: a record": (name) => ({
    args: [
      "bench",
      "validate",
      "--replica",
      write(temp(name), { "prepare.json": JSON.stringify({ [name]: 1 }) }),
    ],
    expected: { status: 1, stderr: "problems", names: 3 },
  }),
  "bench prepare: a benchmark with a problem": (name) => ({
    args: [
      "bench",
      "prepare",
      write(temp(name), { "benchmark.yaml": unparsable(name) }),
      ...PREPARE,
      join(temp(), "out"),
    ],
    // It shows a hidden character as an escape of its own.
    expected: { status: 1, stderr: 2, names: 0 },
  }),
  "bench prepare: an --out that is not empty": (name) => ({
    args: ["bench", "prepare", temp(), ...PREPARE, write(temp(name), { x: "" })],
    expected: { status: 1, stderr: 1, names: 0 },
  }),
  "bench run: a folder with no replica": (name) => ({
    args: ["bench", "run", temp(name), "--benchmark", benchmark(name)],
    options: { env: { SPL_BENCH_MODEL: "stub-model" } },
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "bench score: a folder with no replica": (name) => ({
    args: ["bench", "score", temp(name), "--benchmark", benchmark(name)],
    expected: { status: 1, stderr: "problems", names: 1 },
  }),
  "bench score --rework: a folder with no replica": (name) => ({
    args: ["bench", "score", temp(name), "--benchmark", benchmark(name), "--rework"],
    expected: { status: 1, stderr: "problems", names: 1 },
  }),
  "bench check-reference: a benchmark.yaml that does not parse": (name) => ({
    args: ["bench", "check-reference", write(temp(name), { "benchmark.yaml": unparsable(name) })],
    expected: { status: 1, stderr: 1, names: 1 },
  }),
  "bench summary: a file that is not there": (name) => ({
    args: ["bench", "summary", join(temp(name), name)],
    expected: { status: 1, stderr: 3, names: 2 },
  }),
  "hook stop: a story file that is a folder": (name) => {
    const dir = project("p", { [`.sprint/stories/${name}.md/x`]: "" });
    const options = { input: event(dir), cwd: dir };
    return { args: ["hook", "stop"], options, expected: { status: 2, stderr: 1, names: 1 } };
  },
  "hook pre-tool-use: a locked file": (name) => {
    const dir = project("p", { ".sprint/stories/S-001.md": story("in_progress") });
    const tool = { file_path: join(dir, TESTS, `S-001.${name}.test.ts`), content: "x" };
    const input = event(dir, { tool_name: "Write", tool_input: tool });
    // The reason is on stderr, and as JSON on stdout.
    const expected = { status: 2, stdout: 1, stderr: 1, names: 1 };
    return { args: ["hook", "pre-tool-use"], options: { input, cwd: dir }, expected };
  },
  "hook session-end: a ledger that cannot be written": (name) => {
    const dir = project(name, { ".sprint/ledger.jsonl/x": "" });
    const options = { input: event(dir), cwd: dir };
    return { args: ["hook", "session-end"], options, expected: { status: 1, stderr: 1, names: 1 } };
  },
};

const count = (text: string, part: string) => text.split(part).length - 1;

/** Runs a case: its status, its lines, and `name` shown as `shown`, as often as expected. */
async function judge(make: Case, name: string, shown: string): Promise<Run> {
  const { args, options, expected } = make(name);
  const r = await spl(args, options);
  const about = JSON.stringify(r);
  expect(r.status, about).toBe(expected.status);
  expect(linesOf(r.stdout), about).toHaveLength(expected.stdout ?? 0);
  const lines = linesOf(r.stderr);
  if (expected.stderr === "problems") {
    expect(lines.length, about).toBeGreaterThan(2);
    expect(lines.slice(-2), about).toEqual(["", `${lines.length - 2} problem(s) found.`]);
  } else expect(lines, about).toHaveLength(expected.stderr ?? 0);
  expect(count(r.stdout + r.stderr, shown), about).toBeGreaterThanOrEqual(expected.names);
  return r;
}

describe("S-088 AC1: a message is one line, with no hidden character and no workflow command", () => {
  for (const [title, make] of Object.entries(CASES))
    it(title, async () => expectSafe(await judge(make, ODD, SHOWN)), TIMEOUT);

  it("validate: a path at the start of a line", async () => {
    const dir = temp("::error::x");
    for (const args of [["validate"], ["check", "dor", "S-001"], ["move", "S-001", "refined"]]) {
      const r = await spl([...args, "-d", "::error::x"], { cwd: dirname(dir) });
      expect(r.status, r.stderr).toBe(1);
      expect(r.stderr).toContain(`:${WJ}:error:${WJ}:x`);
      expectSafe(r);
    }
  });

  it("check dod: a command's output, one line for each of its lines", async () => {
    const lines = ["::error::one", "  ::two", "t\u001b[1m\u202eu\u2028::v", "##[group]w"];
    const dir = project("p", {
      ".sprint/workflow.yaml": workflow({ dod_local: { commands: ["cat out; exit 3"] } }),
      out: `${lines.join("\n")}\n`,
    });
    const r = await spl(["check", "dod", "S-001", "--no-oracle", "-d", dir]);
    expect(r.status, r.stderr).toBe(1);
    expect(linesOf(r.stdout).slice(-4)).toEqual([
      `    :${WJ}:error:${WJ}:one`,
      `      :${WJ}:two`,
      `    t?[1m?u?:${WJ}:v`,
      `    #${WJ}#[group]w`,
    ]);
    expectSafe(r);
  });

  it("report: the problems of the project, one line each, on stderr", async () => {
    const dir = project("p", { [`.sprint/stories/${ODD}.md`]: "no front matter\n" });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", ".sprint/epics");
    git(dir, "commit", "-q", "-m", "x");
    const r = await spl(["report", "sprint-01", "-d", dir]);
    expect(r.status, r.stderr).toBe(1);
    const lines = linesOf(r.stderr);
    expect(lines.filter((l) => l.startsWith(`.sprint/stories/${SHOWN}.md: `))).toHaveLength(1);
    for (const line of lines) expect(line).toMatch(/^(\.sprint\/|git history|shallow clone)/);
    expectSafe({ ...r, stdout: "" });
  });

  it("init --dry-run: the folder, and one line for each file", async () => {
    const r = await spl(["init", "--dry-run", "-d", temp(ODD)]);
    expect(r.status, r.stderr).toBe(0);
    const [head = "", ...files] = linesOf(r.stdout);
    expect(head).toMatch(/^Dry run: spl init would create in .*:$/);
    expect(head).toContain(`/${SHOWN}:`);
    expect(files.length).toBeGreaterThan(3);
    for (const line of files) expect(line).toMatch(/^ {2}\.sprint\//);
    expectSafe(r);
  });

  it("bench: a test's id as written by check-reference alone, and no other text", async () => {
    const id = "s::o\u202en ##[e::two";
    const dir = benchmark("p::q", id);
    const inside = `s::o?n #${WJ}#[e::two`;
    const reference = await spl(["bench", "check-reference", dir]);
    expect(reference.status, reference.stderr).toBe(1);
    expect(reference.stderr).toContain(`test id ${inside} is listed twice`);
    expect(reference.stderr).toContain(`/p:${WJ}:q/benchmark.yaml`);
    expectSafe(reference, [inside]);
    const broken = inside.replaceAll("::", `:${WJ}:`);
    const validate = await spl(["bench", "validate", dir]);
    expect(validate.status, validate.stderr).toBe(1);
    expect(validate.stderr).toContain(`test id ${broken} is listed twice`);
    expectSafe(validate);
    const prepare = await spl(["bench", "prepare", dir, ...PREPARE, join(temp(), "out")]);
    expect(prepare.status, prepare.stderr).toBe(1);
    expectSafe(prepare);
  });

  it("hook stop: a workflow.yaml of the merge base that does not parse", async () => {
    const good = workflow({ dod_local: { commands: ["true"] } });
    const dir = project("p", { ".sprint/workflow.yaml": unparsable(ODD) });
    storyBranch(dir, { ".sprint/workflow.yaml": good });
    const r = await spl(["hook", "stop"], { input: event(dir), cwd: dir });
    expect(r.status, r.stderr).toBe(2);
    expect(linesOf(r.stderr), r.stderr).toHaveLength(1);
    expect(r.stderr).toMatch(/^✗ the check of other stories' locked files failed: /);
    expect(r.stderr).toContain(`c?d?e:${WJ}:f#${WJ}#[g?h?i`);
    expectSafe(r);
  });

  it("hook stop: a list of locked files that changed, one line each", async () => {
    const names = [1, 2].map((n) => `${TESTS}/S-00${n + 1}.${ODD}.test.ts`);
    const dir = project("p", Object.fromEntries(names.map((name) => [name, "1\n"])));
    storyBranch(dir, Object.fromEntries(names.map((name) => [name, "2\n"])));
    const r = await spl(["hook", "stop"], { input: event(dir), cwd: dir });
    expect(r.status, r.stderr).toBe(2);
    const [head, ...lines] = linesOf(r.stderr);
    expect(head).toMatch(/^✗ locked files that are not S-001's changed since /);
    for (const n of [2, 3]) {
      const about = lines.filter((l) => l.includes(`${TESTS}/S-00${n}.`));
      expect(about, r.stderr).toHaveLength(1);
      expect(about[0]).toMatch(/^ {4}"/);
      expect(about[0]).toContain(`:${WJ}:c`);
    }
    expect(lines.at(-1)).toMatch(/^Never edit locked tests back/);
    expectSafe(r);
  });

  it("hook post-tool-use: names as they are, in a list and a command that works", async () => {
    const name = `${TESTS}/S-001.a::b##[c.test.ts`;
    const dir = project("p", { ".sprint/stories/S-001.md": story("in_progress"), [name]: "1\n" });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "test(S-001): one");
    write(dir, { [name]: "2\n" });
    const r = await spl(["hook", "post-tool-use"], { input: event(dir), cwd: dir });
    expect(r.status, r.stderr).toBe(2);
    const lines = linesOf(r.stderr);
    expect(
      lines.some((l) => l.includes(name) && !l.includes("git ")),
      r.stderr,
    ).toBe(true);
    const command = lines.find((l) => l.startsWith("  git restore ")) ?? "";
    expect(r.stderr).not.toContain(WJ);
    const restored = await start("/bin/sh", ["-c", command], { cwd: dir });
    expect(restored.status, restored.stderr).toBe(0);
    expect(readFileSync(join(dir, name), "utf8")).toBe("1\n");
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: an error that no command handles
// ---------------------------------------------------------------------------------------------

/** Paths that cannot be read, each in a temp folder whose name is not plain. */
const BAD: Record<string, () => { path: string; code: string }> = {
  "a file in the place of a folder": () => ({
    path: join(write(temp(ODD), { file: "x\n" }), "file"),
    code: "ENOTDIR",
  }),
  "a name that is too long": () => ({
    path: join(temp(ODD), "n".repeat(300)),
    code: "ENAMETOOLONG",
  }),
  "a loop of links": () => {
    const path = join(temp(ODD), "loop");
    symlinkSync("loop", path);
    return { path, code: "ELOOP" };
  },
  "a folder that is closed": () => {
    const dir = write(temp(ODD), { "closed/x/y": "" });
    if (ROOT) giveAway(dir);
    chmodSync(join(dir, "closed"), 0);
    return { path: join(dir, "closed", "x"), code: "EACCES" };
  },
};

/** A project whose folder of stories cannot be listed. */
function closedStories(): string {
  const dir = project(ODD);
  if (ROOT) giveAway(dir);
  chmodSync(join(dir, ".sprint/stories"), 0);
  return dir;
}

/** The one line on stderr of an error that `command` does not handle. */
function expectOneLine(r: Run, command: string, code: string, stdout = 0): void {
  const about = JSON.stringify(r);
  expect(r.status, about).toBe(1);
  expect(linesOf(r.stdout), about).toHaveLength(stdout);
  expect(linesOf(r.stderr), about).toHaveLength(1);
  expect(r.stderr.startsWith(`✗ spl ${command}: ${code}: `), about).toBe(true);
  expect(r.stderr, about).toContain(SHOWN);
  expectSafe(r);
}

describe("S-088 AC2: an error that no command handles is one line on stderr, with status 1", () => {
  for (const [title, make] of Object.entries(BAD)) {
    it(`bench validate --replica: ${title}`, async () => {
      const { path, code } = make();
      expectOneLine(await spl(["bench", "validate", "--replica", path]), "bench validate", code);
    });

    it(`security audit --summary: ${title}`, async () => {
      const { path, code } = make();
      const dir = write(temp(), {
        "audit.json": '{"auditReportVersion":2,"vulnerabilities":{}}',
        "allow.yaml": "allow: []\n",
      });
      const given = ["--report", join(dir, "audit.json"), "--allowlist", join(dir, "allow.yaml")];
      const summary = code === "ENOTDIR" ? join(path, "x") : path;
      const r = await spl(["security", "audit", ...given, "--summary", summary]);
      expectOneLine(r, "security audit", code, 1);
    });
  }

  for (const title of ["a name that is too long", "a folder that is closed"])
    it(`bench prepare --out and bench score --rework: ${title}`, async () => {
      const { path, code } = (BAD[title] as () => { path: string; code: string })();
      const bench = benchmark("p", "one");
      expectOneLine(
        await spl(["bench", "prepare", bench, ...PREPARE, path]),
        "bench prepare",
        code,
      );
      const score = await spl(["bench", "score", path, "--benchmark", bench, "--rework"]);
      expectOneLine(score, "bench score", code);
    });

  it("report: a file in the place of the folder of sprints", async () => {
    const dir = temp(ODD);
    write(dir, { ".sprint/sprints": "x\n" });
    expectOneLine(await spl(["report", "sprint-01", "-d", dir]), "report", "ENOTDIR");
  });

  for (const command of [
    ["validate"],
    ["check", "dor", "S-001"],
    ["check", "dod", "S-001"],
    ["move", "S-001", "refined"],
    ["report", "sprint-01"],
    ["sync", "push", "--dry-run", "--repo", "a/b"],
    ["sync", "pull", "--dry-run", "--repo", "a/b"],
  ])
    it(`${command.join(" ")}: a folder of stories that is closed`, async () => {
      const name = command.slice(0, /^(check|sync)$/.test(command[0] ?? "") ? 2 : 1).join(" ");
      expectOneLine(await spl([...command, "-d", closedStories()]), name, "EACCES");
    });

  it("report: a reader of its output that has gone", async () => {
    const dir = project("p");
    if (ROOT) for (const d of dirs) giveAway(d);
    const child = spawn(process.execPath, [CLI, "report", "sprint-01", "-d", dir], {
      env: { ...ENV, HOME: dir },
      stdio: ["ignore", "pipe", "pipe"],
      ...(ROOT ? { uid: 1001, gid: 1001 } : {}),
    });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (c) => {
      stderr += c;
    });
    const status = await new Promise((done) => child.on("close", done));
    expect(status, stderr).toBe(1);
    expect(linesOf(stderr).at(-1)).toBe("✗ spl report: write EPIPE");
    expect(stderr).not.toMatch(TRACE);
  });

  it("an error that a command handles keeps its text and its status", async () => {
    const dir = write(temp(), { file: "x\n", "folder/x": "" });
    const [file, folder] = [join(dir, "file"), join(dir, "folder")];
    for (const [args, stderr] of [
      [["init", "-d", file], `${file} is not a directory. spl init changed nothing.\n`],
      [["ledger", "add-run", folder], `✗ spl ledger add-run: ${folder}: not a file\n`],
      [["security", "secrets", "--diff", folder], `✗ The diff ${folder} is not a regular file.\n`],
      [["report", "sprint-01", "-d", folder], `.sprint/ not found in ${folder}\n`],
      [["validate", "--nope"], "error: unknown option '--nope'\n"],
      [["zzzzzz"], "error: unknown command 'zzzzzz'\n"],
      [["bench", "score", folder], "error: required option '--benchmark <folder>' not specified\n"],
    ] as [string[], string][]) {
      const r = await spl(args);
      expect(r, args.join(" ")).toEqual({ status: 1, stdout: "", stderr });
    }
  });

  it("a hook keeps its own line and its exit status", async () => {
    const dir = closedStories();
    const stop = await spl(["hook", "stop"], { input: event(dir) });
    expect(stop.status, stop.stderr).toBe(2);
    expect(linesOf(stop.stderr), stop.stderr).toHaveLength(1);
    expect(stop.stderr).toMatch(/^Sprintloop Stop hook failed closed: EACCES: /);
    expectSafe(stop);
    const pre = await spl(["hook", "pre-tool-use"], { input: `{"a": ${ODD}` });
    expect(pre.status, pre.stderr).toBe(2);
    expect(linesOf(pre.stderr), pre.stderr).toHaveLength(1);
    expect(pre.stderr).toMatch(/^Sprintloop protect-oracle hook denied the call \(fail closed, /);
    expectSafe({ ...pre, stdout: "" });
  });
});

// ---------------------------------------------------------------------------------------------
// AC1 and AC2 for every command that `createProgram()` lists, also one that is added later
// ---------------------------------------------------------------------------------------------

const { createProgram } = (await import(pathToFileURL(resolve("dist/program.js")).href)) as {
  createProgram: () => Command;
};
const leaves = (c: Command): Command[] =>
  c.commands.length === 0 ? [c] : c.commands.flatMap((sub) => leaves(sub));
const typed = (c: Command): string => (c.parent ? `${typed(c.parent)} ${c.name()}` : c.name());
const COMMANDS = leaves(createProgram());
/** These keep a rule of their own, which S-069's tests hold. */
const OWN_RULE = ["spl sync push", "spl sync pull", "spl check pr", "spl check tests"];

/** A command line with `path` for each argument and needed option, and `dir` as the project. */
function argsOf(command: Command, path: string, dir: string): string[] {
  const args = typed(command).split(" ").slice(1);
  args.push(
    ...command.registeredArguments.filter((a) => a.required || !a.variadic).map(() => path),
  );
  for (const o of command.options) {
    if (o.mandatory) args.push(o.long ?? "", path);
    else if (o.long === "--dir") args.push("--dir", dir);
  }
  return args;
}

/** Runs `each` for every command, four at a time. */
async function everyCommand(each: (command: Command, name: string) => Promise<void>) {
  const todo = [...COMMANDS];
  const worker = async () => {
    for (let c = todo.pop(); c; c = todo.pop()) await each(c, typed(c));
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

describe("S-088: every command of createProgram()", () => {
  it("is found by these tests", () => {
    expect(COMMANDS.length).toBeGreaterThanOrEqual(26);
    for (const name of ["spl validate", "spl bench summary", "spl hook stop", "spl ledger check"])
      expect(COMMANDS.map(typed)).toContain(name);
  });

  const FILES: Record<string, () => { path: string; dir: string }> = {
    "a file and a project that hold such characters": () => ({
      path: join(write(temp(ODD), { [ODD]: unparsable(ODD) }), ODD),
      dir: project(ODD, {
        ".sprint/workflow.yaml": unparsable(ODD),
        ".sprint/sprints/sprint-01.md": unparsable(ODD),
        [`.sprint/stories/${ODD}.md`]: unparsable(ODD),
        ".sprint/ledger.jsonl": sessionLine(ODD),
      }),
    }),
    ...Object.fromEntries(
      Object.entries(BAD).map(([title, make]) => [
        title,
        () => {
          const { path } = make();
          return { path, dir: path };
        },
      ]),
    ),
  };
  for (const [title, make] of Object.entries(FILES))
    it(
      `fails with no stack trace and in the safe form: ${title}`,
      async () => {
        const { path, dir } = make();
        await everyCommand(async (command, name) => {
          const r = await spl(argsOf(command, path, dir), { input: event(dir) });
          const about = `${name}: ${JSON.stringify(r)}`;
          expect(`${r.stdout}${r.stderr}`, about).not.toMatch(TRACE);
          if (!name.startsWith("spl hook ")) {
            expect(r.status, about).toBe(1);
            expect(r.stdout + r.stderr, about).not.toBe("");
          }
          if (!OWN_RULE.includes(name)) expectSafe(r);
        });
      },
      TIMEOUT,
    );

  it(
    "names itself in the line of an error that it does not handle",
    async () => {
      // The first time that a command sets its exit status, an error is thrown there.
      const fault = join(temp(), "fault.mjs");
      const mark = "S088_FAULT";
      writeFileSync(
        fault,
        `let thrown = false;
const real = process;
globalThis.process = new Proxy(real, {
  get(target, key) {
    const value = target[key];
    return typeof value === "function" ? value.bind(target) : value;
  },
  set(target, key, value) {
    target[key] = value;
    if (key !== "exitCode" || thrown) return true;
    thrown = true;
    real.stderr.write("${mark}\\n");
    throw new Error(${JSON.stringify(ODD)});
  },
});
`,
      );
      const { path } = (BAD["a loop of links"] as () => { path: string })();
      const failed: string[] = [];
      await everyCommand(async (command, name) => {
        if (name.startsWith("spl hook ")) return;
        const node = ["--import", pathToFileURL(fault).href, CLI];
        const r = await start(process.execPath, [...node, ...argsOf(command, path, path)]);
        const about = `${name}: ${JSON.stringify(r)}`;
        expect(r.status, about).toBe(1);
        expect(`${r.stdout}${r.stderr}`, about).not.toMatch(TRACE);
        if (!r.stderr.includes(`${mark}\n`)) return;
        failed.push(name);
        const [, after = ""] = r.stderr.split(`${mark}\n`);
        expect(after, about).toBe(`✗ ${name}: ${SHOWN}\n`);
      });
      expect(failed.length, failed.join(", ")).toBeGreaterThanOrEqual(15);
    },
    TIMEOUT,
  );
});

// ---------------------------------------------------------------------------------------------
// AC3: the yaml library's own warnings
// ---------------------------------------------------------------------------------------------

describe("S-088 AC3: no command prints the yaml library's own warnings", () => {
  const WARNING = /warning|unresolved tag|collection values/i;

  it("about a project's files", async () => {
    const tagged = (text: string) => text.replace(/^(title|goal): /m, "$1: !odd ");
    const dir = project("p", {
      ".sprint/workflow.yaml": `${workflow({ manual: {} }).trimEnd().slice(0, -1)}, "x": !odd y}\n`,
      ".sprint/epics/E1.md": tagged("---\nid: E1\ntitle: Epic\n---\n"),
      ".sprint/stories/S-001.md": tagged(story()),
      ".sprint/sprints/sprint-01.md": tagged(
        "---\nid: sprint-01\ngoal: G\nstories: [S-001]\n---\n",
      ),
    });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "x");
    for (const [args, status] of [
      [["validate"], 0],
      [["check", "dor", "S-001"], 0],
      [["check", "dod", "S-001"], 1],
      [["report", "sprint-01"], 0],
      [["ledger", "check"], 0],
      [["sync", "push", "--dry-run", "--repo", "a/b"], 1],
      [["check", "sprint", "sprint-01"], 1],
      [["check", "release", "9.0.0"], 1],
      [["move", "S-001", "refined"], 1],
      [["move", "S-001", "refined", "--confirm", "manual"], 0],
    ] as [string[], number][]) {
      const r = await spl([...args, "-d", dir]);
      const about = `${args.join(" ")}: ${JSON.stringify(r)}`;
      expect(r.status, about).toBe(status);
      expect(r.stdout + r.stderr, about).not.toMatch(WARNING);
    }
  });

  it("about a benchmark.yaml, for a tag and for a key that is a list", async () => {
    for (const more of ["x: !odd y\n", "? [a]\n: b\n"]) {
      const dir = benchmark("p");
      const file = join(dir, "benchmark.yaml");
      writeFileSync(file, `${readFileSync(file, "utf8")}${more}`);
      for (const args of [
        ["validate", dir],
        ["prepare", dir, ...PREPARE, join(temp(), "out")],
        ["run", temp(), "--benchmark", dir],
        ["score", temp(), "--benchmark", dir],
        ["score", temp(), "--benchmark", dir, "--rework"],
        ["check-reference", dir],
      ]) {
        const r = await spl(["bench", ...args]);
        const about = `${args.join(" ")}: ${JSON.stringify(r)}`;
        expect(r.status, about).toBe(1);
        expect(r.stdout + r.stderr, about).not.toMatch(WARNING);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: text as it is, and files unchanged
// ---------------------------------------------------------------------------------------------

describe("S-088 AC4: text in any script is shown as it is", () => {
  for (const [title, make] of Object.entries(CASES))
    it(title, async () => void (await judge(make, PLAIN, PLAIN)), TIMEOUT);
});

describe("S-088 AC4: what a command writes for a file is unchanged", () => {
  it("a gate's name in the ledger, and a run's id and model", async () => {
    const dir = project("p", { ".sprint/workflow.yaml": workflow({ [ODD]: {} }) });
    const ledger = () =>
      linesOf(readFileSync(join(dir, ".sprint/ledger.jsonl"), "utf8")).map((l) => JSON.parse(l));
    const moved = await spl(["move", "S-001", "refined", "-d", dir]);
    expect(moved.status, moved.stderr).toBe(1);
    expect(ledger()).toMatchObject([{ kind: "gate", gate: ODD, command: "spl move" }]);
    const use = {
      inputTokens: 1,
      outputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      costUSD: 0,
    };
    const result = {
      type: "result",
      session_id: ODD,
      duration_ms: 1,
      total_cost_usd: 0,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: { [ODD]: use },
    };
    const args = ["ledger", "add-run", "-", "-d", dir, "--story", "S-001"];
    const added = await spl(args, { input: JSON.stringify(result) });
    expect(added.status, added.stderr).toBe(0);
    expectSafe(added);
    expect(ledger()[1].session_id).toBe(ODD);
    expect(Object.keys(ledger()[1].models)).toEqual([ODD]);
  });

  it("a title in the report's Markdown", async () => {
    const title = `x::y##[z co\u00adop ${PLAIN}`;
    const dir = project("p", {
      ".sprint/stories/S-001.md": story().replace("title: One", () => `title: ${quoted(title)}`),
    });
    const r = await spl(["report", "sprint-01", "--format", "md", "-d", dir]);
    expect(r.stdout, r.stderr).toContain(`| S-001 | ${title.replace("[", "\\[")} | backlog |`);
  });
});
