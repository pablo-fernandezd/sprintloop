// Stricter acceptance tests for S-021, written by the clean-context reviewer of its pull request
// under ADR 0008. Locked oracle: do not edit after the strengthen commit.
//
// They assert only what the acceptance criteria and Notes already require:
//   - AC5 (Notes: "Diff each merge commit against each of its parents"): a merge commit whose
//     change to a locked file shows only against its second parent is listed, though a later
//     commit (or a later merge) restores the file;
//   - the story's goal that a merge commit cannot hide a change from the oracle, which S-010 AC1
//     and S-009 AC2 already require: a back-dated merge whose subject holds git log record
//     separators does not move the spec commit past a later change;
//   - AC4: an entry under the oracle paths that is a symlink or a gitlink fails `spl check dod`
//     too, also when it is the story's own fixture or test folder; and a symlink or gitlink that
//     a merge commit of the pull request adds is listed even when that merge comes before the
//     story's spec commit and the spec commit removes it, or when .gitmodules says ignore = all;
//   - AC2: a CR-only file counts every line, also past the size of any recount shortcut;
//   - AC7: a symlink path in a counted path, or a locked path under a folder that the pull
//     request's own workflow.yaml protects, that starts with `::` never starts an output line.
//
// Each test builds a temp git repository offline, like the locked S-021 tests:
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code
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
  const dir = mkdtempSync(join(tmpdir(), "spl-rs-"));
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

/**
 * Makes a merge commit on topic with `firstParent` as its first parent and the current topic tip
 * as its second, keeping the first parent's tree (`-s ours`). Returns the merge.
 */
function mergeOnto(dir: string, firstParent: string): string {
  const tip = head(dir);
  git(dir, "checkout", "-q", "--detach", firstParent);
  git(dir, "merge", "-q", "--no-ff", "-s", "ours", "-m", "Merge topic", tip);
  const merge = head(dir);
  git(dir, "checkout", "-q", "-B", "topic", tip);
  return merge;
}

describe("S-021 AC5 (strict): a merge commit is diffed against every parent", () => {
  it("lists locked files a merge drops against its second parent only, restored by a later commit", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    // The merge keeps main~1, which predates S-042's spec commit: against its first parent it
    // changes nothing, against its second (the pull request) it deletes the locked files.
    const merge = mergeOnto(dir, git(dir, "rev-parse", "main~1").trim());
    git(dir, "checkout", "-q", "-B", "topic", merge);
    commit(dir, "fix(S-041): restore", {
      [LOCKED_TEST]: ORIGINAL_TEST,
      [LOCKED_FIXTURE]: ORIGINAL_FIXTURE,
      "src/feature.ts": lines(5, "f"),
    });
    expect(git(dir, "diff", "--name-only", "main", "HEAD", "--", "tests").trim()).toBe("");
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
    expect(r.out).toMatch(token(LOCKED_FIXTURE));
  });

  it("lists them when the restoring commit is itself a merge", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    const merge = mergeOnto(dir, git(dir, "rev-parse", "main~1").trim());
    // Back on the pull request's line, a second merge takes it in and keeps topic's tree, so no
    // commit changes the locked files against its first parent.
    git(dir, "merge", "-q", "--no-ff", "-s", "ours", "-m", "Merge back", merge);
    expect(git(dir, "diff", "--name-only", "main", "HEAD", "--", "tests").trim()).toBe("");
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
    expect(r.out).toMatch(token(LOCKED_FIXTURE));
  });

  it("lists a change after the spec commit, whatever a back-dated merge's subject holds", () => {
    // S-021's goal: a merge commit cannot hide a change from the oracle (S-010 AC1, S-009 AC2).
    // The merge is dated first and its subject carries record separators naming the weakening
    // commit; neither may move the story's spec commit past that commit.
    const path = "tests/acceptance/S-041.beta.test.ts";
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      [path]: "it('beta', () => { expect(1).toBe(2); });\n",
    });
    commit(dir, "feat(S-041): code", {
      [path]: "it.skip('beta', () => {});\n",
      "src/feature.ts": lines(5, "f"),
    });
    const weakening = head(dir);
    const old = { ...GIT_ENV, GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z" };
    const back = { ...old, GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z" };
    const run = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: back });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    run("checkout", "-q", "-b", "side", "main");
    writeFileSync(join(dir, "src/side.ts"), "export const side = 1;\n");
    run("add", "src/side.ts");
    run("commit", "-q", "-m", "chore: side");
    run("checkout", "-q", "-b", "early", "main");
    run("merge", "-q", "--no-ff", "--no-commit", "side");
    writeFileSync(join(dir, path), "it.skip('beta', () => {});\n");
    run("add", "--", path);
    run("commit", "-q", "-m", `Merge branch side\x1e${weakening}\x1f\x1f\x1e`);
    git(dir, "checkout", "-q", "topic");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "early");

    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(path));
    const local = dod(dir, "S-041");
    fails(local);
    expect(local.out).toMatch(token(path));
  });

  it("lists a locked test that a merge takes back to an older version, restored later", () => {
    const dir = repo();
    const spec = git(dir, "rev-parse", "main").trim();
    const stricter = "it('alpha', () => { expect(1).toBe(1); });\n";
    git(dir, "checkout", "-q", "main");
    commit(dir, "fix(S-042): approved oracle change", { [LOCKED_TEST]: stricter });
    git(dir, "checkout", "-q", "-B", "topic");
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    // The merge keeps the spec commit's tree: against its first parent the test is unchanged,
    // against its second it goes back from the approved version to the older one.
    const merge = mergeOnto(dir, spec);
    git(dir, "checkout", "-q", "-B", "topic", merge);
    commit(dir, "fix(S-041): restore", {
      [LOCKED_TEST]: stricter,
      "src/feature.ts": lines(5, "f"),
    });
    expect(git(dir, "diff", "--name-only", "main", "HEAD", "--", "tests").trim()).toBe("");
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(LOCKED_TEST));
    expect(r.out).not.toMatch(token(LOCKED_FIXTURE));
  });
});

