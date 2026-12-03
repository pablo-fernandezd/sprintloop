// Stricter acceptance tests for S-010, written by the pull request's clean-context reviewer
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what
// AC1, AC2 and AC4 already require (with the story Notes), in cases the locked
// S-010.pr-gates.test.ts lets through.
//
// Same set-up as the locked tests: a temp git repository built offline,
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code,
//                                                a shared file under the oracle paths
//          "test(S-042): lock acceptance tests"  the spec commit of S-042
//   topic: branched from main; each case adds the pull request's commits,
// a fake `pull_request` event payload, and `node dist/cli.js check pr --dir <repo>`. The checks
// rest on exit codes and on the numbers the output shows, never on the wording of a message.
// Where a case could fail for an unrelated reason, the same repository is first shown to pass.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const APPROVE = "oracle-change-approved";
const NO_STORY = "no-story";
const STRENGTHEN = (id: string) =>
  `test(${id}): strengthen the oracle with reviewer-written acceptance tests`;

const LOCKED_TEST = "tests/acceptance/S-042.alpha.test.ts";
const LOCKED_FIXTURE = "tests/fixtures/locked/S-042/case-a/in.txt";
const SHARED = "tests/acceptance/shared.ts";
const ORIGINAL_TEST = "it('alpha', () => {});\n";
const ORIGINAL_FIXTURE = "input one\n";
const WEAKENED_TEST = "it.skip('alpha', () => {});\n";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  return gitEnv(dir, {}, ...args);
}

function gitEnv(dir: string, env: Record<string, string>, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-qs-"));
  dirs.push(dir);
  return dir;
}

/** `n` distinct lines of code tagged with `tag`. */
function lines(n: number, tag: string): string {
  let text = "";
  for (let i = 0; i < n; i++) text += `export const ${tag}${i} = ${i};\n`;
  return text;
}

function story(id: string): string {
  return [
    "---",
    `id: ${id}`,
    `title: "Fixture ${id}"`,
    "epic: E1",
    "status: in_progress",
    "risk: low",
    "scope:",
    '  include: ["src/**"]',
    "---",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a, When b, Then c.",
    "",
  ].join("\n");
}

const PROTECTED = ['"tests/acceptance/**"', '"tests/fixtures/locked/**"'];

/** workflow.yaml with the limit and the oracle section (`null` leaves the section out). */
function workflow(limit: string, oracle: string[] | null = PROTECTED): string {
  const section =
    oracle === null
      ? []
      : oracle.length === 0
        ? ["oracle:", "  protected_paths: []"]
        : ["oracle:", "  protected_paths:", ...oracle.map((p) => `    - ${p}`)];
  return [
    "version: 1",
    "states:",
    "  - id: backlog",
    "  - id: in_progress",
    "transitions:",
    "  - { from: backlog, to: in_progress, gates: [] }",
    ...section,
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");
}

/** Writes (string) or deletes (null) files, then commits them with `subject`. */
function commit(
  dir: string,
  subject: string,
  changes: Record<string, string | null>,
  env: Record<string, string> = {},
) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  gitEnv(dir, env, "commit", "-q", "--allow-empty", "-m", subject);
}

interface RepoOptions {
  limit?: string;
  workflow?: string;
}

