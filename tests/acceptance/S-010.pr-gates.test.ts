// Acceptance tests for S-010: the deterministic pull request gates (`spl check pr`) and the
// `spl-gates` action that runs them in CI.
// Locked oracle: do not edit after the spec commit.
//
// Each test builds a temp git repository offline:
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code,
//                                                a shared file under the oracle paths
//          "test(S-042): lock acceptance tests"  the spec commit of S-042
//   topic: branched from main; each case adds the pull request's commits.
// and a fake `pull_request` event payload (GITHUB_EVENT_PATH) with the title, body, labels and
// base sha. The CLI runs as `node dist/cli.js check pr --dir <repo>`.
//
// The checks rest on exit codes, on which paths appear in the output and on the numbers the
// output shows, never on the wording of a message.
//
// Decisions pinned here (see the story Notes):
//   - a story's own spec commit in the pull request, and a valid strengthen commit (ADR 0008),
//     pass without the label; any other change to a file locked on main or earlier in the
//     pull request, and any change to a protected file that belongs to no story, needs the
//     exact label `oracle-change-approved`;
//   - size: code only (ADR 0009), merge base to HEAD, added + deleted lines, renames count as
//     delete + add, a binary file counts as one line, exactly the limit passes;
//   - story: an existing `S-NNN` in the title or on a `Story: S-NNN` body line; the label
//     `no-story` passes visibly;
//   - a shallow clone fails closed.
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
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-q-"));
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

