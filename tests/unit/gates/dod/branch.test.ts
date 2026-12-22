// The Stop hook's check of other stories' locked files (S-053), after the review of PR #210.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { branchLockedCheck } from "../../../../src/gates/dod/branch.js";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { lockedChanges } from "../../../../src/gates/pr/locked.js";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "U",
  GIT_AUTHOR_EMAIL: "u@example.invalid",
  GIT_COMMITTER_NAME: "U",
  GIT_COMMITTER_EMAIL: "u@example.invalid",
};
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const PATTERNS = ["tests/acceptance/**", "tests/fixtures/locked/**"];
const WORKFLOW = `version: 1
states:
  - id: in_progress
  - id: verified
transitions:
  - { from: in_progress, to: verified, gates: [dod_local] }
gates:
  dod_local:
    description: Fixture.
    commands:
      - "true"
oracle:
  protected_paths:
${PATTERNS.map((p) => `    - "${p}"`).join("\n")}
`;
const OTHER = "tests/acceptance/S-002.other.txt";
const SHARED = "tests/fixtures/locked/common/data.txt";

/** Writes files (null deletes) and commits them; returns the new commit. */
function commit(dir: string, message: string, files: Record<string, string | null>): string {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** main: S-002's spec commit and a shared fixture; then S-001's spec commit on `branch`. */
function repo(branch = "s-001"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-branch-")));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", { ".sprint/workflow.yaml": WORKFLOW, "src/a.txt": "a\n" });
  commit(dir, "test(S-002): lock", { [OTHER]: "other\n" });
  commit(dir, "chore: shared", { [SHARED]: "shared\n" });
  if (branch !== "main") git(dir, "checkout", "-q", "-b", branch);
  commit(dir, "test(S-001): lock", { "tests/acceptance/S-001.own.txt": "own\n" });
  return dir;
}

describe("branchLockedCheck: the base to compare from", () => {
  it("a story worked on the default branch (merge base HEAD) still names the changed files", () => {
    const dir = repo("main");
    commit(dir, "feat(S-001): work", { [OTHER]: "weak\n", [SHARED]: "weak\n" });
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok, r.lines.join("\n")).toBe(false);
    expect(r.lines.join("\n")).toContain(OTHER);
    expect(r.lines.join("\n")).toContain(SHARED);
    expect(r.lines.join("\n")).not.toContain("S-001.own");
  });

  it("a default branch moved onto HEAD compares from before the spec commit", () => {
    const dir = repo();
    commit(dir, "feat(S-001): work", { [SHARED]: "weak\n" });
    git(dir, "branch", "-f", "main", "HEAD");
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain(SHARED);
  });

  it("the story on the default branch with no change passes, as an ordinary branch does", () => {
    const onMain = repo("main");
    commit(onMain, "feat(S-001): work", { "src/a.txt": "b\n" });
    expect(branchLockedCheck(onMain, ["S-001"]).ok).toBe(true);
    const branch = repo();
    commit(branch, "feat(S-001): work", { "src/a.txt": "b\n" });
    expect(branchLockedCheck(branch, ["S-001"]).ok).toBe(true);
    commit(branch, "feat(S-001): more", { [OTHER]: "weak\n" });
    expect(branchLockedCheck(branch, ["S-001"]).lines.join("\n")).toContain(OTHER);
  });

  it("with the merge base at HEAD and no spec commit, it fails closed and says why", () => {
    const dir = repo("main");
    const r = branchLockedCheck(dir, ["S-009"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/S-009.*no spec commit/);
  });

  it("the skip line without a default branch names CI's check", () => {
    const dir = repo();
    git(dir, "branch", "-m", "main", "trunk");
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(true);
    expect(r.lines.join("\n")).toContain("spl check pr");
  });
});

