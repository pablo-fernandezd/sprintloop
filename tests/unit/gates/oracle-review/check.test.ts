import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkOracleReview } from "../../../../src/gates/oracle-review/check.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  return gitWith({}, dir, ...args);
}

function gitWith(vars: Record<string, string>, dir: string, ...args: string[]): string {
  const env = { ...ENV, ...vars };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const line = (commit: string, change: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "review_round",
    story: "S-001",
    round: 1,
    stage: "oracle",
    reviewer: "clean-context",
    commit,
    blocking: 1,
    follow_up: 0,
    at: "2026-12-03T10:00:00.000Z",
    ...change,
  });

/** A project with S-001's spec commit, and a commit after it. */
function project(): { dir: string; spec: string; ledger: (...lines: string[]) => void } {
  const dir = mkdtempSync(join(tmpdir(), "spl-oracle-review-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint"));
  mkdirSync(join(dir, "tests"));
  writeFileSync(
    join(dir, ".sprint", "workflow.yaml"),
    'version: 1\noracle: { protected_paths: ["tests/**"] }\n',
  );
  writeFileSync(join(dir, "tests", "S-001.a.test.ts"), "// a\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "tests");
  git(dir, "commit", "-q", "-m", "test(S-001): the thing");
  const spec = git(dir, "rev-parse", "HEAD");
  git(dir, "add", ".sprint");
  git(dir, "commit", "-q", "-m", "chore: the rest");
  const ledger = (...lines: string[]) =>
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), lines.map((l) => `${l}\n`).join(""));
  return { dir, spec, ledger };
}

/** The line that says how to record the review. */
const command = (commit: string) =>
  `spl ledger add-review --stage oracle --story S-001 --commit ${commit} --round <n> --reviewer <role> --blocking <n> --follow-up <n>`;

/** The gate refuses for `why`, and says how to record the review of a commit still to be found. */
function refusedWithoutCommit(dir: string, why: RegExp, story = "S-001"): void {
  const { ok, details } = checkOracleReview(dir, story);
  expect(ok).toBe(false);
  expect(details[0]).toMatch(why);
  expect(details[1]).toMatch(/^put that right first/);
  expect(details[2]).toContain(`the acceptance tests of ${story} need a spec commit`);
  expect(details.join("\n")).not.toContain("stop here");
  expect(details.at(-1)).toBe(command("<spec commit>").replace("S-001", story));
}

/**
 * Two commits whose hashes start with the same 7 digits, both without a parent: the spec commit of
 * S-001, which HEAD is at, and one with no file. The fixed date and messages make the hashes.
 */