/** A repository with main (base + S-042 spec commit) and the branch `topic` checked out. */
function repo(options: RepoOptions = {}): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": options.workflow ?? workflow(options.limit ?? "600"),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    "src/core.ts": lines(30, "core"),
    [SHARED]: "export const shared = 1;\n",
  });
  commit(dir, "test(S-042): lock acceptance tests", {
    [LOCKED_TEST]: ORIGINAL_TEST,
    [LOCKED_FIXTURE]: ORIGINAL_FIXTURE,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

interface Pr {
  title?: string;
  body?: string | null;
  labels?: string[];
}

interface Run {
  code: number | null;
  out: string;
}

/** Runs `spl check pr` against `dir` with a pull_request event built from `pr`. */
function check(dir: string, pr: Pr = {}): Run {
  const payload = {
    action: "synchronize",
    number: 7,
    pull_request: {
      number: 7,
      title: pr.title ?? "S-041 fixture change",
      body: pr.body === undefined ? "Fixture body." : pr.body,
      labels: (pr.labels ?? []).map((name) => ({ name })),
      base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
      head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
    },
  };
  const file = join(temp(), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_EVENT_PATH: file, GITHUB_EVENT_NAME: "pull_request" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The number or path as a whole token. */
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);

function passes(r: Run) {
  expect(r.code, r.out).toBe(0);
}
function fails(r: Run) {
  expect(r.code, r.out).toBe(1);
}

/** Merges `branch` into the checked-out branch; on a conflict, keeps `branch`'s side of `keep`. */
function mergeTheirs(dir: string, branch: string, keep: string[], ...flags: string[]) {
  const r = spawnSync("git", ["merge", "-q", "--no-ff", "--no-edit", ...flags, branch], {
    cwd: dir,
    encoding: "utf8",
    env: GIT_ENV,
  });
  if (r.status === 0) return;
  git(dir, "checkout", "--theirs", "--", ...keep);
  git(dir, "add", "--", ...keep);
  git(dir, "commit", "-q", "--no-edit");
}

const OLD_DATE = {
  GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z",
};

describe("S-010 AC1 (strict): locked files changed through merges", () => {
  it("fails when a merged, back-dated commit re-adds a story's locked files with other content", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    passes(check(dir));
    // A sibling of the S-042 spec commit, dated before it, that adds the same files weakened.
    git(dir, "checkout", "-q", "-b", "side", "main~1");
    commit(
      dir,
      "test(S-042): lock acceptance tests",
      { [LOCKED_TEST]: WEAKENED_TEST, [LOCKED_FIXTURE]: ORIGINAL_FIXTURE },
      OLD_DATE,
    );
    git(dir, "checkout", "-q", "topic");
    mergeTheirs(dir, "side", [LOCKED_TEST]);
    expect(readFileSync(join(dir, LOCKED_TEST), "utf8")).toBe(WEAKENED_TEST);
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });

  it("fails the same with an unrelated, back-dated history merged in", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    passes(check(dir));
    git(dir, "checkout", "-q", "--orphan", "other");
    git(dir, "rm", "-rq", "--cached", ".");
    git(dir, "clean", "-fdq");
    commit(
      dir,
      "test(S-042): lock acceptance tests",
      { [LOCKED_TEST]: WEAKENED_TEST, [LOCKED_FIXTURE]: ORIGINAL_FIXTURE },
      OLD_DATE,
    );
    git(dir, "checkout", "-q", "-f", "topic");
    mergeTheirs(dir, "other", [LOCKED_TEST], "--allow-unrelated-histories");
    expect(readFileSync(join(dir, LOCKED_TEST), "utf8")).toBe(WEAKENED_TEST);
    fails(check(dir));
  });

  it("counts a change made and reverted on a side branch merged into the pull request", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    passes(check(dir));
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, "fix(S-041): tweak", { [LOCKED_FIXTURE]: "input two\n" });
    commit(dir, "fix(S-041): undo", { [LOCKED_FIXTURE]: ORIGINAL_FIXTURE });
    git(dir, "checkout", "-q", "topic");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "side");
    fails(check(dir));
  });

  it("counts a change on a side branch that the merge discards", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, "fix(S-041): skip it", { [LOCKED_TEST]: WEAKENED_TEST });
    git(dir, "checkout", "-q", "topic");
    git(dir, "merge", "-q", "-s", "ours", "--no-edit", "side");
    expect(readFileSync(join(dir, LOCKED_TEST), "utf8")).toBe(ORIGINAL_TEST);
    fails(check(dir));
  });

  it("fails when the merge commit itself changes a locked file", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, "feat(S-041): side code", { "src/side.ts": lines(3, "s") });
    git(dir, "checkout", "-q", "topic");
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    git(dir, "merge", "-q", "--no-ff", "--no-commit", "side");
    writeFileSync(join(dir, LOCKED_TEST), WEAKENED_TEST);
    git(dir, "add", "--", LOCKED_TEST);
    git(dir, "commit", "-q", "--no-edit");
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });
});

describe("S-010 AC1 (strict): what counts as locked, and what approves a change", () => {
  it("fails when the pull request unprotects the oracle paths and edits a locked test", () => {
    for (const oracle of [[], ['"tests/other/**"'], ['"tests/fixtures/locked/**"']]) {
      const dir = repo();
      commit(dir, "chore(S-041): workflow", { ".sprint/workflow.yaml": workflow("600", oracle) });
      commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: WEAKENED_TEST });
      fails(check(dir));
    }
  });

  it("fails closed when workflow.yaml has no oracle paths", () => {
    const dir = repo({ workflow: workflow("600", null) });
    commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: WEAKENED_TEST });
    fails(check(dir));
  });

  it("the no-story label does not approve a change to a locked file", () => {
    const dir = repo();
    commit(dir, "fix: tweak", { [LOCKED_TEST]: WEAKENED_TEST });
    fails(check(dir, { title: "ADR 0099: something", body: "No story.", labels: [NO_STORY] }));
  });

  it("only the exact label approves, not one that contains it", () => {
    for (const label of [`not-${APPROVE}`, `${APPROVE}-later`, `${APPROVE}?`]) {
      const dir = repo();
      commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: WEAKENED_TEST });
      fails(check(dir, { labels: [label] }));
    }
  });

  it("fails a protected file that belongs to no story, changed and restored in the PR", () => {
    const dir = repo();
    commit(dir, "refactor(S-041): helper", { [SHARED]: "export const shared = 2;\n" });
    commit(dir, "refactor(S-041): undo", { [SHARED]: "export const shared = 1;\n" });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(SHARED));
  });

  it("fails a locked file deleted and restored in the PR", () => {
    const dir = repo();
    commit(dir, "chore(S-041): drop", { [LOCKED_TEST]: null });
    commit(dir, "chore(S-041): restore", { [LOCKED_TEST]: ORIGINAL_TEST });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });
});

