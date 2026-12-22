// S-090, round 1, security: what the check says when git cannot make a merge, or cannot read its
// result. A merge that git does not make for another reason than a conflict has its own line (AC3),
// also when several are not made; and a merge that has a result is counted (AC1): when that result
// cannot be read, the check does not pass on the count of another one.
// Locked oracle: do not edit after it is committed.
//
// `main` and `topic` have each merged a commit of the other, so there are two merge bases. One
// folder's object is missing in the clone.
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s090s-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
/** Files by path: text, or null for no such file. */
type Files = Record<string, string | null>;
/** Commits these files on `branch`, or on the branch that is checked out. */
function commit(dir: string, files: Files, branch?: string): string {
  if (branch !== undefined) git(dir, "checkout", "-q", branch);
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { force: true });
    if (text === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat(S-041): files");
  return git(dir, "rev-parse", "HEAD");
}
const text = (lines: number, edits: Record<number, string> = {}) =>
  Array.from({ length: lines }, (_, i) => `${edits[i] ?? `line ${i}`}\n`).join("");

/** `topic` commits `mine` and `main` commits `theirs`; then each branch merges the other's commit. */
function crossed(mine: Files, theirs: Files) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml":
      'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n',
    ".sprint/stories/S-041.md": '---\nid: S-041\ntitle: "Fixture"\n---\n',
    "src/one.ts": text(30),
  });
  git(dir, "branch", "topic");
  const bases = { theirs: commit(dir, theirs), mine: commit(dir, mine, "topic") };
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge", bases.theirs);
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge", bases.mine);
  return { dir, bases };
}
/** Runs the check on `topic`: its exit status, its lines and that of the size gate. */
function check(dir: string, baseSha: string) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: [],
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const lines = r.stdout.split("\n");
  const size = lines.find((line) => /^. size: /.test(line)) ?? "";
  const from = lines.findIndex((line) => /^. merge: /.test(line));
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    size,
    merge: from < 0 ? [] : lines.slice(from),
  };
}
/** Removes the object that `rev` names from the clone. */
function lose(dir: string, rev: string): void {
  const id = git(dir, "rev-parse", rev);
  rmSync(join(dir, ".git/objects", id.slice(0, 2), id.slice(2)));
}

it(
  "says of each merge that git cannot make that it was not made (AC3)",
  () => {
    const one = { 3: "topic" };
    const { dir, bases } = crossed({ "src/one.ts": text(30, one) }, { "docs/main.md": "main\n" });
    commit(dir, { "src/one.ts": text(30, { ...one, 12: "main" }) }, "main");
    commit(dir, { "src/one.ts": text(30, { ...one, 22: "topic" }) }, "topic");
    const whole = check(dir, bases.theirs);
    expect(whole.size, whole.out).toMatch(/^✓ size: 2 changed lines of code /);
    expect(whole.merge).toEqual([]);
    // Git's default merge and the one from `mine` read this folder; the one from `theirs` does not.
    lose(dir, `${bases.mine}^{tree}`);
    const r = check(dir, bases.theirs);
    expect(r.merge.join("\n"), r.out).toMatch(/not (?:be )?made/);
    expect(r.merge.join("\n")).toContain(bases.mine.slice(0, 7));
    expect(r.size).toMatch(/^✓ size: 2 changed lines of code /);
  },
  SLOW,
);

it(
  "does not pass when it cannot read the result of one of the merges (AC1)",
  () => {
    const large = "src/more/deep/large.ts";
    const { dir, bases } = crossed({ [large]: text(700) }, { "docs/main.md": "main\n" });
    commit(dir, { [large]: null }, "main");
    commit(dir, { "src/ok.ts": "ok\n" }, "topic");
    // The merge from `theirs` alone brings the large file back to `main`.
    const whole = check(dir, bases.mine);
    expect(whole.size, whole.out).toMatch(/^✗ size: 701 changed lines of code /);
    expect(whole.merge).toEqual([]);
    // Git takes over the branch's folder as it is, so each merge still has the same result.
    lose(dir, "topic:src/more/deep");
    const merge = ["merge-tree", "--write-tree", `--merge-base=${bases.theirs}`, "main", "topic"];
    git(dir, "-c", "merge.renames=false", "-c", "merge.directoryRenames=false", ...merge);
    const r = check(dir, bases.mine);
    expect(r.size, r.out).not.toMatch(/^✓/);
    expect(r.status).toBe(1);
  },
  SLOW,
);
