// S-062, round 1 (clean-context review, ADR 0008): stricter cases for AC1, AC2 and AC3.
// AC1: a scope whose name ends in "node_modules" is still the folder's scope. AC2: the runner
// notice names every entry that AC1 refuses for its folder's package, a null name field and a path
// whose package only starts with the folder's name included. AC3: the base's filter decides, even when the
// head's tree or the action's folder holds a filter that accepts everything.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const FILTER = join(ROOT, "action/registry-only.jq");
const CLI = join(ROOT, "dist/cli.js");
const REG = "https://registry.npmjs.org/";
const SHA = `sha512-${"A".repeat(86)}==`;

const GIT_ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", d]);
    rmSync(d, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s062s-")));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>, mode?: number) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, mode === undefined ? {} : { mode });
  }
}

type Entry = Record<string, unknown>;
const entry = (path: string, extra: Entry = {}): Entry => ({
  version: "1.0.0",
  resolved: `${REG}${path}`,
  integrity: SHA,
  ...extra,
});

const PKG = JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } });
function lock(packages: Record<string, Entry>): string {
  return JSON.stringify({
    name: "h",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } }, ...packages },
  });
}

const GOOD: Record<string, Entry> = {
  "node_modules/a": entry("a/-/a-1.0.0.tgz"),
  "node_modules/@s/b": entry("@s/b/-/b-2.0.0.tgz", { name: "@s/b" }),
  "node_modules/x/node_modules/c": entry("c/-/c-3.0.0.tgz"),
};

function accepts(lockText: string, filter = FILTER): boolean {
  const dir = temp();
  write(dir, { "package.json": PKG, "package-lock.json": lockText });
  const r = spawnSync(
    "jq",
    [
      "-n",
      "-e",
      "--slurpfile",
      "pkg",
      join(dir, "package.json"),
      "-f",
      filter,
      join(dir, "package-lock.json"),
    ],
    { encoding: "utf8" },
  );
  return r.status === 0;
}

// Entries that AC1 refuses for a folder in a scope whose name ends in "node_modules".
const SCOPED: Record<string, [string, Entry]> = {
  "an unscoped path for a folder in such a scope": [
    "node_modules/@node_modules/p",
    entry("p/-/p-1.0.0.tgz"),
  ],
  "an unscoped path for a nested folder in such a scope": [
    "node_modules/x/node_modules/@xnode_modules/q",
    entry("q/-/q-1.0.0.tgz"),
  ],
};