function workflow(limit: string): string {
  return [
    "version: 1",
    "states:",
    "  - id: backlog",
    "  - id: in_progress",
    "transitions:",
    "  - { from: backlog, to: in_progress, gates: [] }",
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");
}

/** Writes (string or Buffer) or deletes (null) files, then commits them with `subject`. */
function commit(dir: string, subject: string, changes: Record<string, string | Buffer | null>) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

interface RepoOptions {
  limit?: string;
  /** Extra files in the base commit on main. */
  base?: Record<string, string | Buffer>;
}

/** A repository with main (base + S-042 spec commit) and the branch `topic` checked out. */
function repo(options: RepoOptions = {}): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(options.limit ?? "600"),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    "src/core.ts": lines(30, "core"),
    [SHARED]: "export const shared = 1;\n",
    ...(options.base ?? {}),
  });
  commit(dir, "test(S-042): lock acceptance tests", {
    [LOCKED_TEST]: "it('alpha', () => {});\n",
    [LOCKED_FIXTURE]: "input one\n",
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

interface Pr {
  title?: string;
  body?: string | null;
  labels?: string[];
  /** Defaults to the tip of main. */
  base?: string;
}

interface Run {
  code: number | null;
  out: string;
}

function event(dir: string, pr: Pr): string {
  const payload = {
    action: "synchronize",
    number: 7,
    pull_request: {
      number: 7,
      title: pr.title ?? "S-041 fixture change",
      body: pr.body === undefined ? "Fixture body." : pr.body,
      labels: (pr.labels ?? []).map((name) => ({ name })),
      base: { ref: "main", sha: pr.base ?? git(dir, "rev-parse", "main").trim() },
      head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
    },
  };
  const file = join(temp(), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

function runCli(dir: string, env: Record<string, string | undefined>): Run {
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Runs `spl check pr` against `dir` with a pull_request event built from `pr`. */
function check(dir: string, pr: Pr = {}): Run {
  return runCli(dir, { GITHUB_EVENT_PATH: event(dir, pr), GITHUB_EVENT_NAME: "pull_request" });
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

describe("S-010 AC1: locked acceptance tests", () => {
  it("passes a pull request that touches no oracle file", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    passes(check(dir));
  });

  it("fails when a test locked on main is modified without the label, and names only it", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: "it('alpha', () => { /* x */ });\n" });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
    expect(r.out).not.toMatch(token(LOCKED_FIXTURE));
    expect(r.out).not.toMatch(token(SHARED));
  });

  it("fails when a locked fixture is modified or a locked file deleted", () => {
    const fixture = repo();
    commit(fixture, "fix(S-041): data", { [LOCKED_FIXTURE]: "input two\n" });
    const r1 = check(fixture);
    fails(r1);
    expect(r1.out).toMatch(token(LOCKED_FIXTURE));

    const deleted = repo();
    commit(deleted, "chore(S-041): drop", { [LOCKED_TEST]: null });
    const r2 = check(deleted);
    fails(r2);
    expect(r2.out).toMatch(token(LOCKED_TEST));
  });

  it("passes the same modification with the exact label, and still lists the file", () => {
    const dir = repo();
    commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: "it('alpha', () => { /* x */ });\n" });
    const r = check(dir, { labels: ["bug", APPROVE] });
    passes(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });

  it("ignores labels with another case or another name", () => {
    for (const label of ["Oracle-Change-Approved", "ORACLE-CHANGE-APPROVED", "oracle-change"]) {
      const dir = repo();
      commit(dir, "fix(S-041): tweak", { [LOCKED_TEST]: "it('alpha', () => { /* x */ });\n" });
      fails(check(dir, { labels: [label] }));
    }
  });

  it("counts a change made and reverted inside the pull request", () => {
    const dir = repo();
    commit(dir, "fix(S-041): tweak", { [LOCKED_FIXTURE]: "input two\n" });
    commit(dir, "fix(S-041): undo", { [LOCKED_FIXTURE]: "input one\n" });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_FIXTURE));
  });

  it("passes the story's own spec commit inside the pull request without the label", () => {
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
      "tests/fixtures/locked/S-041/case-b/in.txt": "b\n",
    });
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    passes(check(dir));
  });

  it("fails when a file locked by an earlier commit of the pull request changes", () => {
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
    });
    commit(dir, "feat(S-041): code", {
      "src/feature.ts": lines(5, "f"),
      "tests/acceptance/S-041.beta.test.ts": "it.skip('beta', () => {});\n",
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("tests/acceptance/S-041.beta.test.ts"));
    expect(r.out).not.toMatch(token(LOCKED_TEST));
  });

  it("passes valid strengthen commits without the label, for a story locked on main or in the PR", () => {
    const onMain = repo();
    commit(onMain, STRENGTHEN("S-042"), {
      "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
      "tests/fixtures/locked/S-042/case-z/in.txt": "z\n",
    });
    passes(check(onMain));

    const inPr = repo();
    commit(inPr, "test(S-041): lock acceptance tests", {
      "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
    });
    commit(inPr, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    commit(inPr, STRENGTHEN("S-041"), {
      "tests/acceptance/S-041.beta-strict.test.ts": "it('strict', () => {});\n",
    });
    passes(check(inPr));
  });

  it("fails a commit with the strengthen subject that edits an existing locked file", () => {
    const dir = repo();
    commit(dir, STRENGTHEN("S-042"), {
      "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
      [LOCKED_TEST]: "it.skip('alpha', () => {});\n",
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });

  it("fails a new file in a story's locked area added by an ordinary commit", () => {
    const dir = repo();
    commit(dir, "feat(S-041): extra", {
      "tests/acceptance/S-042.gamma.test.ts": "it('gamma', () => {});\n",
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("tests/acceptance/S-042.gamma.test.ts"));
  });

  it("judges from the merge base: an approved change already on main does not fail later PRs", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    commit(dir, "fix: approved oracle change", { [LOCKED_FIXTURE]: "input approved\n" });
    git(dir, "checkout", "-q", "-B", "topic");
    commit(dir, STRENGTHEN("S-042"), {
      "tests/acceptance/S-042.alpha-strict.test.ts": "it('strict', () => {});\n",
    });
    passes(check(dir));
  });

  it("treats protected files that belong to no story as locked", () => {
    const edited = repo();
    commit(edited, "refactor(S-041): helper", { [SHARED]: "export const shared = 2;\n" });
    const r1 = check(edited);
    fails(r1);
    expect(r1.out).toMatch(token(SHARED));
    passes(check(edited, { labels: [APPROVE] }));

    const added = repo();
    commit(added, "feat(S-041): fixture", { "tests/fixtures/locked/common/data.txt": "d\n" });
    const r2 = check(added);
    fails(r2);
    expect(r2.out).toMatch(token("tests/fixtures/locked/common/data.txt"));
  });
});

describe("S-010 AC2: pull request size", () => {
  it("passes exactly the limit and fails one line above, showing the limit and the size", () => {
    for (const limit of [37, 52]) {
      const at = repo({ limit: String(limit) });
      commit(at, "feat(S-041): code", { "src/feature.ts": lines(limit, "f") });
      passes(check(at));

      const over = repo({ limit: String(limit) });
      commit(over, "feat(S-041): code", { "src/feature.ts": lines(limit + 1, "f") });
      const r = check(over);
      fails(r);
      expect(r.out).toMatch(token(String(limit)));
      expect(r.out).toMatch(token(String(limit + 1)));
    }
  });

  it("reads the limit from workflow.yaml: 600 passes 600 lines", () => {
    const dir = repo({ limit: "600" });
    commit(dir, "feat(S-041): code", {
      "src/a.ts": lines(400, "a"),
      "src/b.ts": lines(200, "b"),
    });
    passes(check(dir));
    commit(dir, "feat(S-041): one more", { "src/c.ts": lines(1, "c") });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("601"));
  });

  it("counts code only and reports the excluded lines separately", () => {
    const dir = repo({ limit: "10" });
    commit(dir, "feat(S-041): code and the rest", {
      "src/feature.ts": lines(10, "f"),
      "tests/unit/feature.test.ts": lines(101, "t"),
      "tests/acceptance/S-041.beta.test.ts": lines(13, "s"),
      "docs/guide.md": lines(202, "d"),
      "README.md": lines(7, "r"),
      ".sprint/notes.md": lines(44, "n"),
      "package-lock.json": lines(31, "l"),
    });
    const r = check(dir);
    passes(r);
    expect(r.out).toMatch(token("10"));
    expect(r.out).toMatch(token(String(101 + 13 + 202 + 7 + 44 + 31)));
  });

  it("counts plugin Markdown, templates, nested Markdown, config and workflows as code", () => {
    const cases: Record<string, string> = {
      "plugin/agents/helper.md": lines(11, "p"),
      "templates/sprint/x.yaml": lines(11, "y"),
      "src/notes/README.md": lines(11, "m"),
      "package.json": lines(11, "j"),
      ".github/workflows/extra.yml": lines(11, "w"),
      "docs.ts": lines(11, "x"),
    };
    for (const [path, content] of Object.entries(cases)) {
      const dir = repo({ limit: "10" });
      commit(dir, "feat(S-041): code", { [path]: content });
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token("11"));
    }
  });

  it("counts deleted lines, and both sides of a changed line", () => {
    const deleted = repo({ limit: "29" });
    commit(deleted, "refactor(S-041): drop core", { "src/core.ts": null });
    const r1 = check(deleted);
    fails(r1);
    expect(r1.out).toMatch(token("30"));

    const edited = repo({ limit: "3" });
    const core = lines(30, "core").replace("core0 = 0", "core0 = 100").replace("core1 = 1", "x=1");
    commit(edited, "fix(S-041): edit", { "src/core.ts": core });
    const r2 = check(edited);
    fails(r2);
    expect(r2.out).toMatch(token("4"));
  });

  it("counts a rename as a deletion plus an addition", () => {
    const dir = repo({ limit: "50" });
    git(dir, "mv", "src/core.ts", "src/moved.ts");
    git(dir, "commit", "-q", "-m", "refactor(S-041): move");
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("60"));
  });

  it("counts a binary file as one line and names it", () => {
    const binary = Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 10, 0]);
    const one = repo({ limit: "1" });
    commit(one, "feat(S-041): asset", { "src/blob.bin": binary });
    const r1 = check(one);
    passes(r1);
    expect(r1.out).toMatch(token("src/blob.bin"));

    const two = repo({ limit: "1" });
    commit(two, "feat(S-041): asset", { "src/blob.bin": binary, "src/x.ts": lines(1, "x") });
    const r2 = check(two);
    fails(r2);
    expect(r2.out).toMatch(token("2"));
  });

  it("diffs from the merge base: commits that main gained later do not count", () => {
    const dir = repo({ limit: "10" });
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(8, "f") });
    git(dir, "checkout", "-q", "main");
    commit(dir, "feat: big change on main", { "src/main-only.ts": lines(300, "m") });
    git(dir, "checkout", "-q", "topic");
    passes(check(dir));
  });

  it("fails closed when the limit is missing or not a positive integer", () => {
    for (const limit of ["0", "-5", "six hundred", "12.5", "null"]) {
      const dir = repo({ limit });
      commit(dir, "feat(S-041): code", { "src/feature.ts": lines(1, "f") });
      fails(check(dir));
    }
    const none = repo();
    commit(none, "chore(S-041): no limits", {
      ".sprint/workflow.yaml": workflow("600").replace(/limits:\n.*\n/, ""),
    });
    fails(check(none));
  });
});

