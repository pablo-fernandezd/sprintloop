// S-090, round 2, stricter tests by the clean-context reviewer (ADR 0008): the lines of the trusted
// gate when the results differ. A file whose attributes differ between the results is listed once,
// with what each result gives it, and two changed files stay two lines, whatever their names hold
// (AC2); with one result, a file that is changed and whose attributes change keeps both lines (AC4).
// Locked oracle: do not edit after its commit.
//
// Each test builds a git repository offline: `main`, and `topic`, the pull request's branch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const SLOW = 120_000;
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s090c-")));
  dirs.push(dir);
  return dir;
}
/** Runs git at `minute`, so that no id or order depends on the clock. */
function at(dir: string, minute: number, ...args: string[]): string {
  const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  const env = { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
type Files = Record<string, string>;
/** Commits these files on `branch`, which is then checked out. */
function commit(dir: string, minute: number, branch: string, files: Files): string {
  at(dir, minute, "checkout", "-q", branch);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  at(dir, minute, "add", "-A");
  at(dir, minute, "commit", "-q", "-m", "feat(S-041): files");
  return at(dir, minute, "rev-parse", "HEAD");
}
/** Two lines far enough from each other that each branch can change one. */
const attributes = (first: string, last: string): Files => ({
  ".gitattributes": `${first}\n${"#\n".repeat(20)}${last}\n`,
});
/** `main` with a project and these files, and `topic` at the same commit. */
function repo(files: Files): string {
  const dir = temp();
  at(dir, 0, "init", "-q", "-b", "main");
  at(dir, 0, "commit", "-q", "--allow-empty", "-m", "chore: start");
  commit(dir, 1, "main", {
    ".sprint/workflow.yaml":
      'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n',
    ".sprint/stories/S-041.md": '---\nid: S-041\ntitle: "Fixture"\n---\n',
    ...files,
  });
  at(dir, 1, "branch", "topic");
  return dir;
}
/** Runs the check on `topic`: its status, and the lines that the trusted gate lists. */
function check(dir: string, baseSha: string) {
  at(dir, 50, "update-ref", "refs/remotes/origin/main", "main");
  at(dir, 50, "checkout", "-q", "topic");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: [],
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: at(dir, 50, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const lines = r.stdout.split("\n");
  const start = lines.findIndex((line) => /^. trusted: /.test(line));
  const end = lines.findIndex((line, i) => i > start && !line.startsWith("      "));
  const trusted = start < 0 ? [] : lines.slice(start + 1, end).map((line) => line.trim());
  return { status: r.status, out: r.stdout + r.stderr, trusted };
}

it(
  "lists each file of the results once, whatever its name holds (AC2)",
  () => {
    const [one, two] = [1, 2].map((i) => `.github/workflows/a" (attribute ${i}.yml`) as [
      string,
      string,
    ];
    const locked = "tests/acceptance/help-one.ts";
    const start = { [one]: "a\n", [two]: "a\n", [locked]: "a\n", ...attributes("#", "#") };
    const dir = repo(start);
    // Each branch merges the other's commit, and `main` takes both changes back: the merge from
    // each of the two merge bases brings the change of the other one.
    const text = "tests/acceptance/* text";
    const mine = commit(dir, 5, "topic", { [one]: "b\n", ...attributes(text, "#") });
    const unset = "tests/acceptance/* -text";
    const theirs = commit(dir, 10, "main", { [two]: "b\n", ...attributes("#", unset) });
    at(dir, 20, "merge", "-q", "--no-ff", "-m", "Merge", mine);
    commit(dir, 40, "main", start);
    at(dir, 21, "checkout", "-q", "topic");
    at(dir, 21, "merge", "-q", "--no-ff", "-m", "Merge", theirs);
    commit(dir, 41, "topic", { "docs/own.md": "own\n" });
    for (const baseSha of [mine, theirs]) {
      const r = check(dir, baseSha);
      const of = (path: string) =>
        r.trusted.filter((line) => line.startsWith(`${JSON.stringify(path)} (`));
      expect(r.trusted, r.out).toHaveLength(3);
      expect(of(one), r.out).toHaveLength(1);
      expect(of(two), r.out).toHaveLength(1);
      expect(of(locked), r.out).toHaveLength(1);
      // What each of the two results gives the file.
      expect(of(locked)[0]).toMatch(/\btext: unspecified [^,;]*, set\b/);
      expect(of(locked)[0]).toMatch(/\btext: unspecified [^,;]*, unset\b/);
      expect(r.status).toBe(1);
    }
  },
  SLOW,
);

it(
  "keeps both lines of a file that changes with its attributes, with one result (AC4)",
  () => {
    const file = "action/run.sh";
    const dir = repo({ [file]: "a\n", ...attributes("#", "#") });
    const base = at(dir, 1, "rev-parse", "main");
    commit(dir, 5, "topic", { [file]: "b\n", ...attributes("action/* text", "#") });
    commit(dir, 10, "main", { "docs/main.md": "main\n" });
    const r = check(dir, base);
    expect(r.trusted.sort(), r.out).toEqual([
      `"${file}" (attribute text: unspecified at the base branch, set at the merge)`,
      `"${file}" (how the locked tests run)`,
    ]);
    expect(r.status).toBe(1);
  },
  SLOW,
);
