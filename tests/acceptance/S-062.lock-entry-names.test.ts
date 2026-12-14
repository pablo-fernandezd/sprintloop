// S-062: a lock entry is installed only from the package that its folder names.
// AC1 runs action/registry-only.jq on lockfiles and the spl-locked-tests job's install of the
// head; AC2 runs `node dist/cli.js check pr` on a temp repository; AC3 runs the scripts of the
// three steps that install the base, with a stub npm; AC4 runs the filter on this repository.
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s062-")));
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

// Entries the filter accepts, each under the path of the package its folder names.
const GOOD: Record<string, Entry> = {
  "node_modules/a": entry("a/-/a-1.0.0.tgz"),
  "node_modules/@s/b": entry("@s/b/-/b-2.0.0.tgz", { name: "@s/b" }),
  "node_modules/x/node_modules/c": entry("c/-/c-3.0.0.tgz"),
  "node_modules/x/node_modules/@s/b": entry("@s/b/-/b-1.0.0.tgz", { name: "@s/b" }),
  // Only the path's package counts, not the tarball's file name.
  "node_modules/tool-y": entry("tool-y/-/x-1.0.0.tgz", { name: "tool-y" }),
};

function filter(lockText: string, pkgText = PKG): { ok: boolean; out: string } {
  const dir = temp();
  write(dir, { "package.json": pkgText, "package-lock.json": lockText });
  const r = spawnSync(
    "jq",
    [
      "-n",
      "-e",
      "--slurpfile",
      "pkg",
      join(dir, "package.json"),
      "-f",
      FILTER,
      join(dir, "package-lock.json"),
    ],
    { encoding: "utf8" },
  );
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}

// Entries the filter refuses: another package's path, or a name field of another package.
const BAD: Record<string, [string, Entry]> = {
  "another package's path": ["node_modules/a", entry("b/-/b-1.0.0.tgz")],
  "a path whose package starts with the folder's": ["node_modules/a", entry("ab/-/a-1.0.0.tgz")],
  "a path whose package the folder's starts with": ["node_modules/ab", entry("a/-/ab-1.0.0.tgz")],
  "a path with a dot where the folder has another character": [
    "node_modules/a.b",
    entry("axb/-/a.b-1.0.0.tgz"),
  ],
  "a path in another scope": ["node_modules/@s/b", entry("@t/b/-/b-1.0.0.tgz")],
  "an unscoped path for a scoped folder": ["node_modules/@s/b", entry("b/-/b-1.0.0.tgz")],
  "a scoped path for an unscoped folder": ["node_modules/b", entry("@s/b/-/b-1.0.0.tgz")],
  "the parent's path for a nested folder": [
    "node_modules/x/node_modules/c",
    entry("x/-/c-1.0.0.tgz"),
  ],
  "the first folder's path for a nested folder": [
    "node_modules/c/node_modules/x",
    entry("c/-/x-1.0.0.tgz"),
  ],
  "another scope's path for a nested scoped folder": [
    "node_modules/x/node_modules/@s/b",
    entry("@s/x/-/b-1.0.0.tgz"),
  ],
  "a name field of another package": ["node_modules/a", entry("a/-/a-1.0.0.tgz", { name: "b" })],
  "a name field without the folder's scope": [
    "node_modules/@s/b",
    entry("@s/b/-/b-1.0.0.tgz", { name: "b" }),
  ],
  "a name field of the parent for a nested folder": [
    "node_modules/x/node_modules/c",
    entry("c/-/c-1.0.0.tgz", { name: "x" }),
  ],
  "a null name field": ["node_modules/a", entry("a/-/a-1.0.0.tgz", { name: null })],
};

