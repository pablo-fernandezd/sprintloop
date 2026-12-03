import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { oracleOutcome } from "../../../../src/gates/dod/check.js";
import { oracleChanges, strengthenSubject } from "../../../../src/gates/dod/oracle.js";

const PATTERNS = ["tests/acceptance/**", "tests/fixtures/locked/**"];
const SPEC = "tests/acceptance/S-001.main.txt";
const FIXTURE = "tests/fixtures/locked/S-001/one/a.txt";

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Unit",
  GIT_AUTHOR_EMAIL: "unit@example.invalid",
  GIT_COMMITTER_NAME: "Unit",
  GIT_COMMITTER_EMAIL: "unit@example.invalid",
};
const savedEnv = { ...process.env };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.env = { ...savedEnv };
});

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

function write(dir: string, files: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

function commit(dir: string, subject: string, files: Record<string, string | null>): void {
  write(dir, files);
  git(dir, "add", "-A", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", subject);
}

/** A repository whose project root is `<repo>/<sub>`, with a spec commit for S-001. */
function repo(sub = ""): { top: string; root: string } {
  const top = mkdtempSync(join(tmpdir(), "spl-oracle-"));
  dirs.push(top);
  process.env = { ...ENV };
  git(top, "init", "-q");
  const root = join(top, sub);
  const at = (path: string) => (sub ? `${sub}/${path}` : path);
  commit(top, "chore: base", { [at("src/a.txt")]: "code\n" });
  commit(top, "test(S-001): spec", { [at(SPEC)]: "spec\n", [at(FIXTURE)]: "fixture\n" });
  return { top, root };
}

describe("oracleChanges", () => {
  it("names the spec commit and the strengthen commits it accepted", () => {
    const { root } = repo();
    commit(root, strengthenSubject("S-001"), {
      "tests/acceptance/S-001.main-strict.test.ts": "strict\n",
    });
    const report = oracleChanges(root, "S-001", PATTERNS);
    expect(report.kind).toBe("unchanged");
    if (report.kind !== "unchanged") return;
    expect(report.spec).toMatch(/^[0-9a-f]{7} test\(S-001\): spec$/);
    expect(report.strengthenedBy).toHaveLength(1);
  });

  it("says where each change is: a commit, the index or the work tree", () => {
    const { root } = repo();
    commit(root, "feat(S-001): edit", { [SPEC]: "edited\n" });
    write(root, { [FIXTURE]: "work tree\n" });
    const report = oracleChanges(root, "S-001", PATTERNS);
    expect(report).toMatchObject({
      kind: "changed",
      changes: [
        { path: SPEC, where: expect.stringMatching(/^[0-9a-f]{7} feat\(S-001\): edit$/) },
        { path: FIXTURE, where: "work tree" },
      ],
    });
    git(root, "add", FIXTURE);
    write(root, { [FIXTURE]: "fixture\n" });
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      changes: [{ path: SPEC }, { path: FIXTURE, where: "index" }],
    });
  });

  it("does not treat a longer id or a lookalike name as the story's", () => {
    const { root } = repo();
    commit(root, "feat: neighbours", {
      "tests/acceptance/S-0011.main.txt": "x\n",
      "tests/acceptance/S-001-main.txt": "x\n",
      "tests/fixtures/locked/S-0010/a.txt": "x\n",
    });
    expect(oracleChanges(root, "S-001", PATTERNS).kind).toBe("unchanged");
  });

  it("works when the project root is a folder inside the repository", () => {
    const { top, root } = repo("project");
    write(root, { [SPEC]: "edited\n" });
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      kind: "changed",
      changes: [{ path: SPEC, where: "work tree" }],
    });
    commit(top, "chore: a file outside the project", { "tests/acceptance/S-001.x.txt": "x\n" });
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({ changes: [{ path: SPEC }] });
  });

  it("refuses a strengthen commit that adds a file directly in the story's fixture folder", () => {
    const { root } = repo();
    commit(root, strengthenSubject("S-001"), { "tests/fixtures/locked/S-001/b.txt": "b\n" });
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      kind: "changed",
      changes: [{ path: "tests/fixtures/locked/S-001/b.txt" }],
    });
  });

  it("refuses a strengthen commit from a side branch that overwrites a locked file", () => {
    const { root } = repo();
    git(root, "checkout", "-q", "-b", "side", "HEAD~1");
    commit(root, strengthenSubject("S-001"), { [FIXTURE]: "weaker\n" });
    git(root, "checkout", "-q", "-");
    git(root, "merge", "-q", "-X", "theirs", "--no-edit", "side");
    // Which of the two same-second commits counts as the spec may vary; either way it fails.
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      kind: "changed",
      changes: expect.arrayContaining([expect.objectContaining({ path: FIXTURE })]),
    });
  });

  it("refuses a strengthen commit that adds a file to a locked fixture folder", () => {
    const { root } = repo();
    git(root, "checkout", "-q", "-b", "side", "HEAD~1");
    commit(root, strengthenSubject("S-001"), { "tests/fixtures/locked/S-001/one/b.txt": "b\n" });
    git(root, "checkout", "-q", "-");
    git(root, "merge", "-q", "--no-edit", "side");
    expect(oracleChanges(root, "S-001", PATTERNS).kind).toBe("changed");
  });

  it("takes the first commit that touches the files as the spec, whatever its subject", () => {
    const top = mkdtempSync(join(tmpdir(), "spl-oracle-"));
    dirs.push(top);
    process.env = { ...ENV };
    git(top, "init", "-q");
    commit(top, "chore: lock S-001", { [SPEC]: "spec\n" });
    commit(top, "test(S-001): make it pass", { [SPEC]: "loose\n" });
    expect(oracleChanges(top, "S-001", PATTERNS)).toMatchObject({
      kind: "changed",
      spec: expect.stringContaining("chore: lock S-001"),
      changes: [{ path: SPEC, where: expect.stringContaining("make it pass") }],
    });
  });

  it("fails closed in a shallow clone", () => {
    const { root } = repo();
    commit(root, "feat: weaken", { [SPEC]: "weaker\n" });
    commit(root, "feat: c1", { "src/a.txt": "1\n" });
    commit(root, "feat: c2", { "src/a.txt": "2\n" });
    const clone = mkdtempSync(join(tmpdir(), "spl-shallow-"));
    dirs.push(clone);
    git(clone, "clone", "-q", "--depth", "2", `file://${root}`, ".");
    expect(oracleChanges(clone, "S-001", PATTERNS)).toMatchObject({
      kind: "error",
      message: expect.stringContaining("shallow"),
    });
  });

  it("sees mode changes and ignored files", () => {
    const { root } = repo();
    chmodSync(join(root, SPEC), 0o755);
    write(root, { ".gitignore": "*.tmp\n", "tests/fixtures/locked/S-001/one/x.tmp": "x" });
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      changes: [
        { path: SPEC, where: "work tree" },
        { path: "tests/fixtures/locked/S-001/one/x.tmp" },
      ],
    });
  });

  it("ignores clean filters and replace refs", () => {
    const { root } = repo();
    commit(root, "feat: weaken", { [SPEC]: "weaker\n" });
    const weak = git(root, "rev-parse", "HEAD").trim();
    git(root, "replace", weak, "HEAD~1");
    write(root, { ".gitattributes": "*.txt filter=hide\n", [FIXTURE]: "edited\n" });
    git(root, "config", "filter.hide.clean", "echo fixture");
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({
      changes: [{ path: SPEC }, { path: FIXTURE, where: "work tree" }],
    });
  });

  it("hashes like git status: a clean autocrlf checkout is unchanged", () => {
    const { root } = repo();
    git(root, "config", "core.autocrlf", "true");
    git(root, "rm", "-q", "--cached", "-r", ".");
    git(root, "reset", "-q", "--hard");
    expect(oracleChanges(root, "S-001", PATTERNS).kind).toBe("unchanged");
  });

  it("ignores grafts", () => {
    const { root } = repo();
    commit(root, "feat: weaken", { [SPEC]: "weaker\n" });
    commit(root, "fix: revert", { [SPEC]: "spec\n" });
    const head = git(root, "rev-parse", "HEAD").trim();
    const spec = git(root, "rev-parse", "HEAD~2").trim();
    writeFileSync(join(root, ".git", "info", "grafts"), `${head} ${spec}\n`);
    // The grafts file would hide the edited-then-reverted commits; git must not read it.
    expect(oracleChanges(root, "S-001", PATTERNS)).toMatchObject({ kind: "changed" });
  });

  it("fails closed on errors", () => {
    const { root } = repo();
    expect(oracleChanges(root, "S-002", PATTERNS)).toMatchObject({
      kind: "error",
      message: expect.stringContaining("no spec commit"),
    });
    expect(oracleChanges(root, "S-001", ["tests/*.ts"])).toMatchObject({ kind: "error" });
    expect(oracleChanges(root, "S-001", [])).toMatchObject({ kind: "error" });
    const plain = mkdtempSync(join(tmpdir(), "spl-plain-"));
    dirs.push(plain);
    expect(oracleChanges(plain, "S-001", PATTERNS)).toMatchObject({ kind: "error" });
  });
});

describe("oracleOutcome", () => {
  it("caps the list of changed files", () => {
    const { root } = repo();
    mkdirSync(join(root, ".sprint"));
    writeFileSync(
      join(root, ".sprint", "workflow.yaml"),
      `oracle:\n  protected_paths: ${JSON.stringify(PATTERNS)}\n`,
    );
    for (let i = 0; i < 5; i++) write(root, { [`tests/fixtures/locked/S-001/new/${i}.txt`]: "x" });
    const outcome = oracleOutcome(root, "S-001", 2);
    expect(outcome.ok).toBe(false);
    // The list, then why no approved exception was read (this workflow.yaml has no states).
    expect(outcome.details).toHaveLength(5);
    expect(outcome.details[3]).toContain("3 more");
    expect(outcome.details[4]).toContain("approved exceptions not read");
  });

  it("fails without readable protected paths", () => {
    const { root } = repo();
    expect(oracleOutcome(root, "S-001").ok).toBe(false);
  });
});