describe("S-021 AC4 (strict): protected entries that are not regular files", () => {
  it("spl check dod fails when the story's own fixture folder is a symlink or a gitlink", () => {
    const fixtures = "tests/fixtures/locked/S-041";
    for (const entry of [{ link: "../../support/S-041" }, { gitlink: SHA }]) {
      const dir = repo();
      commit(dir, "test(S-041): lock acceptance tests", {
        "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
        "tests/support/S-041/case-a/in.txt": "input one\n",
        [fixtures]: entry,
      });
      commit(dir, "feat(S-041): code", {
        "src/feature.ts": lines(5, "f"),
        "tests/support/S-041/case-a/in.txt": "input two\n",
      });
      const local = dod(dir, "S-041");
      fails(local);
      expect(local.out).toMatch(token(fixtures));

      const ci = check(dir);
      fails(ci);
      expect(ci.out).toMatch(token(fixtures));
    }
  });

  it("spl check dod fails when the story's own folder under the acceptance tests is a symlink", () => {
    const folder = "tests/acceptance/S-041";
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
      "tests/support/S-041/gamma.test.ts": "it('gamma', () => {});\n",
      [folder]: { link: "../support/S-041" },
    });
    commit(dir, "feat(S-041): code", {
      "src/feature.ts": lines(5, "f"),
      "tests/support/S-041/gamma.test.ts": "it.skip('gamma', () => {});\n",
    });
    const local = dod(dir, "S-041");
    fails(local);
    expect(local.out).toMatch(token(folder));
  });

  it("spl check pr fails a symlink or gitlink that a merge adds before the story's spec commit removes it", () => {
    const path = "tests/acceptance/S-041.zeta.test.ts";
    for (const kind of ["link", "gitlink"]) {
      const dir = repo();
      git(dir, "checkout", "-q", "-b", "side");
      commit(dir, "feat(S-041): side code", { "src/side.ts": lines(3, "s") });
      git(dir, "checkout", "-q", "topic");
      commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
      git(dir, "merge", "-q", "--no-ff", "--no-commit", "side");
      if (kind === "gitlink") {
        git(dir, "update-index", "--add", "--cacheinfo", `160000,${SHA},${path}`);
      } else {
        symlinkSync("../../src/core.ts", join(dir, path));
        git(dir, "add", "--", path);
      }
      git(dir, "commit", "-q", "--no-edit");
      commit(dir, "test(S-041): lock acceptance tests", {
        [path]: null,
        "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
      });
      expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD", "--", "tests")).not.toContain("zeta");
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token(path));

      const labelled = check(dir, [APPROVE]);
      passes(labelled);
      expect(labelled.out).toMatch(token(path));
    }
  });

  it("spl check pr fails a gitlink that .gitmodules marks ignore = all, added and removed again", () => {
    const path = "tests/fixtures/locked/S-042/case-m";
    const dir = repo();
    commit(dir, "feat(S-041): vendor", {
      ".gitmodules": `[submodule "m"]\n\tpath = ${path}\n\turl = ./m\n\tignore = all\n`,
      [path]: { gitlink: SHA },
    });
    commit(dir, "feat(S-041): unvendor", { [path]: null, "src/feature.ts": lines(5, "f") });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token(path));

    const labelled = check(dir, [APPROVE]);
    passes(labelled);
    expect(labelled.out).toMatch(token(path));
  });
});

describe("S-021 AC2 (strict): lone CR counts as a line break, however many lines change", () => {
  const crOnly = (n: number, tag: string) => lines(n, tag).replace(/\n/g, "\r");

  it("fails a new CR-only file of 10,500 lines and passes one of 100", () => {
    const over = repo();
    commit(over, "feat(S-041): code", { "src/long.mjs": crOnly(10_500, "c") });
    fails(check(over));

    const under = repo();
    commit(under, "feat(S-041): code", { "src/short.mjs": crOnly(100, "c") });
    passes(check(under));
  });
});

describe("S-021 AC7 (strict): pull request data never starts a workflow command", () => {
  const commandLine = (out: string) => out.split(/\r\n|\r|\n/).filter((l) => /^\s*::/.test(l));

  it("escapes a symlink path in a counted path that starts with ::", () => {
    for (const name of ["::error::spoof", "  ::warning::spoof"]) {
      const dir = repo();
      commit(dir, "feat(S-041): link", { [name]: { link: "src/core.ts" } });
      const r = check(dir);
      fails(r);
      expect(commandLine(r.out)).toEqual([]);
      expect(r.out).toContain(name.trim());
    }
  });

  it("escapes a locked path under a folder that the pull request's workflow.yaml protects", () => {
    const folder = "::warning::spoof";
    const dir = repo();
    commit(dir, "chore(S-041): config", {
      ".sprint/workflow.yaml": workflow([
        "tests/acceptance/**",
        "tests/fixtures/locked/**",
        `${folder}/**`,
      ]),
    });
    commit(dir, "feat(S-041): helper", { [`${folder}/helper.ts`]: "export const h = 1;\n" });
    const r = check(dir);
    fails(r);
    expect(commandLine(r.out)).toEqual([]);
    expect(r.out).toContain(`${folder}/helper.ts`);
  });
});
