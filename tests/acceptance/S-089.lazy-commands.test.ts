// Acceptance tests for S-089: each command loads only what it uses.
// Locked oracle: do not edit while S-089 is in progress.
//
// Every test runs the built CLI (`dist/cli.js`) as a child process, on small projects in a temp
// folder. `--import` gives that process a module that writes down each file that Node loads into it
// (`module.registerHooks`, Node 22.15), so a test sees what a command loaded, whoever imported it.
// A command's own modules are the files of `dist/` that it loads and `spl --version` does not. For
// AC3 the CLI is a copy of `dist/` from which one of them at a time is taken away.
//
// AC4's first half (the earlier stories' locked files) has no test here: those files are the test.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = realpathSync(resolve("."));
const CLI = join(ROOT, "dist/cli.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-026");
const TIMEOUT = 240_000;

const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s089-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let made = 0;
/** A new empty folder. */
function temp(): string {
  const dir = join(base, `t${made++}`);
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

// ---------------------------------------------------------------------------------------------
// Running the CLI
// ---------------------------------------------------------------------------------------------

const ENV: NodeJS.ProcessEnv = {
  PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
  HOME: base,
  TMPDIR: base,
  NO_COLOR: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}
interface Options {
  input?: string;
  env?: NodeJS.ProcessEnv;
}

/** Runs `node <args>`. */
function start(args: string[], { input = "", env = {} }: Options = {}): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: base, env: { ...ENV, ...env } });
    const out = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const)
      child[name].setEncoding("utf8").on("data", (part: string) => {
        out[name] += part;
      });
    child.on("error", fail);
    child.on("close", (status) => done({ status, ...out }));
    child.stdin.on("error", () => {}); // a command that reads no input can end first
    child.stdin.end(input);
  });
}

const RECORDER = join(temp(), "recorder.mjs");
writeFileSync(
  RECORDER,
  `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
const file = process.env.S089_LOADED;
registerHooks({
  load(url, context, next) {
    appendFileSync(file, url + "\\n");
    return next(url, context);
  },
});
`,
);

interface Loaded {
  /** Files of this repository's build, such as `dist/cli.js`, in the order of their loading. */
  files: string[];
  /** The names of the npm packages of which it loaded a file. */
  packages: string[];
}

/** Runs `node <args>` and also gives what it loaded. */
async function record(args: string[], options: Options = {}): Promise<Run & Loaded> {
  const list = join(temp(), "loaded");
  writeFileSync(list, "");
  const env = { ...options.env, S089_LOADED: list };
  const run = await start(["--import", RECORDER, ...args], { ...options, env });
  const paths = readFileSync(list, "utf8")
    .split("\n")
    .filter((url) => url.startsWith("file:"))
    .map((url) => fileURLToPath(url));
  const files = paths.filter((p) => p.startsWith(`${ROOT}/dist/`));
  const packages = paths.flatMap(
    (p) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(p)?.[1] ?? [],
  );
  return {
    ...run,
    files: [...new Set(files.map((p) => p.slice(ROOT.length + 1)))],
    packages: [...new Set(packages)].sort(),
  };
}
const spl = (args: string[], options?: Options) => record([CLI, ...args], options);

/** Runs `each` for every item, four at a time. */
async function all<T>(items: T[], each: (item: T, worker: number) => Promise<void>) {
  const todo = [...items];
  const work = async (worker: number) => {
    for (let item = todo.shift(); item !== undefined; item = todo.shift()) await each(item, worker);
  };
  await Promise.all([0, 1, 2, 3].map(work));
}

// ---------------------------------------------------------------------------------------------
// What `spl --version` loads, and what createProgram() gives in a process of its own
// ---------------------------------------------------------------------------------------------

let version: Run & Loaded;
let program: Run & Loaded;
interface Declared {
  /** The words that a person types after `spl`. */
  words: string[];
  leaf: boolean;
  description: string;
  help: string;
  options: { flags: string; long: string; description: string; mandatory: boolean }[];
  args: { name: string; description: string; required: boolean }[];
}
let commands: Declared[] = [];

