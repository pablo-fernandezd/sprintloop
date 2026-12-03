// Stricter acceptance tests for S-010 (second strengthening), written by the pull request's
// clean-context reviewer in review round 2 under ADR 0008
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC1 already
// requires, as the locked S-010.pr-gates.test.ts reads it ("counts a change made and reverted
// inside the pull request"), in a case S-010.pr-gates.test.ts and S-010.pr-gates-strict.test.ts
// let through.
//
// Same set-up as the locked tests: a temp git repository built offline,
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code
//          "test(S-042): lock acceptance tests"  the spec commit of S-042
//   topic: branched from main; the case adds the pull request's commits,
// a fake `pull_request` event payload, and `node dist/cli.js check pr --dir <repo>`. The checks
// rest on exit codes and on which paths the output shows, never on the wording of a message.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");

const LOCKED_TEST = "tests/acceptance/S-042.alpha.test.ts";
const LOCKED_FIXTURE = "tests/fixtures/locked/S-042/case-a/in.txt";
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
  const dir = mkdtempSync(join(tmpdir(), "spl-qs2-"));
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

const WORKFLOW = [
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
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

/** Writes the files, then commits them with `subject`. */
function commit(
  dir: string,
  subject: string,
  changes: Record<string, string>,
  env: Record<string, string> = {},
) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  gitEnv(dir, env, "commit", "-q", "--allow-empty", "-m", subject);
}

/** A repository with main (base + S-042 spec commit) and the branch `topic` checked out. */
function repo(): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    "src/core.ts": lines(30, "core"),
  });
  commit(dir, "test(S-042): lock acceptance tests", {
    [LOCKED_TEST]: ORIGINAL_TEST,
    [LOCKED_FIXTURE]: ORIGINAL_FIXTURE,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

interface Run {
  code: number | null;
  out: string;
}

/** Runs `spl check pr` against `dir` with a pull_request event for the S-041 pull request. */
function check(dir: string): Run {
  const payload = {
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
/** The path as a whole token. */
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);

const OLD_DATE = {
  GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z",
};

describe("S-010 AC1 (strict, round 2): a merged commit cannot pass as the spec commit", () => {
  it("counts a back-dated, merged change to a locked test even when a later commit restores it", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    const control = check(dir);
    expect(control.code, control.out).toBe(0);
    // A sibling of the S-042 spec commit, dated before it, that adds the same files weakened.
    git(dir, "checkout", "-q", "-b", "side", "main~1");
    commit(
      dir,
      "test(S-042): lock acceptance tests",
      { [LOCKED_TEST]: WEAKENED_TEST, [LOCKED_FIXTURE]: ORIGINAL_FIXTURE },
      OLD_DATE,
    );
    git(dir, "checkout", "-q", "topic");
    const merge = spawnSync("git", ["merge", "-q", "--no-ff", "--no-edit", "side"], {
      cwd: dir,
      encoding: "utf8",
      env: GIT_ENV,
    });
    if (merge.status !== 0) {
      git(dir, "checkout", "--theirs", "--", LOCKED_TEST);
      git(dir, "add", "--", LOCKED_TEST);
      git(dir, "commit", "-q", "--no-edit");
    }
    expect(readFileSync(join(dir, LOCKED_TEST), "utf8")).toBe(WEAKENED_TEST);
    commit(dir, "fix(S-041): restore", { [LOCKED_TEST]: ORIGINAL_TEST });
    expect(git(dir, "diff", "--name-only", "main", "HEAD", "--", "tests").trim()).toBe("");
    const r = check(dir);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });
});
