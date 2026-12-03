// Stricter acceptance tests for S-021, round 2, written by the clean-context reviewer of its pull
// request under ADR 0008. Locked oracle: do not edit after the strengthen commit.
//
// They assert only what the acceptance criteria already require:
//   - AC4: `spl check dod` lists a symlink or gitlink that a commit after the spec commit puts at
//     the story's own folder entry (tests/fixtures/locked/S-NNN), even when a later commit removes
//     it ("in any commit");
//   - S-010 AC1, which S-021 keeps: a protected file that belongs to no story is locked, and any
//     change to it in the pull request is a modification, also a deletion that a later commit
//     restores.
//
// Each test builds a temp git repository offline, like the locked S-021 tests:
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code,
//                                                tests/acceptance/shared.ts
//          "test(S-042): lock acceptance tests"  the spec commit of S-042
//   topic: branched from main; each case adds the pull request's commits.
// The checks rest on exit codes and on which paths appear in the output, never on wording.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const APPROVE = "oracle-change-approved";

const LOCKED_TEST = "tests/acceptance/S-042.alpha.test.ts";
const LOCKED_FIXTURE = "tests/fixtures/locked/S-042/case-a/in.txt";
const ORIGINAL_TEST = "it('alpha', () => {});\n";
const ORIGINAL_FIXTURE = "input one\n";
const SHA = "1234567890123456789012345678901234567890";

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

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-rs2-"));
  dirs.push(dir);
  return dir;
}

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
    "sprint: 1",
    "depends_on: []",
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

function workflow(protectedPaths = ["tests/acceptance/**", "tests/fixtures/locked/**"]) {
  return [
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
    "    description: Fixture Definition of Done.",
    "    commands:",
    '      - node -e "process.exit(0)"',
    "oracle:",
    "  protected_paths:",
    ...protectedPaths.map((p) => `    - ${JSON.stringify(p)}`),
    "limits:",
    "  max_pr_changed_lines: 600",
    "",
  ].join("\n");
}

type Change = string | null | { link: string } | { gitlink: string };

/** Writes (string), deletes (null), symlinks ({ link }) or stages a gitlink, then commits. */
function commit(dir: string, subject: string, changes: Record<string, Change>) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    rmSync(full, { force: true, recursive: true });
    if (content !== null && typeof content === "object" && "gitlink" in content) {
      git(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", `:(literal)${path}`);
      git(dir, "update-index", "--add", "--cacheinfo", `160000,${content.gitlink},${path}`);
      continue;
    }
    if (content === null) {
      git(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", `:(literal)${path}`);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "object") symlinkSync(content.link, full);
    else writeFileSync(full, content);
    git(dir, "add", "-A", "--", `:(literal)${path}`);
  }
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

/** A repository with main (base + S-042 spec commit) and the branch `topic` checked out. */
function repo(): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\n---\n",
    "src/core.ts": lines(30, "core"),
    "tests/acceptance/shared.ts": "export const shared = 1;\n",
  });
  commit(dir, "test(S-042): lock acceptance tests", {
    [LOCKED_TEST]: ORIGINAL_TEST,
    [LOCKED_FIXTURE]: ORIGINAL_FIXTURE,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();

interface Run {
  code: number | null;
  out: string;
}

function cli(args: string[], env: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Runs `spl check pr` with a pull_request event whose base is `main` and head is HEAD. */
function check(dir: string, labels: string[] = []): Run {
  const payload = {
    action: "synchronize",
    number: 7,
    pull_request: {
      number: 7,
      title: "S-041 fixture change",
      body: "Fixture body.",
      labels: labels.map((name) => ({ name })),
      base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
      head: { ref: "topic", sha: head(dir) },
    },
  };
  const file = join(temp(), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return cli(["check", "pr", "--dir", dir], {
    GITHUB_EVENT_PATH: file,
    GITHUB_EVENT_NAME: "pull_request",
  });
}

function dod(dir: string, id: string): Run {
  return cli(["check", "dod", id, "--dir", dir]);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The path as a whole token. */
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);

function passes(r: Run) {
  expect(r.code, r.out).toBe(0);
}
function fails(r: Run) {
  expect(r.code, r.out).toBe(1);
}

describe("S-021 AC4 (strict-2): the story's own folder entry in any commit", () => {
  it("spl check dod fails when a commit after the spec commit makes the story's fixture folder a symlink or gitlink, removed later", () => {
    const entry = "tests/fixtures/locked/S-041";
    for (const kind of [{ link: "../../support/S-041" }, { gitlink: SHA }]) {
      const dir = repo();
      commit(dir, "test(S-041): lock acceptance tests", {
        "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
      });
      commit(dir, "feat(S-041): code", {
        "src/feature.ts": lines(5, "f"),
        "tests/support/S-041/case-a/in.txt": "input one\n",
        [entry]: kind,
      });
      commit(dir, "feat(S-041): more", { [entry]: null, "src/more.ts": lines(2, "m") });
      expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD", "--", entry)).toBe("");
      const local = dod(dir, "S-041");
      fails(local);
      expect(local.out).toMatch(token(entry));

      const ci = check(dir);
      fails(ci);
      expect(ci.out).toMatch(token(entry));
    }
  });
});

describe("S-010 AC1 (strict-2): a protected file that belongs to no story is locked", () => {
  it("fails a shared file under the oracle paths that a commit deletes and a later commit restores", () => {
    const shared = "tests/acceptance/shared.ts";
    const dir = repo();
    commit(dir, "refactor(S-041): drop the helper", {
      [shared]: null,
      "src/feature.ts": lines(5, "f"),
    });
    commit(dir, "refactor(S-041): bring it back", { [shared]: "export const shared = 1;\n" });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(shared));

    const labelled = check(dir, [APPROVE]);
    passes(labelled);
    expect(labelled.out).toMatch(token(shared));
  });
});