describe("lockedChanges with approvals", () => {
  it("an approved deletion of a shared fixture passes; an unapproved one is named", () => {
    const dir = repo();
    const base = git(dir, "merge-base", "HEAD", "main");
    const del = commit(dir, "test(S-001): drop the shared fixture", { [SHARED]: null });
    const approvals = [{ id: "X-001", commit: del, files: [SHARED] }];
    const changes = (a = approvals) =>
      lockedChanges(new Git(dir), dir, "", PATTERNS, base, { approvals: a }).map((c) => c.path);
    expect(changes()).toEqual([]);
    expect(changes([])).toEqual([SHARED]);
  });

  it("without options, a changed file whose name differs from another only in invalid bytes is named", () => {
    const dir = repo();
    const folder = join(dir, "tests/fixtures/locked/common");
    const name = (byte: number) =>
      Buffer.concat([Buffer.from(`${folder}/case-`), Buffer.from([byte]), Buffer.from(".txt")]);
    writeFileSync(name(0xfe), "expected: fail\n");
    writeFileSync(name(0xff), "expected: pass\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: odd names");
    git(dir, "branch", "-f", "main", "HEAD");
    const base = git(dir, "rev-parse", "HEAD");
    writeFileSync(name(0xfe), "expected: pass\n");
    git(dir, "commit", "-q", "-am", "feat(S-001): work");
    const paths = lockedChanges(new Git(dir), dir, "", PATTERNS, base).map((c) => c.path);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/^tests\/fixtures\/locked\/common\/case-/);
  });
});

describe("branchLockedCheck after the review's second round", () => {
  it("with the merge base at HEAD, a commit that drops a protected path still names its file", () => {
    const dir = repo("main");
    const narrowed = WORKFLOW.replace('    - "tests/fixtures/locked/**"\n', "");
    commit(dir, "feat(S-001): work", { ".sprint/workflow.yaml": narrowed, [SHARED]: "weak\n" });
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain(SHARED);
  });

  it("with the merge base at HEAD, a record the story commits does not cover its change", () => {
    const dir = repo("main");
    const change = commit(dir, "test(S-001): adjust", { [OTHER]: "weak\n" });
    const record = [
      "---",
      "id: X-001",
      "story: S-001",
      "rule: oracle_lock",
      "case:",
      `  commit: ${change}`,
      "  files:",
      `    - ${OTHER}`,
      "approved_by: Someone",
      "approved_on: 2026-01-02",
      "approved_in: https://example.invalid/a",
      "---",
      "",
    ].join("\n");
    commit(dir, "chore: record", { ".sprint/exceptions/X-001.md": record });
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain(OTHER);
  });

  it("a stalled exception lookup ends by the deadline and blocks", () => {
    const dir = repo();
    commit(dir, "feat(S-001): work", { [OTHER]: "weak\n" });
    // Only the lookup's work-tree reads (diff and ls-files on the records' folder) stall.
    const bin = mkdtempSync(join(tmpdir(), "spl-branch-git-"));
    dirs.push(bin);
    const script = [
      "#!/bin/sh",
      'case " $* " in *" diff "*exceptions*|*" ls-files "*exceptions*) sleep 20 ;; esac',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion
      'PATH="${PATH#*:}" exec git "$@"',
      "",
    ].join("\n");
    writeFileSync(join(bin, "git"), script, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const started = Date.now();
    const r = branchLockedCheck(dir, ["S-001"], Date.now() + 4000);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("approved exceptions not read");
  }, 30_000);
});

describe("branchLockedCheck after the review's third round", () => {
  it("with the merge base at HEAD, paths a story commit sets do not pick a later spec commit", () => {
    const dir = repo("main");
    const moved = WORKFLOW.replace(
      / {2}protected_paths:\n(?: {4}- .*\n)+/,
      '  protected_paths:\n    - "tests/spec2/**"\n',
    );
    expect(moved).toContain("tests/spec2/**");
    expect(moved).not.toContain("tests/fixtures/locked/**");
    commit(dir, "feat(S-001): work", {
      ".sprint/workflow.yaml": moved,
      [OTHER]: "weak\n",
      [SHARED]: "weak\n",
    });
    commit(dir, "test(S-001): more", { "tests/spec2/S-001.x.txt": "x\n" });
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok, r.lines.join("\n")).toBe(false);
    expect(r.lines.join("\n")).toContain(OTHER);
    expect(r.lines.join("\n")).toContain(SHARED);
  });
});