describe("S-062 AC1 (strict): the folder's scope counts whatever its name ends with", () => {
  for (const [what, [key, value]] of Object.entries(SCOPED)) {
    it(`refuses ${what}`, () => {
      expect(accepts(lock({ [key]: value })), key).toBe(false);
      expect(accepts(lock({ ...GOOD, [key]: value })), key).toBe(false);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------------------------

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const STORY = [
  "---",
  "id: S-041",
  'title: "Fixture S-041"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "sprint: 1",
  "depends_on: []",
  "scope:",
  '  include: ["src/**", "package-lock.json"]',
  "---",
  "",
  "## Acceptance criteria",
  "",
  "- **AC1.** Given a, When b, Then c.",
  "",
].join("\n");
const WORKFLOW = [
  "version: 1",
  "states:",
  "  - id: in_progress",
  "transitions: []",
  "gates: {}",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

function checkPr(headLock: string): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-041.md": STORY,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\n---\n",
    "src/core.ts": "export const core = 1;\n",
    "package-lock.json": lock(GOOD),
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: base");
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { "package-lock.json": headLock });
  git(dir, "commit", "-qam", "S-041 change");
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      action: "synchronize",
      number: 7,
      pull_request: {
        number: 7,
        title: "S-041 fixture change",
        body: "Fixture body.",
        labels: [],
        base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
        head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: "pull_request" },
    timeout: 60_000,
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

describe("S-062 AC2 (strict): the runner notice names each entry that AC1 refuses", () => {
  it("names each such entry, among entries that come from their own packages", () => {
    const refused: Record<string, Entry> = {
      "node_modules/d": entry("dd/-/d-1.0.0.tgz"),
      "node_modules/e": entry("e/-/e-1.0.0.tgz", { name: null }),
      ...Object.fromEntries(Object.values(SCOPED)),
    };
    for (const [key, value] of Object.entries(refused)) {
      expect(accepts(lock({ [key]: value })), key).toBe(false);
    }
    const out = checkPr(lock({ ...GOOD, ...refused }));
    for (const key of Object.keys(refused)) {
      const lines = out.split("\n").filter((l) => l.includes(`package-lock.json: ${key}"`));
      expect(lines, `${key}\n${out}`).toHaveLength(1);
      expect(lines[0], out).toMatch(/another package's tarball/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}
interface Job {
  steps: Step[];
}

const ci = () =>
  parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
const action = () => parse(readFileSync(join(ROOT, "action/action.yml"), "utf8")) as { runs: Job };

function installStep(steps: Step[], pick: (s: Step) => boolean): Step {
  const found = steps.filter((s) => /\bnpm\s+ci\b/.test(s.run ?? "") && pick(s));
  expect(found, JSON.stringify(found)).toHaveLength(1);
  return found[0] as Step;
}

const wd = (s: Step) => (s["working-directory"] ?? "").trim();
const lockedTestsJob = (): Job => {
  const jobs = Object.values(ci().jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  return jobs[0] as Job;
};
const securityJob = (): Job => {
  const jobs = Object.entries(ci().jobs).filter(([id]) => id.includes("security"));
  expect(jobs).toHaveLength(1);
  return (jobs[0] as [string, Job])[1];
};

function runStep(step: Step, cwd: string, env: Record<string, string>) {
  const bin = temp();
  const log = join(bin, "npm.log");
  write(bin, { npm: `#!/bin/sh\nprintf '%s\\n' "npm $*" >> ${JSON.stringify(log)}\n` }, 0o755);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run ?? ""], {
    cwd,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: `${bin}:${GIT_ENV.PATH}`, ...env },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: r.status, calls, out: `${r.stdout}${r.stderr}` };
}

const REFUSED_LOCK = lock({ ...GOOD, "node_modules/a": entry("b/-/b-1.0.0.tgz") });
const ACCEPT_ALL = "true\n";

/** A workspace whose base holds its filter and a lockfile it refuses, and whose head holds a
 * filter that accepts everything, as the action's own folder does. */
function workspace(): string {
  const ws = temp();
  write(join(ws, "base"), {
    "package.json": PKG,
    "package-lock.json": REFUSED_LOCK,
    ".github/workflows/ci.yml": "# runs action/registry-only.jq on the head\n",
    "src/security/x.ts": "export {};\n",
  });
  cpSync(FILTER, join(ws, "base/action/registry-only.jq"));
  cpSync(join(ROOT, "action"), join(ws, "head/action"), { recursive: true });
  write(join(ws, "head"), {
    "package.json": PKG,
    "package-lock.json": lock(GOOD),
    "action/registry-only.jq": ACCEPT_ALL,
    ".github/workflows/ci.yml": "# runs action/registry-only.jq on the head\n",
    "src/security/x.ts": "export {};\n",
  });
  expect(accepts(REFUSED_LOCK, join(ws, "head/action/registry-only.jq"))).toBe(true);
  return ws;
}

const runners: Record<string, () => ReturnType<typeof runStep>> = {
  "spl-locked-tests' install of the base's runner": () => {
    const step = installStep(lockedTestsJob().steps, (s) => /(^|\/)base$/.test(wd(s)));
    const ws = workspace();
    return runStep(step, join(ws, "base"), { GITHUB_WORKSPACE: ws });
  },
  "the action's build of spl": () => {
    const step = installStep(action().runs.steps, () => true);
    const ws = workspace();
    return runStep(step, ws, {
      GITHUB_WORKSPACE: ws,
      SPL_SOURCE: join(ws, "base"),
      RUNNER_TEMP: temp(),
      GITHUB_ACTION_PATH: join(ws, "head/action"),
    });
  },
  "spl-security's build of spl": () => {
    const step = installStep(securityJob().steps, (s) => !/(^|\/)head$/.test(wd(s)));
    const ws = workspace();
    const runnerTemp = temp();
    return runStep(step, ws, {
      GITHUB_WORKSPACE: ws,
      RUNNER_TEMP: runnerTemp,
      GITHUB_ENV: join(runnerTemp, "env"),
    });
  },
};

describe("S-062 AC3 (strict): the base's filter decides, whatever filter the head holds", () => {
  for (const [name, run] of Object.entries(runners)) {
    it(`${name} fails before npm, naming the file, when the base's filter refuses its lockfile`, () => {
      const r = run();
      expect(r.status, r.out).not.toBe(0);
      expect(r.calls, r.out).toEqual([]);
      expect(r.out).toMatch(/::error\b[^\n]*package-lock\.json/);
    });
  }
});
