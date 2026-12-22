// S-068 AC3, added in review (ADR 0008): each record that merging the pull request would add, change
// or delete on the base branch is listed, also when HEAD and that branch have two merge bases, or
// the event's `base.sha` is older than what the branch has merged. Locked oracle: do not edit.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "exception-approved";
const RECORD = ".sprint/exceptions/X-001.md";
const OTHER = ".sprint/exceptions/X-002.md";
const ENV: Record<string, string> = {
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
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s068r-")));
  dirs.push(dir);
  return dir;
}
function run(dir: string, args: string[], date = "2026-01-05T00:00:00Z") {
  const env = { ...ENV, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  return spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
}
function git(dir: string, ...args: string[]): string {
  const r = run(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Files by path from the top: text, or null for no such file. */
type Files = Record<string, string | null>;
function commit(dir: string, files: Files, date?: string): string {
  for (const [path, content] of Object.entries(files)) {
    rmSync(join(dir, path), { force: true });
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A");
  const r = run(dir, ["commit", "-q", "--allow-empty", "-m", "docs: fixture"], date);
  if (r.status !== 0) throw new Error(r.stderr);
  return git(dir, "rev-parse", "HEAD");
}
const from = (dir: string, branch: string, rev: string) =>
  git(dir, "checkout", "-q", "-f", "-B", branch, rev);
/** A merge commit whose tree is git's own result, except for `files`. */
function merge(dir: string, rev: string, files: Files = {}): string {
  run(dir, ["merge", "-q", "--no-ff", "--no-commit", rev]);
  return commit(dir, files);
}

const STORY =
  '---\nid: S-041\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n- **AC1.** Given a, When b, Then c.\n';
const WORKFLOW =
  'version: 1\nstates:\n  - id: in_progress\ntransitions: []\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n';
/** `main` with a project that holds one record. */
function repo(): { dir: string; start: string } {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const start = commit(
    dir,
    {
      ".sprint/workflow.yaml": WORKFLOW,
      ".sprint/stories/S-041.md": STORY,
      [RECORD]: "record one\n",
      "docs/notes.md": "notes\n",
    },
    "2026-01-01T00:00:00Z",
  );
  return { dir, start };
}

function check(dir: string, baseSha: string, labels: string[] = []) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const [, mark, rest = ""] = /^(\S) exceptions: .*\n((?: {4}.*\n)*)/m.exec(r.stdout) ?? [];
  const paths = [...rest.matchAll(/^ {6}(".*")$/gm)].map((m) => JSON.parse(m[1] ?? "") as string);
  return { code: r.status, mark, paths, out: r.stdout + r.stderr };
}
function expectListed(dir: string, baseSha: string, paths: string[]) {
  const r = check(dir, baseSha);
  expect(r.code, r.out).toBe(1);
  expect(r.mark, r.out).toBe("✗");
  expect(r.paths.sort()).toEqual(paths);
  const labelled = check(dir, baseSha, [LABEL]);
  expect(labelled.code, labelled.out).toBe(0);
  expect(labelled.mark).toBe("✓");
  expect(labelled.paths.sort()).toEqual(paths);
}

const DATES = [
  ["2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"],
  ["2026-01-03T00:00:00Z", "2026-01-02T00:00:00Z"],
] as const;

describe("S-068 AC3: records, when HEAD and the base branch have two merge bases", () => {
  // Git names one of the two first, by their dates: try both orders.
  it.each(DATES)("lists a record that the base branch deleted and HEAD holds (%s, %s)", (a, b) => {
    const { dir, start } = repo();
    from(dir, "side", start);
    const side = commit(dir, { "docs/side.md": "a\n" }, a);
    git(dir, "checkout", "-q", "main");
    const deleted = commit(dir, { [RECORD]: null }, b);
    merge(dir, side);
    from(dir, "topic", side);
    merge(dir, deleted, { [RECORD]: "record one\n" });
    expect(git(dir, "merge-base", "--all", "main", "HEAD").split("\n")).toHaveLength(2);
    expectListed(dir, git(dir, "merge-base", "main", "HEAD"), [RECORD]);
  });

  it.each(DATES)("lists a record that the base branch never held at its tip (%s, %s)", (a, b) => {
    const { dir, start } = repo();
    from(dir, "with", start);
    const first = commit(dir, { [OTHER]: "record two\n" }, "2026-01-01T12:00:00Z");
    const kept = commit(dir, { "docs/side.md": "a\n" }, a);
    from(dir, "without", first);
    const dropped = commit(dir, { [OTHER]: null }, b);
    merge(dir, kept, { [OTHER]: null });
    git(dir, "checkout", "-q", "main");
    merge(dir, "without");
    expect(git(dir, "ls-tree", "--name-only", "main", OTHER)).toBe("");
    from(dir, "topic", kept);
    merge(dir, dropped, { [OTHER]: "record two\n" });
    expect(git(dir, "merge-base", "--all", "main", "HEAD").split("\n")).toHaveLength(2);
    expectListed(dir, git(dir, "merge-base", "main", "HEAD"), [OTHER]);
  });
});

describe("S-068 AC3: records, when base.sha is older than what the branch has merged", () => {
  it("lists a record that HEAD puts back as it was, and one that it deletes", () => {
    const { dir, start } = repo();
    commit(dir, { [RECORD]: "record one, narrower\n", [OTHER]: "record two\n" });
    from(dir, "topic", start);
    commit(dir, { "docs/mine.md": "a\n" });
    merge(dir, "main");
    commit(dir, { [RECORD]: "record one\n", [OTHER]: null });
    expectListed(dir, start, [RECORD, OTHER]);
  });
});