function twins(): { dir: string; spec: string; other: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-oracle-review-"));
  dirs.push(dir);
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests", "S-001.a.test.ts"), "// a\n");
  git(dir, "init", "-q", "-b", "main", "--object-format=sha1");
  const empty = git(dir, "write-tree");
  git(dir, "add", "tests");
  const date = "1766232000 +0000";
  const commit = (tree: string, message: string) =>
    gitWith(
      { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      dir,
      "commit-tree",
      tree,
      "-m",
      message,
    );
  const spec = commit(git(dir, "write-tree"), "test(S-001): the thing 4643");
  const other = commit(empty, "chore: apart 1204");
  expect(other).not.toBe(spec);
  expect(other.slice(0, 7)).toBe(spec.slice(0, 7));
  git(dir, "reset", "-q", "--hard", spec);
  mkdirSync(join(dir, ".sprint"));
  writeFileSync(
    join(dir, ".sprint", "workflow.yaml"),
    'version: 1\noracle: { protected_paths: ["tests/**"] }\n',
  );
  return { dir, spec, other };
}

describe("checkOracleReview", () => {
  it("names the spec commit and gives the command that records its review", () => {
    const { dir, spec } = project();
    const { ok, details } = checkOracleReview(dir, "S-001");
    expect(ok).toBe(false);
    expect(details).toHaveLength(4);
    expect(details[0]).toBe("no oracle review of S-001 is recorded");
    expect(details[1]).toContain(`${spec.slice(0, 7)} test(S-001): the thing`);
    expect(details[2]).toMatch(/^if you wrote this story, stop here: .*you do not record it/);
    expect(details[3]).toBe(command(spec));
  });

  it("says that the last review recorded is of another commit", () => {
    const { dir, spec, ledger } = project();
    ledger(line("a".repeat(40)), line("b".repeat(40)), line(spec, { stage: "pr" }));
    const { ok, details } = checkOracleReview(dir, "S-001");
    expect(ok).toBe(false);
    expect(details[0]).toContain("is of bbbbbbb, which is not its spec commit");
    expect(details[0]).toContain("if the tests changed, they need a new review");
    ledger(line(spec), line("b".repeat(40)));
    expect(checkOracleReview(dir, "S-001")).toEqual({ ok: true, details: [] });
  });

  it("fails on a line that could be a review and cannot be read, next to a good one too", () => {
    const { dir, spec, ledger } = project();
    ledger(line(spec), line(spec.slice(0, 7)));
    const one = checkOracleReview(dir, "S-001");
    expect(one.ok).toBe(false);
    expect(one.details[0]).toContain("(line 2): see spl ledger check");
    expect(one.details[1]).toMatch(/^put that right first/);
    expect(one.details[2]).toContain(`${spec.slice(0, 7)} test(S-001): the thing`);
    expect(one.details[3]).toMatch(/^if it then finds no review, /);
    expect(one.details[4]).toBe(command(spec));
    ledger("{", line(spec), line(spec.toUpperCase()), line(spec, { round: 0 }));
    const three = checkOracleReview(dir, "S-001");
    expect(three.ok).toBe(false);
    expect(three.details[0]).toContain("(line 1 and 2 more)");
  });

  it("passes over a wrong line of another kind", () => {
    const { dir, spec, ledger } = project();
    ledger('{"kind":"run","story":"S-001"}', line(spec));
    expect(checkOracleReview(dir, "S-001").ok).toBe(true);
  });

  it("fails when the ledger is not a file", () => {
    const { dir } = project();
    mkdirSync(join(dir, ".sprint", "ledger.jsonl"));
    const { ok, details } = checkOracleReview(dir, "S-001");
    expect(ok).toBe(false);
    expect(details[0]).toContain("cannot be read (not a regular file)");
  });

  it("reads the spec commit from HEAD's history when a branch or a tag has its short hash as name", () => {
    const { dir, spec, ledger } = project();
    const head = git(dir, "rev-parse", "HEAD");
    for (const kind of ["branch", "tag"]) {
      git(dir, kind, spec.slice(0, 7), head);
      ledger(line(head));
      expect(checkOracleReview(dir, "S-001").details[3]).toBe(command(spec));
      ledger(line(spec));
      expect(checkOracleReview(dir, "S-001").ok).toBe(true);
    }
  });

  it("is not misled by a commit of another branch with the same short hash", () => {
    const { dir, spec, other } = twins();
    git(dir, "branch", spec.slice(0, 7), other);
    const ledger = join(dir, ".sprint", "ledger.jsonl");
    writeFileSync(ledger, `${line(other)}\n`);
    expect(checkOracleReview(dir, "S-001").details[3]).toBe(command(spec));
    writeFileSync(ledger, `${line(spec)}\n`);
    expect(checkOracleReview(dir, "S-001").ok).toBe(true);
  });

  it("refuses when two commits of the branch have that short hash, and says what to do", () => {
    const { dir, spec, other } = twins();
    git(dir, "merge", "-q", "--allow-unrelated-histories", "-m", "chore: join", other);
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), `${line(spec)}\n${line(other)}\n`);
    refusedWithoutCommit(
      dir,
      /^2 commits of this branch start with [0-9a-f]{7}, .*on a rebuilt branch .*an approved exception \(ADR 10\)$/,
    );
  });

  it("says what is missing and how to record the review when there is no spec commit", () => {
    const { dir, spec, ledger } = project();
    ledger(line(spec), line(spec, { story: "S-002" }));
    refusedWithoutCommit(dir, /: no spec commit$/, "S-002");
    const shallow = join(dir, "shallow");
    git(dir, "clone", "-q", "--depth", "1", `file://${dir}`, shallow);
    writeFileSync(join(shallow, ".sprint", "ledger.jsonl"), `${line(spec)}\n`);
    refusedWithoutCommit(shallow, /^shallow repository: .*--unshallow/);
    writeFileSync(join(dir, ".sprint", "workflow.yaml"), "version: 1\n");
    refusedWithoutCommit(dir, /oracle\.protected_paths/);
  });
});
