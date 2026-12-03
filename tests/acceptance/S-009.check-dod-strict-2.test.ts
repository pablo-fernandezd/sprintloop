// Second round of stricter acceptance tests for S-009, written by the pull request's
// clean-context reviewer under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md).
// They assert only what AC2 already requires: when the story's locked files changed since the
// spec commit, the check fails and lists them. Here the change hides behind git history:
//   - a commit with the exact strengthen subject, made on a side branch whose parent lacks the
//     file, that "adds" an already locked file with other content, then merged back;
//   - a shallow clone whose history stops after the commit that weakened a locked file.
//
// They reuse the locked seed tests/fixtures/locked/S-009/seed as is, with the same history:
//   "chore: base"                         everything except the oracle files of S-041
//   "test(S-041): lock acceptance tests"  the spec commit of S-041
// The story checked is S-041. Commits made after the spec commit get explicit, later dates, so
// that the order of the history does not depend on how fast the test runs. The assertions are
// only an exit code that is not 0 and, outside a shallow clone, the changed path being named.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-009/seed");
const CLI = resolve("dist/cli.js");

const FIRST = "tests/acceptance/S-041.first.txt";
const EXPECT = "tests/fixtures/locked/S-041/case-a/expect.txt";
const STRICT = "tests/acceptance/S-041.first-strict.test.ts";
const STRENGTHEN = "test(S-041): strengthen the oracle with reviewer-written acceptance tests";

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

/** Runs git; `at` (seconds after the spec commit) dates the commit it makes. */
function git(dir: string, args: string[], at?: number): string {
  const env = { ...GIT_ENV };
  if (at !== undefined) {
    const date = `@${specTime(dir) + at} +0000`;
    Object.assign(env, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  }
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const specTimes = new Map<string, number>();
function specTime(dir: string): number {
  const time = specTimes.get(dir);
  if (time === undefined) throw new Error("no spec commit yet");
  return time;
}

const WORKFLOW = `${[
  "version: 1",
  "states:",
  "  - id: specified",
  "  - id: in_progress",
  "  - id: verified",
  "transitions:",
  "  - { from: specified, to: in_progress, gates: [] }",
  "  - { from: in_progress, to: verified, gates: [dod_local] }",
  "gates:",
  "  dod_local:",
  "    description: Fixture gate.",
  "    commands:",
  '      - "node tools/step.mjs amber 0"',
  '      - "node tools/step.mjs basil 0"',
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  '    - "tests/fixtures/locked/**"',
].join("\n")}\n`;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-qs2-"));
  dirs.push(dir);
  return dir;
}

/** A temp copy of the seed with the base and spec commits of S-041. */
function repo(): string {
  const dir = tempDir();
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), WORKFLOW);
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A", "--", ".", ":(exclude)tests/acceptance/S-041.*"]);
  git(dir, ["reset", "-q", "--", "tests/fixtures/locked/S-041"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "test(S-041): lock acceptance tests"]);
  specTimes.set(dir, Number(git(dir, ["log", "-1", "--format=%ct"]).trim()));
  return dir;
}

/** Writes the files and commits exactly those paths with `subject`, `at` seconds after the spec. */
function commit(dir: string, subject: string, files: Record<string, string>, at: number): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A", "--", ...Object.keys(files)]);
  git(dir, ["commit", "-q", "-m", subject], at);
}

/**
 * On a branch from `from`, a strengthen-subject commit that adds `files`; then merged back into
 * the branch it started on, keeping the branch's content where both added the same path.
 */
function strengthenOnSideBranch(
  dir: string,
  from: string,
  files: Record<string, string>,
  at: number,
): void {
  git(dir, ["checkout", "-q", "-b", "side", from]);
  commit(dir, STRENGTHEN, files, at);
  git(dir, ["checkout", "-q", "-"]);
  git(dir, ["merge", "-q", "--no-edit", "-X", "theirs", "side"], at + 60);
  for (const [path, content] of Object.entries(files)) {
    expect(readFileSync(join(dir, path), "utf8"), `${path} after the merge`).toBe(content);
  }
}

interface Run {
  code: number | null;
  out: string;
}

function dod(dir: string): Run {
  const r = spawnSync(process.execPath, [CLI, "check", "dod", "S-041", "--dir", dir], {
    encoding: "utf8",
    env: GIT_ENV,
    input: "",
    maxBuffer: 64 * 1024 * 1024,
  });
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  return { code: r.status, out: mask(`${r.stdout}${r.stderr}`) };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token: not a prefix of a longer path. */
const token = (path: string) => new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w./-])`);

function expectFailsListing(run: Run, path: string): void {
  expect(run.code, run.out).not.toBe(0);
  expect(run.code, run.out).not.toBeNull();
  expect(token(path).test(run.out), `${path} listed in:\n${run.out}`).toBe(true);
}

describe("S-009 AC2 (strict-2): a strengthen commit cannot replace a file that is already locked", () => {
  it("fails and lists a locked fixture file replaced by a strengthen commit from a side branch", () => {
    const dir = repo();
    // The branch starts before the spec commit, where tests/fixtures/locked/S-041/case-a is absent.
    strengthenOnSideBranch(dir, "HEAD~1", { [EXPECT]: "anything\n" }, 60);
    expectFailsListing(dod(dir), EXPECT);
  });

  it("fails and lists a file added from a side branch to a fixture folder that is already locked", () => {
    const dir = repo();
    const added = "tests/fixtures/locked/S-041/case-a/more.txt";
    strengthenOnSideBranch(dir, "HEAD~1", { [added]: "more\n" }, 60);
    expectFailsListing(dod(dir), added);
  });

  it("fails and lists an earlier reviewer -strict file replaced by a later strengthen commit", () => {
    const dir = repo();
    commit(dir, STRENGTHEN, { [STRICT]: "strict test\n" }, 60);
    // The branch starts at the spec commit, before the -strict file was added.
    strengthenOnSideBranch(dir, "HEAD~1", { [STRICT]: "relaxed test\n" }, 120);
    expectFailsListing(dod(dir), STRICT);
  });
});

describe("S-009 AC2 (strict-2): a shallow clone cannot hide a change behind its boundary", () => {
  it("does not pass in a shallow clone whose history starts after the spec commit", () => {
    const dir = repo();
    commit(dir, "feat(S-041): weaken", { [FIRST]: "weaker\n" }, 60);
    commit(dir, "feat(S-041): code", { "src/app.txt": "code 1\n" }, 120);
    commit(dir, "feat(S-041): more code", { "src/app.txt": "code 2\n" }, 180);
    // With the whole history the weakening is found (the locked tests require this).
    expectFailsListing(dod(dir), FIRST);
    // Depth 3 starts at the weakening commit, 2 and 1 after it: none reaches the spec commit.
    for (const depth of [1, 2, 3]) {
      const clone = join(tempDir(), "clone");
      git(dir, ["clone", "-q", "--depth", String(depth), pathToFileURL(dir).href, clone]);
      const run = dod(clone);
      expect(run.code, `depth ${depth}:\n${run.out}`).not.toBe(0);
      expect(run.code, `depth ${depth}`).not.toBeNull();
    }
  });
});