beforeAll(async () => {
  version = await spl(["--version"]);
  const file = join(temp(), "commands.mjs");
  writeFileSync(
    file,
    `import { createProgram } from ${JSON.stringify(pathToFileURL(join(ROOT, "dist/program.js")).href)};
const words = (c) => (c.parent ? [...words(c.parent), c.name()] : []);
const all = (c) => [c, ...c.commands.flatMap(all)];
const list = all(createProgram()).map((c) => ({
  words: words(c),
  leaf: c.commands.length === 0,
  description: c.description(),
  help: c.helpInformation(),
  options: c.options.map((o) => ({
    flags: o.flags, long: o.long, description: o.description, mandatory: o.mandatory,
  })),
  args: c.registeredArguments.map((a) => ({
    name: a.name(), description: a.description, required: a.required,
  })),
}));
process.stdout.write(JSON.stringify(list));
`,
  );
  program = await record([file]);
  expect(program.status, program.stderr).toBe(0);
  commands = JSON.parse(program.stdout);
}, TIMEOUT);

/** The own modules of a command that loaded `files`. */
const own = (files: string[]) => files.filter((name) => !version.files.includes(name));

// ---------------------------------------------------------------------------------------------
// The projects and the command lines
// ---------------------------------------------------------------------------------------------

const TEST = "tests/acceptance/S-001.one.test.ts";
const story = (id: string, criteria: string) =>
  `---\nid: ${id}\ntitle: "Story ${id}"\nepic: E1\nstatus: backlog\nrisk: medium\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n${criteria}\n`;
/** A workflow whose Definition of Done is the command `step`. */
const workflow = (step: string) =>
  `${JSON.stringify({
    version: 1,
    states: ["backlog", "refined", "in_progress", "verified", "merged"].map((id) => ({ id })),
    transitions: [
      { from: "backlog", to: "refined", gates: ["dor"] },
      { from: "in_progress", to: "verified", gates: ["dod_local"] },
      { from: "verified", to: "merged", gates: ["look"] },
    ],
    gates: {
      dor: { requires: ["a criterion"] },
      look: { description: "a person looks" },
      dod_local: { commands: [step] },
      security_pentest: { since: "9.0.0" },
    },
    oracle: { protected_paths: ["tests/acceptance/**"] },
    limits: { max_pr_changed_lines: 600 },
    risk: { medium: { extra: ["second_look"] } },
    roles: { explorer: { tier: "light", effort: "low" } },
  })}\n`;

