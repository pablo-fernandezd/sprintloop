// Fourth round of stricter acceptance tests for S-009, written by the pull request's
// clean-context reviewer under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md).
// They assert only what AC2 already requires:
//   - AC2: a local grafts file cannot rewrite the history the check reads, so a committed change
//     to a locked file is still caught;
//   - AC2: the check sees the files as git does: where git ignores the executable bit
//     (core.fileMode false), a clean checkout whose files look executable is unchanged.
//
// They reuse the locked seed tests/fixtures/locked/S-009/seed as is, with the history of the
// locked tests ("chore: base", then "test(S-041): lock acceptance tests"). The story checked is
// S-041.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SEED = resolve("tests/fixtures/locked/S-009/seed");
const CLI = resolve("dist/cli.js");

const FIRST = "tests/acceptance/S-041.first.txt";
const SECOND = "tests/acceptance/S-041.second.txt";
const INPUT = "tests/fixtures/locked/S-041/case-a/input.txt";
const EXPECT = "tests/fixtures/locked/S-041/case-a/expect.txt";
const ORACLE = [FIRST, SECOND, INPUT, EXPECT];

const PASS = ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"];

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

function workflowText(commands: string[]): string {
  return `${[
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
    ...commands.map((c) => `      - ${JSON.stringify(c)}`),
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
  ].join("\n")}\n`;
}

/** A temp copy of the seed: "chore: base", then the spec commit of S-041. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-qs4-"));
  dirs.push(dir);
  cpSync(SEED, dir, { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflowText(PASS));
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests/acceptance/S-041.*");
  git(dir, "reset", "-q", "--", "tests/fixtures/locked/S-041");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test(S-041): lock acceptance tests");
  return dir;
}

function commit(dir: string, subject: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD").trim();
}

interface Run {
  code: number | null;
  out: string;
}

function dod(dir: string): Run {
  const r = spawnSync(process.execPath, [CLI, "check", "dod", "S-041", "--dir", dir], {
    encoding: "utf8",
    env: GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
  });
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  return { code: r.status, out: mask(`${r.stdout}${r.stderr}`) };
}

/** Writes the repository's own grafts file, which git reads unless told otherwise. */
function graft(dir: string, lines: string[]): void {
  const file = git(dir, "rev-parse", "--git-path", "info/grafts").trim();
  const path = resolve(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token: not a prefix of a longer path. */
const token = (path: string) => new RegExp(`(?<![\\w./-])${escapeRe(path)}(?![\\w./-])`);

describe("S-009 AC2 (strict-4): local git settings cannot hide a committed change", () => {
  it("does not pass a weakening commit that a grafts file turns into a root commit", () => {
    const dir = repo();
    const weak = commit(dir, "feat(S-041): weaken", { [FIRST]: "weaker\n" });
    // With the graft, git sees the weakening commit as the first one, holding every oracle file.
    graft(dir, [weak]);
    const run = dod(dir);
    expect(run.code, run.out).not.toBe(0);
    expect(run.code).not.toBeNull();
  });

  it("does not pass a change and its revert that a grafts file cuts out of the history", () => {
    const dir = repo();
    const spec = git(dir, "rev-parse", "HEAD").trim();
    commit(dir, "feat(S-041): weaken", { [FIRST]: "weaker\n" });
    const back = commit(dir, "fix(S-041): put it back", {
      [FIRST]: git(dir, "show", `${spec}:${FIRST}`),
    });
    // With the graft, the revert's parent is the spec commit: the weakening commit disappears.
    graft(dir, [`${back} ${spec}`]);
    const run = dod(dir);
    expect(run.code, run.out).not.toBe(0);
    expect(run.code).not.toBeNull();
  });
});

describe("S-009 AC2 (strict-4): the check sees the story's files as git does", () => {
  it("passes a clean checkout whose files look executable where git ignores the bit", () => {
    const dir = repo();
    git(dir, "config", "core.fileMode", "false");
    for (const path of ORACLE) chmodSync(join(dir, path), 0o755);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, FIRST)).mode & 0o111).not.toBe(0);
    }
    expect(git(dir, "status", "--porcelain", "--", ...ORACLE)).toBe("");
    const run = dod(dir);
    expect(run.code, run.out).toBe(0);
    for (const path of ORACLE) expect(token(path).test(run.out), `${path} not listed`).toBe(false);
  });
});
