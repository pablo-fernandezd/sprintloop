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
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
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

describe("checkOracleReview", () => {
  it("names the spec commit and gives the command that records its review", () => {
    const { dir, spec } = project();
    const { ok, details } = checkOracleReview(dir, "S-001");
    expect(ok).toBe(false);
    expect(details).toHaveLength(3);
    expect(details[0]).toBe("no oracle review of S-001 is recorded");
    expect(details[1]).toContain(`${spec.slice(0, 7)} test(S-001): the thing`);
    expect(details[2]).toBe(
      `spl ledger add-review --stage oracle --story S-001 --commit ${spec} --round <n> --reviewer <role> --blocking <n> --follow-up <n>`,
    );
  });

  it("says that the last review recorded is of another commit", () => {
    const { dir, spec, ledger } = project();
    ledger(line("a".repeat(40)), line("b".repeat(40)), line(spec, { stage: "pr" }));
    const { ok, details } = checkOracleReview(dir, "S-001");
    expect(ok).toBe(false);
    expect(details[0]).toContain("is of bbbbbbb, which is not its spec commit");
    ledger(line(spec), line("b".repeat(40)));
    expect(checkOracleReview(dir, "S-001")).toEqual({ ok: true, details: [] });
  });

  it("fails on a line that could be a review and cannot be read, next to a good one too", () => {
    const { dir, spec, ledger } = project();
    ledger(line(spec), line(spec.slice(0, 7)));
    const one = checkOracleReview(dir, "S-001");
    expect(one.ok).toBe(false);
    expect(one.details[0]).toContain("(line 2): see spl ledger check");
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

  it("fails when a branch or a tag has the spec commit's short hash as its name", () => {
    const { dir, spec, ledger } = project();
    git(dir, "branch", spec.slice(0, 7), "HEAD");
    ledger(line(spec), line(git(dir, "rev-parse", "HEAD")));
    expect(() => checkOracleReview(dir, "S-001")).toThrow(/also the name of a branch or a tag/);
  });

  it("fails for a story with no spec commit, and without oracle.protected_paths", () => {
    const { dir, spec, ledger } = project();
    ledger(line(spec), line(spec, { story: "S-002" }));
    expect(() => checkOracleReview(dir, "S-002")).toThrow(/no spec commit/);
    writeFileSync(join(dir, ".sprint", "workflow.yaml"), "version: 1\n");
    expect(() => checkOracleReview(dir, "S-001")).toThrow(/oracle\.protected_paths/);
  });
});