describe("S-062 AC1: registry-only.jq accepts an entry only from the package its folder names", () => {
  it("accepts entries under their own package's path, scoped and nested ones included", () => {
    const r = filter(lock(GOOD));
    expect(r.ok, r.out).toBe(true);
    for (const [key, value] of Object.entries(GOOD)) {
      expect(filter(lock({ [key]: value })).ok, key).toBe(true);
    }
  });

  for (const [name, [key, value]] of Object.entries(BAD)) {
    it(`refuses ${name}`, () => {
      expect(filter(lock({ [key]: value })).ok, key).toBe(false);
      // One such entry among accepted ones refuses the whole file.
      expect(filter(lock({ ...GOOD, [key]: value })).ok, key).toBe(false);
    });
  }

  it("still refuses an entry under its own package's path that breaks an earlier rule", () => {
    for (const resolved of [
      `${REG}a/-/a-1.0.0.tgz\n`,
      `${REG}a/-/a-1.0.0.tar`,
      `${REG}a/-/../a/-/a-1.0.0.tgz`,
      "https://registry.example.invalid/a/-/a-1.0.0.tgz",
    ]) {
      expect(filter(lock({ "node_modules/a": entry("", { resolved }) })).ok, resolved).toBe(false);
    }
  });
});

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  "working-directory"?: string;
  with?: Record<string, string>;
}
interface Job {
  steps: Step[];
}

const ci = () =>
  parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
const action = () => parse(readFileSync(join(ROOT, "action/action.yml"), "utf8")) as { runs: Job };

/** The one step that runs `npm ci` among `steps` and passes `pick`. */
function installStep(steps: Step[], pick: (s: Step) => boolean): Step {
  const found = steps.filter((s) => /\bnpm\s+ci\b/.test(s.run ?? "") && pick(s));
  expect(found, JSON.stringify(found)).toHaveLength(1);
  return found[0] as Step;
}