describe("S-010 AC3: story reference", () => {
  const ok = (title: string, body: string | null = "Fixture body.", labels: string[] = []) => {
    const dir = repo();
    commit(dir, "feat: code", { "src/feature.ts": lines(3, "f") });
    return check(dir, { title, body, labels });
  };

  it("passes an existing story id in the title", () => {
    passes(ok("S-041 add a feature"));
    passes(ok("Wire the tool (S-042)"));
  });

  it("passes a Story: line in the body", () => {
    passes(ok("Add a feature", "## Story\n\nStory: S-042\nRisk: low\n"));
    passes(ok("Add a feature", "Story: S-041 <!-- one story per PR -->\n"));
  });

  it("fails when no story is referenced", () => {
    fails(ok("Add a feature"));
    fails(ok("Add a feature", null));
    fails(ok("Add a feature", "## Story\n\nStory: S-NNN <!-- one story per PR -->\n"));
    fails(ok("Add a feature", "This builds on S-041 and S-042."));
  });

  it("does not take text that only looks like an id", () => {
    for (const title of ["S-1 feature", "s-041 feature", "S-041a feature", "XS-041 feature"]) {
      fails(ok(title));
    }
    fails(ok("feature", "story: s-041\n"));
  });

  it("fails an id with no story file, even next to an existing one", () => {
    fails(ok("S-043 feature"));
    fails(ok("S-0410 feature"));
    fails(ok("S-041 and S-099 feature"));
    fails(ok("S-041 feature", "Story: S-077\n"));
  });

  it("passes the no-story label visibly, and only with that exact label", () => {
    const r = ok("ADR 0099: something", "No story.", [NO_STORY]);
    passes(r);
    expect(r.out).toContain(NO_STORY);
    fails(ok("ADR 0099: something", "No story.", ["No-Story"]));
    fails(ok("ADR 0099: something", "No story.", ["documentation"]));
  });
});

