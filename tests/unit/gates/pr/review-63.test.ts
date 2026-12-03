// Fixes from the reviews of PR #63 (S-021): security B1, N3, N4 and N7; clean review B3.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { lockedChanges } from "../../../../src/gates/pr/locked.js";
import { diffLines, measure } from "../../../../src/gates/pr/size.js";

const dirs: string[] = [];
afterEach(() => {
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
const SHA = "1234567890123456789012345678901234567890";
const PATTERNS = ["tests/acceptance/**", "tests/fixtures/locked/**"];

/** Writes files ({ link } for a symlink, { gitlink } for a gitlink, null to delete) and commits. */
function commit(
  dir: string,
  files: Record<string, string | null | { link: string } | { gitlink: string }>,
) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    git(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", path);
    if (content === null) continue;
    if (typeof content === "object" && "gitlink" in content) {
      git(dir, "update-index", "--add", "--cacheinfo", `160000,${content.gitlink},${path}`);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "object") symlinkSync(content.link, full);
    else writeFileSync(full, content);
    git(dir, "add", "-A", "--", path);
  }
  git(dir, "commit", "-q", "--allow-empty", "-m", "change");
}

function repo(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-r63-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { "src/core.ts": "export const c = 1;\n" });
  return { dir, base: git(dir, "rev-parse", "HEAD") };
}

describe("diffLines", () => {
  it("counts added plus deleted lines, with lone CR, U+2028 and U+2029 as breaks", () => {
    expect(diffLines("", "")).toBe(0);
    expect(diffLines("a\nb\n", "a\nb\n")).toBe(0);
    expect(diffLines("", "a\rb\rc\r")).toBe(3);
    expect(diffLines("a b c\n", "")).toBe(3);
    expect(diffLines("a\rb\rc\r", "a\rB\rc\r")).toBe(2);
    expect(diffLines("a\nb", "a\nb\n")).toBe(2);
    expect(diffLines("x\ny\nz\n", "y\nz\nw\n")).toBe(2);
  });

  it("returns the size of the differing middle past the cap, never less", () => {
    const a = Array.from({ length: 300 }, (_, i) => `a${i}\r`).join("");
    const b = Array.from({ length: 300 }, (_, i) => `b${i}\r`).join("");
    expect(diffLines(a, b)).toBe(600);
    expect(diffLines(a, b, 10)).toBe(600);
  });
});

describe("measure, after the review of PR #63", () => {
  it("ignores a pull request's .gitattributes when it recounts hidden line breaks (B1)", () => {
    const code = `${Array.from({ length: 2000 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n/*   */\n`;
    for (const attrs of [
      "a working-tree-encoding=UTF-16LE\nb working-tree-encoding=UTF-16LE\n",
      "? working-tree-encoding=UTF-16LE\n",
      "* -diff\n",
      "a filter=x\nb filter=x\n",
    ]) {
      const { dir, base } = repo();
      commit(dir, { ".gitattributes": attrs, "src/big.mjs": code });
      expect(measure(new Git(dir), base).code, attrs).toBeGreaterThanOrEqual(2002);
    }
  });

  it("refuses a gitlink in a counted path, also when .gitmodules says ignore = all (N3, N4)", () => {
    const { dir, base } = repo();
    commit(dir, {
      ".gitmodules": '[submodule "x"]\n\tpath = src/vendor\n\turl = ./x\n\tignore = all\n',
      "src/vendor": { gitlink: SHA },
    });
    expect(measure(new Git(dir), base).links).toEqual(["src/vendor"]);
  });
});

describe("lockedChanges, after the review of PR #63", () => {
  it("flags a folder above a protected one that is a symlink (N7)", () => {
    const { dir, base } = repo();
    commit(dir, { "src/fx/locked/S-041/case-a/in.txt": "1\n", tests: { link: "src/fx" } });
    const paths = lockedChanges(new Git(dir), dir, "", PATTERNS, base).map((c) => c.path);
    expect(paths).toContain("tests");

    const { dir: deeper, base: b2 } = repo();
    commit(deeper, { "tests/unit/a.ts": "a\n", "tests/fixtures": { link: "../src" } });
    const deep = lockedChanges(new Git(deeper), deeper, "", PATTERNS, b2).map((c) => c.path);
    expect(deep).toEqual(["tests/fixtures"]);
  });

  it("flags an ancestor symlink that only an earlier commit had (N7)", () => {
    const { dir, base } = repo();
    commit(dir, { "tests/fixtures": { link: "../src" } });
    commit(dir, { "tests/fixtures": null, "tests/fixtures/locked/S-041/a/in.txt": "x\n" });
    const paths = lockedChanges(new Git(dir), dir, "", PATTERNS, base).map((c) => c.path);
    expect(paths).toContain("tests/fixtures");
  });

  it("sees a gitlink that .gitmodules marks ignore = all (N3)", () => {
    const { dir, base } = repo();
    const path = "tests/acceptance/S-041.beta.test.ts";
    commit(dir, {
      ".gitmodules": `[submodule "x"]\n\tpath = ${path}\n\turl = ./x\n\tignore = all\n`,
      [path]: { gitlink: SHA },
    });
    commit(dir, { [path]: null });
    const paths = lockedChanges(new Git(dir), dir, "", PATTERNS, base).map((c) => c.path);
    expect(paths).toContain(path);
  });

  it("leaves symlinks outside the protected folders alone", () => {
    const { dir, base } = repo();
    commit(dir, {
      "tests/lib/alias.ts": { link: "real.ts" },
      "tests/fixtures/other": { link: "x" },
    });
    expect(lockedChanges(new Git(dir), dir, "", PATTERNS, base)).toEqual([]);
  });

  it("does not list a shared protected file that only a merge of main brings in (clean review B3)", () => {
    for (const path of ["tests/acceptance/shared.ts", "tests/fixtures/locked/common/data.txt"]) {
      const { dir } = repo();
      commit(dir, { [path]: "one\n" });
      git(dir, "checkout", "-q", "-b", "topic");
      commit(dir, { "src/feature.ts": "export const f = 1;\n" });
      git(dir, "checkout", "-q", "main");
      commit(dir, { [path]: "two\n", "tests/acceptance/new-helper.ts": "h\n" });
      git(dir, "checkout", "-q", "topic");
      git(dir, "merge", "-q", "--no-edit", "main");
      const base = git(dir, "merge-base", "main", "HEAD");
      expect(lockedChanges(new Git(dir), dir, "", PATTERNS, base)).toEqual([]);

      commit(dir, { [path]: "three\n" });
      commit(dir, { [path]: "two\n" });
      const listed = lockedChanges(new Git(dir), dir, "", PATTERNS, base).map((c) => c.path);
      expect(listed).toEqual([path]);
    }
  });
});