const lockedTestsJob = (): Job => {
  const jobs = Object.values(ci().jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  return jobs[0] as Job;
};
const securityJob = (): Job => {
  const jobs = Object.entries(ci().jobs).filter(([id]) => id.includes("security"));
  expect(jobs.map(([id]) => id)).toHaveLength(1);
  return (jobs[0] as [string, Job])[1];
};

const wd = (s: Step) => (s["working-directory"] ?? "").trim();

/** Runs a step's script with bash as GitHub's runner does, with an npm that only logs. */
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

const BAD_LOCK = lock({ ...GOOD, "node_modules/a": entry("b/-/b-1.0.0.tgz") });
const BAD_NAME_LOCK = lock({
  ...GOOD,
  "node_modules/@s/b": entry("@s/b/-/b-2.0.0.tgz", { name: "@t/b" }),
});

describe("S-062 AC1: spl-locked-tests installs nothing from such a lockfile", () => {
  const step = () => installStep(lockedTestsJob().steps, (s) => /(^|\/)head$/.test(wd(s)));
  const run = (lockText: string) => {
    const head = temp();
    write(head, { "package.json": PKG, "package-lock.json": lockText });
    return runStep(step(), head, { SPL_RUNNER_BASE: ROOT });
  };

  it("installs a lockfile whose entries come from their own packages", () => {
    const r = run(lock(GOOD));
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatch(/^npm ci\b/);
  });

  for (const [name, text] of [
    ["another package's path", BAD_LOCK],
    ["another package's name", BAD_NAME_LOCK],
  ]) {
    it(`fails before npm runs when an entry has ${name}`, () => {
      const r = run(text as string);
      expect(r.status, r.out).not.toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.out).toMatch(/::error\b/);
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

function checkPr(headLock: string): { code: number | null; out: string } {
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
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const named = (out: string, key: string) =>
  out.split("\n").filter((l) => l.includes(`package-lock.json: ${key}"`));

describe("S-062 AC2: spl check pr names an entry of another package in its runner notice", () => {
  it("names each entry whose path or name is another package's, and no other entry", () => {
    const r = checkPr(
      lock({
        ...GOOD,
        "node_modules/a": entry("b/-/b-1.0.0.tgz"),
        "node_modules/@s/b": entry("@s/b/-/b-2.0.0.tgz", { name: "@t/b" }),
        "node_modules/x/node_modules/c": entry("x/-/c-3.0.0.tgz"),
        "node_modules/d": entry("d/-/d-1.0.0.tgz", { name: "e" }),
      }),
    );
    for (const key of [
      "node_modules/a",
      "node_modules/@s/b",
      "node_modules/x/node_modules/c",
      "node_modules/d",
    ]) {
      const lines = named(r.out, key);
      expect(lines, `${key}\n${r.out}`).toHaveLength(1);
      expect(lines[0], r.out).toMatch(/another package's tarball/);
    }
    for (const key of ["node_modules/x/node_modules/@s/b", "node_modules/tool-y"]) {
      expect(named(r.out, key), `${key}\n${r.out}`).toEqual([]);
    }
  });

  it("names nothing when every entry comes from its own package", () => {
    const r = checkPr(lock({ ...GOOD, "node_modules/d": entry("d/-/d-1.0.0.tgz", { name: "d" }) }));
    expect(r.out).not.toMatch(/another package's tarball/);
    expect(r.out).not.toMatch(/package-lock\.json: node_modules/);
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

/** A base checkout whose workflows run the filter, with the filter and the given lockfile. */
function base(dir: string, lockText: string | null, withFilter = true) {
  write(dir, {
    "package.json": PKG,
    ".github/workflows/ci.yml": "# runs action/registry-only.jq on the head\n",
    "src/security/x.ts": "export {};\n",
    ...(lockText === null ? {} : { "package-lock.json": lockText }),
  });
  if (withFilter) cpSync(FILTER, join(dir, "action/registry-only.jq"));
}

type Runner = (lockText: string | null, withFilter?: boolean) => ReturnType<typeof runStep>;

const runners: Record<string, Runner> = {
  "spl-locked-tests' install of the base's runner": (lockText, withFilter) => {
    const step = installStep(lockedTestsJob().steps, (s) => /(^|\/)base$/.test(wd(s)));
    const ws = temp();
    base(join(ws, "base"), lockText, withFilter);
    return runStep(step, join(ws, "base"), {});
  },
  "the action's build of spl": (lockText, withFilter) => {
    const step = installStep(action().runs.steps, () => true);
    const ws = temp();
    const runnerTemp = temp();
    base(join(ws, "base"), lockText, withFilter);
    cpSync(join(ROOT, "action"), join(ws, "head-action"), { recursive: true });
    return runStep(step, ws, {
      SPL_SOURCE: join(ws, "base"),
      RUNNER_TEMP: runnerTemp,
      GITHUB_ACTION_PATH: join(ws, "head-action"),
    });
  },
  "spl-security's build of spl": (lockText, withFilter) => {
    const step = installStep(securityJob().steps, (s) => !/(^|\/)head$/.test(wd(s)));
    const ws = temp();
    const runnerTemp = temp();
    base(join(ws, "base"), lockText, withFilter);
    write(join(ws, "head"), { "package.json": PKG });
    return runStep(step, ws, { RUNNER_TEMP: runnerTemp, GITHUB_ENV: join(runnerTemp, "env") });
  },
};

describe("S-062 AC3: the steps that install the base check it with the base's filter first", () => {
  for (const [name, run] of Object.entries(runners)) {
    it(`${name} installs a base whose lockfile passes`, () => {
      const r = run(lock(GOOD));
      expect(r.status, r.out).toBe(0);
      expect(r.calls[0], r.out).toMatch(/^npm ci\b/);
    });

    for (const [what, text] of [
      ["another package's path", BAD_LOCK],
      ["another package's name", BAD_NAME_LOCK],
    ]) {
      it(`${name} fails before npm, naming the file, when an entry has ${what}`, () => {
        const r = run(text as string);
        expect(r.status, r.out).not.toBe(0);
        expect(r.calls, r.out).toEqual([]);
        expect(r.out).toMatch(/::error\b[^\n]*package-lock\.json/);
      });
    }

    it(`${name} fails before npm when the base's lockfile cannot be checked`, () => {
      const r = run(lock(GOOD), false);
      expect(r.status, r.out).not.toBe(0);
      expect(r.calls, r.out).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC4
// ---------------------------------------------------------------------------------------------

describe("S-062 AC4: this repository's lockfile passes the filter unchanged", () => {
  it("accepts this repository's package.json and package-lock.json", () => {
    const r = filter(
      readFileSync(join(ROOT, "package-lock.json"), "utf8"),
      readFileSync(join(ROOT, "package.json"), "utf8"),
    );
    expect(r.ok, r.out).toBe(true);
  });

  it("has every entry under the path of the package its folder names", () => {
    const packages = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"))
      .packages as Record<string, Entry>;
    const keys = Object.keys(packages).filter((k) => k !== "");
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
      expect(String(packages[key]?.resolved), key).toMatch(
        new RegExp(`^${REG.replace(/[.]/g, "[.]")}${name.replace(/[.]/g, "[.]")}/-/`),
      );
    }
  });
});