describe("S-010: all gates and fail-closed paths", () => {
  it("fails when only one of the gates fails", () => {
    const dir = repo({ limit: "10" });
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(11, "f") });
    fails(check(dir, { labels: [APPROVE, NO_STORY] }));
  });

  it("fails closed without a usable pull_request event", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(3, "f") });
    fails(runCli(dir, { GITHUB_EVENT_PATH: undefined, GITHUB_EVENT_NAME: undefined }));
    fails(runCli(dir, { GITHUB_EVENT_PATH: join(temp(), "missing.json") }));
    const push = join(temp(), "push.json");
    writeFileSync(push, JSON.stringify({ ref: "refs/heads/main", after: "0".repeat(40) }));
    fails(runCli(dir, { GITHUB_EVENT_PATH: push, GITHUB_EVENT_NAME: "push" }));
    const junk = join(temp(), "junk.json");
    writeFileSync(junk, "{not json");
    fails(runCli(dir, { GITHUB_EVENT_PATH: junk }));
  });

  it("fails closed when the base commit is not in the repository", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(3, "f") });
    fails(check(dir, { base: "1234567890abcdef1234567890abcdef12345678" }));
  });

  it("fails closed in a shallow clone, even when the PR would pass", () => {
    const origin = repo();
    git(origin, "checkout", "-q", "main");
    for (const n of [1, 2, 3]) commit(origin, `chore: more ${n}`, { [`src/m${n}.ts`]: "x\n" });
    git(origin, "checkout", "-q", "-B", "topic");
    commit(origin, "feat(S-041): code", { "src/feature.ts": lines(3, "f") });
    passes(check(origin));
    const clone = join(temp(), "clone");
    git(tmpdir(), "clone", "-q", "--depth", "2", "--no-single-branch", `file://${origin}`, clone);
    git(clone, "checkout", "-q", "topic");
    expect(git(clone, "rev-parse", "--is-shallow-repository").trim()).toBe("true");
    fails(check(clone, { base: git(origin, "rev-parse", "main").trim() }));
  });
});