describe("branchLockedCheck after the review's fourth round", () => {
  const narrowed = () =>
    WORKFLOW.replace(
      / {2}protected_paths:\n(?: {4}- .*\n)+/,
      '  protected_paths:\n    - "tests/spec2/**"\n',
    );

  it("workflow.yaml versions behind a merge of a parentless commit still count", () => {
    const dir = repo("main");
    commit(dir, "feat(S-001): work", { [OTHER]: "weak\n", [SHARED]: "weak\n" });
    git(dir, "checkout", "-q", "--orphan", "paths");
    git(dir, "rm", "-rq", "--cached", ".");
    writeFileSync(join(dir, ".sprint/workflow.yaml"), narrowed());
    git(dir, "add", ".sprint/workflow.yaml");
    git(dir, "commit", "-q", "-m", "chore: paths");
    git(dir, "checkout", "-q", "-f", "main");
    git(dir, "merge", "-q", "--no-edit", "--allow-unrelated-histories", "-X", "theirs", "paths");
    expect(readFileSync(join(dir, ".sprint/workflow.yaml"), "utf8")).toContain("tests/spec2/**");
    commit(dir, "test(S-001): more", { "tests/spec2/S-001.extra.txt": "x\n" });
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok, r.lines.join("\n")).toBe(false);
    expect(r.lines.join("\n")).toContain(OTHER);
  });

  it("a backdated commit merged in from a side branch does not stand in for the spec commit", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-branch-")));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "chore: base", { ".sprint/workflow.yaml": WORKFLOW, "src/a.txt": "a\n" });
    commit(dir, "test(S-002): lock", { [OTHER]: "other\n" });
    commit(dir, "chore: shared", { [SHARED]: "shared\n" });
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, "feat: side", { [OTHER]: "weak\n", [SHARED]: "weak\n" });
    writeFileSync(join(dir, "tests/acceptance/S-001.own.txt"), "own\n");
    git(dir, "add", "-A");
    const old = {
      ...ENV,
      GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z",
    };
    const r0 = spawnSync("git", ["commit", "-q", "-m", "test: old"], { cwd: dir, env: old });
    expect(r0.status).toBe(0);
    git(dir, "checkout", "-q", "main");
    commit(dir, "test(S-001): lock", { "tests/acceptance/S-001.own.txt": "own\n" });
    git(dir, "merge", "-q", "--no-edit", "side");
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok, r.lines.join("\n")).toBe(false);
    expect(r.lines.join("\n")).toContain(OTHER);
    expect(r.lines.join("\n")).toContain(SHARED);
  });
});

describe("branchLockedCheck: the workflow.yaml versions read when the merge base is HEAD", () => {
  const spec2 = () =>
    WORKFLOW.replace(
      / {2}protected_paths:\n(?: {4}- .*\n)+/,
      '  protected_paths:\n    - "tests/spec2/**"\n',
    );

  it("a version without protected_paths counts as the template's list", () => {
    const bare = WORKFLOW.replace(/oracle:\n {2}protected_paths:\n(?: {4}- .*\n)+/, "");
    expect(bare).not.toContain("protected_paths");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-branch-")));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "chore: base", { ".sprint/workflow.yaml": bare, "src/a.txt": "a\n" });
    commit(dir, "test(S-002): lock", { [OTHER]: "other\n" });
    commit(dir, "test(S-001): lock", { "tests/acceptance/S-001.own.txt": "own\n" });
    commit(dir, "feat(S-001): work", { ".sprint/workflow.yaml": spec2(), [OTHER]: "weak\n" });
    commit(dir, "test(S-001): more", { "tests/spec2/S-001.x.txt": "x\n" });
    // The template's list finds S-001's spec commit, so the base moves before it and the stop
    // blocks (there, on the base's own version without the list); with no list it would pass.
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok, r.lines.join("\n")).toBe(false);
  });

  it("a version that cannot be read blocks the stop", () => {
    const dir = repo("main");
    commit(dir, "feat(S-001): work", { ".sprint/workflow.yaml": spec2() });
    commit(dir, "test(S-001): more", { "tests/spec2/S-001.x.txt": "x\n" });
    const blob = git(dir, "rev-parse", "HEAD~5:.sprint/workflow.yaml");
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/failed/);
  });
});

describe("branchLockedCheck and the yaml library's warnings (S-069)", () => {
  it("reads the merge base's workflow.yaml without one about an unresolved tag", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    commit(dir, "chore: tag", {
      ".sprint/workflow.yaml": WORKFLOW.replace("Fixture.", "!own Fixture."),
    });
    git(dir, "checkout", "-q", "-B", "s-001", "main");
    commit(dir, "test(S-001): lock", { "tests/acceptance/S-001.own.txt": "own\n" });
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      const r = branchLockedCheck(dir, ["S-001"]);
      expect(r.ok, r.lines.join("\n")).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