function git(dir: string, ...args: string[]): string {
  const quiet = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];
  const r = spawnSync("git", [...quiet, ...args], { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repository with S-001, ready and with its locked test, and S-002, not ready. */
const REPOSITORY = join(temp(), "p");
write(REPOSITORY, {
  ".sprint/workflow.yaml": workflow("true"),
  ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
  ".sprint/stories/S-001.md": story("S-001", "- **AC1.** Given a, When b, Then c."),
  ".sprint/stories/S-002.md": story("S-002", "- Nothing yet."),
  ".sprint/sprints/sprint-01.md":
    "---\nid: sprint-01\ngoal: G\nstories: [S-001]\nsecurity_review:\n  range: 75d1494..ecb6e55\n  findings: []\n---\n",
  "src/app.txt": "1\n",
});
git(REPOSITORY, "init", "-q", "-b", "main");
git(REPOSITORY, "add", "-A");
git(REPOSITORY, "commit", "-q", "-m", "base");
const MAIN = git(REPOSITORY, "rev-parse", "HEAD");
git(REPOSITORY, "checkout", "-q", "-b", "s-001-one");
write(REPOSITORY, { [TEST]: 'it("one", () => {});\n' });
git(REPOSITORY, "add", "-A");
git(REPOSITORY, "commit", "-q", "-m", "test(S-001): one");
const HEAD = git(REPOSITORY, "rev-parse", "HEAD");

interface Project {
  /** The state of S-001. */
  status?: string;
  /** The Definition of Done. */
  step?: string;
}
/** A copy of the repository. */
function project({ status = "backlog", step }: Project = {}): string {
  const dir = join(temp(), "p");
  cpSync(REPOSITORY, dir, { recursive: true });
  const file = join(dir, ".sprint/stories/S-001.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("status: backlog", `status: ${status}`));
  if (step !== undefined) write(dir, { ".sprint/workflow.yaml": workflow(step) });
  return dir;
}

interface Call extends Options {
  args: string[];
  /** The folder that the command works on. */
  dir: string;
}
interface Case {
  name: string;
  /** The words of the command. */
  command: string;
  make: () => Call;
  status: number;
  /** What it prints when it does what the name says. */
  says: RegExp;
}

const DONE: Project = { status: "in_progress" };
const FAILS: Project = { status: "in_progress", step: "exit 3" };

/** `spl <words> --dir <a project>`. */
const on = (words: string, p?: Project) => (): Call => {
  const dir = project(p);
  return { args: [...words.split(" "), "--dir", dir], dir };
};
/** `spl hook <event>` with an input about a project. */
const hook = (event: string, p: Project, about: (dir: string) => object) => (): Call => {
  const dir = project(p);
  const input = JSON.stringify({ session_id: "s", cwd: dir, ...about(dir) });
  const env = { CLAUDE_PROJECT_DIR: dir, SPRINTLOOP_MODEL_LIGHT: "model-a" };
  return { args: ["hook", event], input, env, dir };
};
const edit = (path: string) => (dir: string) => ({
  tool_name: "Write",
  tool_input: { content: "x", file_path: join(dir, path) },
});

/** The commands that AC1 names, with inputs that take each through what it does. */
const NAMED: Case[] = [
  {
    name: "validate",
    command: "validate",
    make: on("validate"),
    status: 0,
    says: /^OK: 1 epic, 2 stories\.\n$/,
  },
  {
    name: "move, by the Definition of Ready",
    command: "move",
    make: on("move S-001 refined"),
    status: 0,
    says: /^✓ dor\nS-001: backlog -> refined\n$/,
  },
  {
    name: "move, stopped by the Definition of Ready",
    command: "move",
    make: on("move S-002 refined"),
    status: 1,
    says: /^✗ dor\n[\s\S]*S-002 stays in backlog/,
  },
  {
    name: "move, by the Definition of Done",
    command: "move",
    make: on("move S-001 verified", DONE),
    status: 0,
    says: /^✓ dod_local\nS-001: in_progress -> verified\n$/,
  },
  {
    name: "move, stopped by the Definition of Done",
    command: "move",
    make: on("move S-001 verified", FAILS),
    status: 1,
    says: /^✗ dod_local\n[\s\S]*S-001 stays in in_progress/,
  },
  {
    name: "move, with the reviews of its risk",
    command: "move",
    make: on("move S-001 merged --confirm look --confirm second_look", { status: "verified" }),
    status: 0,
    says: /S-001: verified -> merged\n$/,
  },
  {
    name: "move, not in the workflow",
    command: "move",
    make: on("move S-001 merged"),
    status: 1,
    says: /backlog -> merged is not allowed/,
  },
  {
    name: "check dor, ready",
    command: "check dor",
    make: on("check dor S-001"),
    status: 0,
    says: /^✓ S-001 meets the Definition of Ready\.\n$/,
  },
  {
    name: "check dor, not ready",
    command: "check dor",
    make: on("check dor S-002"),
    status: 1,
    says: /^✗ S-002 does not meet the Definition of Ready/,
  },
  {
    name: "ledger check",
    command: "ledger check",
    make: on("ledger check"),
    status: 0,
    says: /^OK: 0 ledger lines/,
  },
  {
    name: "hook pre-tool-use, a call that it allows",
    command: "hook pre-tool-use",
    make: hook("pre-tool-use", DONE, edit("src/app.txt")),
    status: 0,
    says: /^$/,
  },
  {
    name: "hook pre-tool-use, a call that it denies",
    command: "hook pre-tool-use",
    make: hook("pre-tool-use", DONE, edit(TEST)),
    status: 2,
    says: /"permissionDecision":"deny".*tests\/acceptance\/\*\*/,
  },
  {
    name: "hook pre-tool-use, the model of an agent",
    command: "hook pre-tool-use",
    make: hook("pre-tool-use", DONE, () => ({
      tool_name: "Agent",
      tool_input: { subagent_type: "sprintloop:explorer", prompt: "look" },
    })),
    status: 0,
    says: /"model":"model-a"/,
  },
  {
    name: "hook post-tool-use, no locked file changed",
    command: "hook post-tool-use",
    make: hook("post-tool-use", DONE, () => ({ tool_name: "Bash" })),
    status: 0,
    says: /^$/,
  },
  {
    name: "hook post-tool-use, a locked file changed",
    command: "hook post-tool-use",
    make: hook("post-tool-use", DONE, (dir) => {
      writeFileSync(join(dir, TEST), "2\n");
      return { tool_name: "Bash" };
    }),
    status: 2,
    says: /S-001\.one\.test\.ts \(changed\)/,
  },
  {
    name: "hook stop, the checks pass",
    command: "hook stop",
    make: hook("stop", DONE, () => ({})),
    status: 0,
    says: /^✓ S-001 meets the Definition of Done/,
  },
  {
    name: "hook stop, a check fails",
    command: "hook stop",
    make: hook("stop", FAILS, () => ({})),
    status: 2,
    says: /^✗ S-001 does not meet the Definition of Done/,
  },
  {
    name: "hook session-end",
    command: "hook session-end",
    make: hook("session-end", DONE, () => ({ reason: "other" })),
    status: 0,
    says: /^$/,
  },
];

const ones = (...names: string[]) => Object.fromEntries(names.map((name) => [name, 1]));

/** Every other command. */
const OTHERS: Case[] = [
  {
    name: "check dod, passed",
    command: "check dod",
    make: on("check dod S-001", DONE),
    status: 0,
    says: /^✓ S-001 meets the Definition of Done/,
  },
  {
    name: "check dod, failed",
    command: "check dod",
    make: on("check dod S-001", FAILS),
    status: 1,
    says: /^✗ S-001 does not meet the Definition of Done/,
  },
  ...[true, false].map(
    (ok): Case => ({
      name: `check pr, ${ok ? "passed" : "failed"}`,
      command: "check pr",
      make: () => {
        const call = on("check pr")();
        const event = join(temp(), "event.json");
        const pull_request = {
          title: ok ? "S-001: one" : "one",
          base: { sha: MAIN, ref: "main" },
          head: { sha: HEAD },
        };
        writeFileSync(event, JSON.stringify({ pull_request }));
        return { ...call, args: [...call.args, "--event", event] };
      },
      status: ok ? 0 : 1,
      says: ok ? /^✓ oracle[\s\S]*^✓ story/m : /^✗ story/m,
    }),
  ),
  {
    name: "check tests",
    command: "check tests",
    make: () => {
      const call = on(`check tests --base ${MAIN}`)();
      const report = join(temp(), "report.json");
      const assertionResults = [{ title: "one", ancestorTitles: [], status: "passed" }];
      const testResults = [{ name: join(call.dir, TEST), status: "passed", assertionResults }];
      writeFileSync(report, JSON.stringify({ testResults }));
      return { ...call, args: [...call.args, "--report", report] };
    },
    status: 0,
    says: /^✓ tests: /,
  },
  {
    name: "check release",
    command: "check release",
    make: on("check release 1.0.0"),
    status: 0,
    says: /^✓ security_pentest: 1\.0\.0 is before 9\.0\.0/,
  },
  {
    name: "check sprint",
    command: "check sprint",
    make: on("check sprint sprint-01"),
    status: 0,
    says: /^✓ security_review of sprint-01/,
  },
  {
    name: "ledger add-run",
    command: "ledger add-run",
    make: () => {
      const file = join(temp(), "run.json");
      const cache = ["cache_creation_input_tokens", "cache_read_input_tokens"];
      const usage = ones("input_tokens", "output_tokens", ...cache);
      const run = { type: "result", session_id: "r", duration_ms: 1, total_cost_usd: 0, usage };
      writeFileSync(file, JSON.stringify(run));
      return on(`ledger add-run ${file}`, DONE)();
    },
    status: 0,
    says: /^Recorded run r for S-001/,
  },
  {
    name: "ledger add-session",
    command: "ledger add-session",
    make: () => {
      const tokens = ["input_tokens", "output_tokens", "cache_write_tokens", "cache_read_tokens"];
      const external_metadata = { usage: ones(...tokens, "cost_usd") };
      const session = { id: "c", updated_at: "2026-12-03T21:00:27Z", external_metadata };
      const call = on("ledger add-session - --story S-001")();
      return { ...call, input: JSON.stringify(session) };
    },
    status: 0,
    says: /^Recorded session c for S-001/,
  },
  { name: "report", command: "report", make: on("report sprint-01"), status: 0, says: /S-001/ },
  {
    name: "init",
    command: "init",
    make: () => {
      const dir = temp();
      return { args: ["init", "--dir", dir], dir };
    },
    status: 0,
    says: /^created \.sprint\/\n/,
  },
  {
    name: "security audit",
    command: "security audit",
    make: () => {
      const report = JSON.stringify({ auditReportVersion: 2, vulnerabilities: {} });
      const dir = write(temp(), { "report.json": report, "allow.yaml": "allow: []\n" });
      const files = ["--report", join(dir, "report.json"), "--allowlist", join(dir, "allow.yaml")];
      return { args: ["security", "audit", ...files], dir };
    },
    status: 0,
    says: /^✓ /,
  },
  {
    name: "security secrets",
    command: "security secrets",
    make: () => {
      const diff = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-1\n+2\n";
      const dir = write(temp(), { "a.diff": diff });
      return { args: ["security", "secrets", "--diff", join(dir, "a.diff")], dir };
    },
    status: 0,
    says: /^✓ /,
  },
  {
    name: "security deps",
    command: "security deps",
    make: () => {
      const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": {} } });
      const dir = write(temp(), { "package.json": "{}", "package-lock.json": lock });
      return { args: ["security", "deps", "--base", dir, "--head", dir], dir };
    },
    status: 0,
    says: /./,
  },
  {
    name: "security sarif",
    command: "security sarif",
    make: () => {
      const runs = [{ tool: { driver: { name: "d" } }, results: [] }];
      const dir = write(temp(), { "a.sarif": JSON.stringify({ version: "2.1.0", runs }) });
      return { args: ["security", "sarif", "--sarif", dir], dir };
    },
    status: 0,
    says: /^✓ /,
  },
  ...["push", "pull"].flatMap((way): Case[] => [
    {
      name: `sync ${way}, without a token`,
      command: `sync ${way}`,
      make: on(`sync ${way}`),
      status: 1,
      says: /^No GitHub token/,
    },
    {
      // Node's `fetch` refuses port 1 by itself, so this needs no network.
      name: `sync ${way}, and GitHub does not answer`,
      command: `sync ${way}`,
      make: () => ({
        ...on(`sync ${way} --repo a/b`)(),
        env: { GITHUB_TOKEN: "x".repeat(20), GITHUB_API_URL: "http://127.0.0.1:1" },
      }),
      status: 1,
      says: new RegExp(`^spl sync ${way} stopped: [^\\n]*\\nNo write was made\\.\\n$`),
    },
  ]),
  {
    name: "bench validate",
    command: "bench validate",
    make: () => {
      const replica = ["--replica", join(FIXTURE, "replica")];
      return { args: ["bench", "validate", join(FIXTURE, "valid"), ...replica], dir: temp() };
    },
    status: 0,
    says: /^Replica OK/m,
  },
  {
    name: "bench summary",
    command: "bench summary",
    make: () => ({
      args: ["bench", "summary", join(FIXTURE, "replica/results.jsonl")],
      dir: temp(),
    }),
    status: 0,
    says: /./,
  },
  ...Object.entries({
    prepare: ["--condition", "full", "--replica", "1", "--out"],
    run: ["--benchmark"],
    score: ["--benchmark"],
    "check-reference": ["--repo"],
  }).map(
    ([name, options]): Case => ({
      name: `bench ${name}, without its folder`,
      command: `bench ${name}`,
      make: () => {
        const dir = temp();
        const none = join(dir, "none");
        return { args: ["bench", name, none, ...options, none], dir };
      },
      status: 1,
      says: /\bnone\b|SPL_BENCH_MODEL is not set/,
    }),
  ),
];
const CASES = [...NAMED, ...OTHERS];

/** One run of each case, by its name. */
const runs = new Map<string, Run & Loaded>();
beforeAll(async () => {
  await all(CASES, async (c) => {
    const call = c.make();
    runs.set(c.name, await spl(call.args, call));
  });
}, TIMEOUT);

/** What the case `c` loaded, when it did what its name says. */
function loadedBy(c: Case): Loaded {
  const r = runs.get(c.name);
  if (r === undefined) throw new Error(`${c.name} did not run`);
  const about = `${c.name}: ${r.stdout}${r.stderr}`;
  expect(r.status, about).toBe(c.status);
  expect(`${r.stdout}${r.stderr}`, about).toMatch(c.says);
  return r;
}

const inFolder = (files: string[], folder: string) =>
  files.filter((name) => name.startsWith(`dist/${folder}/`));

// ---------------------------------------------------------------------------------------------

describe("S-089 AC1: a command loads only what it uses", () => {
  const PLAIN = ["dist/bench/container.js", "dist/bench/tree.js"];
  /** `expect.js` and what it imports, which the hooks at the end of a turn and a session may load. */
  let atEnd: string[] = [];
  beforeAll(async () => {
    const r = await record([join(ROOT, "dist/bench/expect.js")]);
    expect(r.status, r.stderr).toBe(0);
    atEnd = inFolder(r.files, "bench");
    expect(atEnd).toContain("dist/bench/expect.js");
  }, TIMEOUT);

  function expectOnly({ files, packages }: Loaded, bench: string[]): void {
    expect(files).toContain("dist/cli.js"); // the list is that of the command
    expect(inFolder(files, "sync")).toEqual([]);
    expect(packages).not.toContain("markdown-it");
    expect(inFolder(files, "bench").filter((name) => !bench.includes(name))).toEqual([]);
  }

  for (const [args, says] of [
    ["--version", /^\d+\.\d+\.\d+\S*\n$/],
    ["--help", /^Usage: spl /],
  ] as const)
    it(`spl ${args}`, async () => {
      const r = await spl([args]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(says);
      expectOnly(r, PLAIN);
      for (const folder of ["gates", "hooks", "model", "ledger", "report"])
        expect(inFolder(r.files, folder)).toEqual([]);
    });

  for (const c of NAMED)
    it(`spl ${c.name}`, () => {
      const found = loadedBy(c);
      const ends = ["hook stop", "hook session-end"].includes(c.command);
      expectOnly(found, ends ? [...PLAIN, ...atEnd] : PLAIN);
      if (!c.command.startsWith("hook ")) return;
      for (const folder of ["report", "gates/release", "cli/init"])
        expect(inFolder(found.files, folder)).toEqual([]);
    });

  it("and a command that uses one of those modules loads it", () => {
    const by = (command: string) => loadedBy(CASES.find((c) => c.command === command) as Case);
    expect(inFolder(by("sync push").files, "sync")).not.toEqual([]);
    expect(inFolder(by("report").files, "report")).not.toEqual([]);
    expect(inFolder(by("init").files, "cli/init")).not.toEqual([]);
    expect(inFolder(by("check release").files, "gates/release")).not.toEqual([]);
    expect(by("check release").packages).toContain("markdown-it");
    const bench = inFolder(by("bench summary").files, "bench");
    expect(bench.filter((name) => ![...PLAIN, ...atEnd].includes(name))).not.toEqual([]);
  });
});

describe("S-089 AC2: help and usage errors", () => {
  it(
    "--help prints the help of each command, exits with 0 and loads what --version does",
    async () => {
      await all(commands, async (c) => {
        const r = await spl([...c.words, "--help"]);
        const about = `spl ${[...c.words, "--help"].join(" ")}`;
        expect(r.status, about).toBe(0);
        expect(r.stderr, about).toBe("");
        expect(r.stdout, about).toBe(c.help);
        expect(r.stdout, about).toContain(["Usage: spl", ...c.words].join(" "));
        expect(r.files.sort(), about).toEqual([...version.files].sort());
      });
    },
    TIMEOUT,
  );

  it(
    "an unknown option is commander's error, with exit status 1",
    async () => {
      await all(commands, async (c) => {
        // Commander looks for the options that a command needs first.
        const needed = c.options.filter((o) => o.mandatory).flatMap((o) => [o.long, "x"]);
        const r = await start([CLI, ...c.words, ...needed, "--no-such-option"]);
        const stderr = "error: unknown option '--no-such-option'\n";
        expect(r, `spl ${c.words.join(" ")}`).toEqual({ status: 1, stdout: "", stderr });
      });
    },
    TIMEOUT,
  );

  it(
    "so is a missing argument, and an option that the command needs",
    async () => {
      const lines = commands.flatMap((c): { args: string[]; stderr: string }[] => {
        const needed = c.args.filter((a) => a.required);
        const options = c.options.filter((o) => o.mandatory);
        const given = options.flatMap((o) => [o.long, "x"]);
        const some = needed.map(() => "x");
        return [
          ...needed.map((a, i) => ({
            args: [...c.words, ...some.slice(0, i), ...given],
            stderr: `error: missing required argument '${a.name}'\n`,
          })),
          ...options.map((o, i) => ({
            args: [...c.words, ...some, ...given.slice(0, 2 * i)],
            stderr: `error: required option '${o.flags}' not specified\n`,
          })),
        ];
      });
      expect(lines.length).toBeGreaterThanOrEqual(20);
      await all(lines, async ({ args, stderr }) => {
        const r = await start([CLI, ...args]);
        expect(r, `spl ${args.join(" ")}`).toEqual({ status: 1, stdout: "", stderr });
      });
    },
    TIMEOUT,
  );
});

describe("S-089 AC3: a command of which one of its own modules is missing", () => {
  /** Copies of the build, one for each worker of `all`. */
  const copies: string[] = [];
  beforeAll(() => {
    const filter = (path: string) => !/\.(map|d\.ts)$/.test(path);
    for (let i = 0; i < 4; i++) {
      const copy = join(temp(), "spl");
      cpSync(join(ROOT, "dist"), join(copy, "dist"), { recursive: true, filter });
      for (const name of ["package.json", "templates"])
        cpSync(join(ROOT, name), join(copy, name), { recursive: true });
      symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
      copies.push(copy);
    }
  }, TIMEOUT);

  /** The text of every file below `dir`, but git's. */
  function files(dir: string): Record<string, string> {
    const names = readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
    const kept = names.filter((name) => !/(^|\/)\.git(\/|$)/.test(name));
    return Object.fromEntries(
      kept
        .filter((name) => statSync(join(dir, name)).isFile())
        .map((name) => [name, readFileSync(join(dir, name), "utf8")]),
    );
  }

  /**
   * Runs each case once for each of its own modules, with a build that does not have that module.
   * No run may change a file, so those of a case share their project.
   */
  async function withoutEach(cases: Case[], check: (r: Run, c: Case, about: string) => void) {
    const todo = cases.flatMap((c) => {
      const modules = own(loadedBy(c).files);
      expect(modules, `${c.name} has modules of its own`).not.toEqual([]);
      const call = c.make();
      return modules.map((module) => ({ c, call, module, before: files(call.dir) }));
    });
    await all(todo, async ({ c, call, module, before }, worker) => {
      const copy = copies[worker] as string;
      const file = join(copy, module);
      renameSync(file, `${file}.away`);
      const r = await start([join(copy, "dist/cli.js"), ...call.args], call);
      renameSync(`${file}.away`, file);
      const about = `${c.name}, without ${module}: ${JSON.stringify(r)}`;
      expect(r.stderr, about).toContain(basename(module)); // it says why
      check(r, c, about);
      expect(files(call.dir), about).toEqual(before);
    });
  }

  it(
    "the copies of the build are whole",
    async () => {
      await all(CASES, async (c, worker) => {
        const call = c.make();
        const r = await start([join(copies[worker] as string, "dist/cli.js"), ...call.args], call);
        expect(r.status, `${c.name}: ${r.stderr}`).toBe(c.status);
      });
    },
    TIMEOUT,
  );

  for (const event of ["pre-tool-use", "post-tool-use", "stop"])
    it(
      `spl hook ${event} exits with 2 and says why`,
      async () => {
        const cases = CASES.filter((c) => c.command === `hook ${event}`);
        await withoutEach(cases, (r, _, about) => {
          expect(r.status, about).toBe(2);
          // What a PreToolUse hook prints on stdout is an answer: it can only be to deny the call.
          if (r.stdout === "") return;
          expect(event, about).toBe("pre-tool-use");
          const answer = JSON.parse(r.stdout).hookSpecificOutput;
          expect(answer.permissionDecision, about).toBe("deny");
        });
      },
      TIMEOUT,
    );

  const groups = [...new Set(CASES.map((c) => c.command.split(" ")[0] as string))];
  for (const group of ["hook session-end", ...groups.filter((name) => name !== "hook")])
    it(
      `spl ${group} prints one line on stderr and exits with 1`,
      async () => {
        const cases = CASES.filter((c) => `${c.command} `.startsWith(`${group} `));
        await withoutEach(cases, (r, c, about) => {
          expect(r.status, about).toBe(1);
          expect(r.stdout, about).toBe("");
          expect(r.stderr, about).toMatch(/^[^\n]+\n$/);
          if (c.command !== "hook session-end")
            expect(r.stderr.startsWith(`✗ spl ${c.command}: `), about).toBe(true);
        });
      },
      TIMEOUT,
    );
});

describe("S-089 AC4: createProgram() gives every command at once", () => {
  it("with its description, its options and its arguments", () => {
    expect(commands.filter((c) => c.leaf).length).toBeGreaterThanOrEqual(26);
    const names = commands.map((c) => c.words.join(" "));
    for (const c of CASES) expect(names).toContain(c.command);
    for (const c of commands) {
      const about = `spl ${c.words.join(" ")}`;
      expect(c.description, about).not.toBe("");
      for (const o of c.options) expect(o.description, `${about} ${o.flags}`).not.toBe("");
      for (const a of c.args) expect(a.description, `${about} ${a.name}`).not.toBe("");
    }
  });

  it("without any command's own modules", () => {
    expect(program.files).toContain("dist/program.js");
    expect(own(program.files)).toEqual([]);
    for (const c of CASES) expect(own(loadedBy(c).files), c.name).not.toEqual([]);
    // The packages that read and check a project's files are for the work of a command.
    expect(program.packages).toEqual(["commander"]);
    expect(version.packages).toEqual(["commander"]);
  });
});