describe("S-010 AC4: fork-safe workflow and action", () => {
  type Job = { name?: string; permissions?: unknown; steps?: { uses?: string; with?: object }[] };
  /** Read in each test, so that a missing file fails these tests, not the whole file. */
  function load() {
    const ciText = readFileSync(".github/workflows/ci.yml", "utf8");
    const actionText = readFileSync("action/action.yml", "utf8");
    const ci = parse(ciText);
    const action = parse(actionText);
    const jobs = Object.entries(ci.jobs as Record<string, Job>);
    const gateJobs = jobs.filter(([, job]) => (job.steps ?? []).some((s) => s.uses === "./action"));
    return { ciText, actionText, ci, action, jobs, gateJobs };
  }

  it("runs on pull_request, never pull_request_target, and re-runs on label and edit changes", () => {
    const { ciText, actionText, ci } = load();
    const on = ci.on as Record<string, { types?: string[] } | null>;
    expect(Object.keys(on)).toContain("pull_request");
    expect(Object.keys(on)).not.toContain("pull_request_target");
    expect(ciText).not.toContain("pull_request_target");
    expect(actionText).not.toContain("pull_request_target");
    const types = on.pull_request?.types ?? [];
    for (const t of ["opened", "synchronize", "reopened", "labeled", "unlabeled", "edited"]) {
      expect(types).toContain(t);
    }
  });

  it("grants only read permissions and uses no secrets or tokens", () => {
    const { ciText, actionText, ci, jobs } = load();
    expect(ci.permissions).toEqual({ contents: "read" });
    for (const [, job] of jobs) {
      if (job.permissions === undefined) continue;
      expect(job.permissions).toEqual({ contents: "read" });
    }
    for (const text of [ciText, actionText]) {
      expect(text).not.toMatch(/secrets\./);
      expect(text).not.toMatch(/github\.token|GITHUB_TOKEN/i);
      expect(text).not.toMatch(/write-all|:\s*write\b/);
    }
  });

  it("wires the action into CI as its own job, with full history, and keeps the check job", () => {
    const { ci, gateJobs } = load();
    expect(ci.jobs.check?.name).toBe("check");
    expect(gateJobs.length).toBe(1);
    const [id, job] = gateJobs[0] as [string, Job];
    expect(id).not.toBe("check");
    const checkout = (job.steps ?? []).find((s) => s.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with).toMatchObject({ "fetch-depth": 0 });
    const steps = job.steps ?? [];
    expect(steps.findIndex((s) => s === checkout)).toBeLessThan(
      steps.findIndex((s) => s.uses === "./action"),
    );
  });

  it("the action runs spl check pr and keeps event text out of its shell commands", () => {
    const { action } = load();
    const runs = action.runs as { using?: string; steps?: { run?: string }[] };
    expect(runs.using).toBe("composite");
    const scripts = (runs.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(scripts).toMatch(/dist\/cli\.js["']?\s+check\s+pr\b/);
    expect(scripts).not.toMatch(/\$\{\{\s*github\.event/);
    expect(scripts).not.toMatch(/\$\{\{\s*github\.head_ref/);
  });
});