describe("S-010 AC1 (strict): only valid strengthen commits pass without the label", () => {
  it("an ordinary test commit cannot add to a story locked on main", () => {
    const dir = repo();
    commit(dir, "test(S-042): more acceptance tests", {
      "tests/acceptance/S-042.beta.test.ts": "it('beta', () => {});\n",
    });
    fails(check(dir));
  });

  it("a subject that is not exactly the strengthen subject does not count", () => {
    for (const subject of [
      `${STRENGTHEN("S-042")}.`,
      "test(S-042): strengthen the oracle",
      STRENGTHEN("S-041"),
    ]) {
      const dir = repo();
      commit(dir, subject, {
        "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
      });
      fails(check(dir));
    }
  });

  it("a strengthen commit may only add new -strict tests or new fixture folders, alone", () => {
    const cases: Record<string, string>[] = [
      { "tests/acceptance/S-042.beta.test.ts": "it('beta', () => {});\n" },
      { "tests/fixtures/locked/S-042/case-a/extra.txt": "extra\n" },
      { "tests/fixtures/locked/S-042/extra.txt": "extra\n" },
      {
        "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
        "src/feature.ts": lines(2, "f"),
      },
    ];
    for (const files of cases) {
      const dir = repo();
      commit(dir, STRENGTHEN("S-042"), files);
      fails(check(dir));
    }
  });

  it("passes a valid strengthen commit whatever main did to the story's files before the merge base", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    commit(dir, "fix: approved oracle change", { [LOCKED_FIXTURE]: "input approved\n" });
    commit(dir, "revert: approved oracle change", { [LOCKED_FIXTURE]: ORIGINAL_FIXTURE });
    git(dir, "checkout", "-q", "-B", "topic");
    commit(dir, STRENGTHEN("S-042"), {
      "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
    });
    passes(check(dir));
  });
});

describe("S-010 AC2 (strict): the size cannot be hidden", () => {
  it("git attributes added by the pull request do not turn code into one-line binaries", () => {
    for (const attributes of ["*.ts -diff\n", "*.ts binary\n"]) {
      const dir = repo({ limit: "10" });
      commit(dir, "feat(S-041): code", {
        ".gitattributes": attributes,
        "src/feature.ts": lines(11, "f"),
      });
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token("10"));
      expect(r.out).toMatch(token("12"));
    }
  });

  it("a pull request cannot raise the limit it is judged by", () => {
    const dir = repo({ limit: "10" });
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(11, "f") });
    fails(check(dir));
    commit(dir, "chore(S-041): raise the limit", { ".sprint/workflow.yaml": workflow("1000") });
    fails(check(dir));
  });
});

describe("S-010 AC4 (strict): the CI job runs the gates on the PR head and cannot be ignored", () => {
  type Step = { uses?: string; run?: string; with?: Record<string, unknown> } & Record<
    string,
    unknown
  >;
  type Job = { if?: unknown; steps?: Step[] } & Record<string, unknown>;

  function load() {
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
    const action = parse(readFileSync("action/action.yml", "utf8"));
    const jobs = Object.entries(ci.jobs as Record<string, Job>);
    const gateJobs = jobs.filter(([, job]) => (job.steps ?? []).some((s) => s.uses === "./action"));
    expect(gateJobs.length).toBe(1);
    const [, job] = gateJobs[0] as [string, Job];
    const actionSteps = ((action.runs as { steps?: Step[] }).steps ?? []) as Step[];
    return { job, actionSteps };
  }

  it("keeps event text out of every shell command of the gate job", () => {
    const { job } = load();
    const scripts = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(scripts).not.toMatch(/\$\{\{\s*github\.event/);
    expect(scripts).not.toMatch(/\$\{\{\s*github\.head_ref/);
  });

  it("a failing gate fails the job: no continue-on-error, no ignored exit code", () => {
    const { job, actionSteps } = load();
    expect(job["continue-on-error"] ?? false).toBe(false);
    for (const step of [...(job.steps ?? []), ...actionSteps]) {
      expect(step["continue-on-error"] ?? false).toBe(false);
    }
    const gate = actionSteps.find((s) => /\bcheck\s+pr\b/.test(s.run ?? ""));
    expect(gate?.run).toBeDefined();
    expect(gate?.run).not.toMatch(/\|\||;\s*(true|exit\s+0)\b|set\s+\+e/);
  });

  it("runs on every pull_request event and checks out the PR head, not the base", () => {
    const { job } = load();
    if (job.if !== undefined) {
      const cond = String(job.if)
        .replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, "")
        .replace(/"/g, "'")
        .trim();
      expect(cond).toBe("github.event_name == 'pull_request'");
    }
    const checkout = (job.steps ?? []).find((s) => s.uses?.startsWith("actions/checkout@"));
    const ref = checkout?.with?.ref;
    if (ref !== undefined) expect(String(ref)).toMatch(/github\.event\.pull_request\.head\.sha/);
  });
});
