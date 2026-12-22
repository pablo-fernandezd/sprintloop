import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import {
  checkPullRequest,
  currentCommit,
  gitSupportsAttrSource,
  readConfig,
  validated,
} from "../../../../src/gates/pr/check.js";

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
const git = (dir: string, ...args: string[]) =>
  spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV }).stdout.trim();

const WORKFLOW = (paths: string) =>
  `version: 1\nstates:\n  - id: a\noracle:\n  protected_paths: ${paths}\nlimits:\n  max_pr_changed_lines: 600\n`;

/** A repo whose main has `workflow`, with one more commit on HEAD. */
function repo(workflow: string): { dir: string; base: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-pr-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflow);
  writeFileSync(join(dir, ".sprint", "stories", "S-001.md"), "---\nid: S-001\n---\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat");
  return { dir, base, head: git(dir, "rev-parse", "HEAD") };
}

const pr = (base: string, head: string) => ({
  number: 1,
  title: "S-001 x",
  body: "",
  labels: [],
  baseSha: base,
  headSha: head,
});

describe("validated", () => {
  it("fails closed on an empty or malformed protected_paths", () => {
    const limits = { max_pr_changed_lines: 10 };
    expect(() => validated({ oracle: { protected_paths: [] }, limits }, "HEAD")).toThrow(
      /non-empty/,
    );
    expect(() => validated({ oracle: { protected_paths: [""] }, limits }, "HEAD")).toThrow();
    expect(() => validated({ limits }, "HEAD")).toThrow();
    expect(validated({ oracle: { protected_paths: ["t/**"] }, limits }, "HEAD")).toEqual({
      patterns: ["t/**"],
      limit: 10,
    });
  });
});

describe("readConfig", () => {
  /** Commits `workflow` (null: no such file) on top of HEAD, and returns the commit. */
  const next = (dir: string, workflow: string | null) => {
    const file = join(dir, ".sprint", "workflow.yaml");
    if (workflow === null) rmSync(file);
    else writeFileSync(file, workflow);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", "config");
    return git(dir, "rev-parse", "HEAD");
  };
  const limited = (paths: string, limit: number) =>
    WORKFLOW(paths).replace("max_pr_changed_lines: 600", `max_pr_changed_lines: ${limit}`);

  it("joins the paths and takes the smallest limit of the commits it reads", () => {
    const { dir, base } = repo(limited('["a/**"]', 30));
    const baseSha = next(dir, limited('["b/**"]', 10));
    const head = next(dir, limited('["c/**"]', 20));
    const g = new Git(dir);
    expect(readConfig(g, "", base, head)).toEqual({
      patterns: ["a/**", "c/**"],
      limit: 20,
      limitFrom: ["HEAD"],
    });
    const all = readConfig(g, "", base, head, [{ rev: baseSha, from: "base.sha" }]);
    expect([...all.patterns].sort()).toEqual(["a/**", "b/**", "c/**"]);
    expect([all.limit, all.limitFrom]).toEqual([10, ["base.sha"]]);
  });

  it("leaves out a base commit without the file, and fails on one that is not valid", () => {
    const { dir, base } = repo(limited('["a/**"]', 30));
    const none = next(dir, null);
    const bad = next(dir, "limits: [\n");
    const head = next(dir, limited('["c/**"]', 20));
    const g = new Git(dir);
    expect(readConfig(g, "", none, head)).toEqual({
      patterns: ["c/**"],
      limit: 20,
      limitFrom: ["HEAD"],
    });
    expect(readConfig(g, "", base, head, [{ rev: none, from: "base.sha" }]).limitFrom).toEqual([
      "HEAD",
    ]);
    expect(() => readConfig(g, "", base, head, [{ rev: bad, from: "base branch" }])).toThrow(
      /^base branch: .*does not parse/,
    );
  });
});

describe("currentCommit", () => {
  it("reads the branch's own ref, and tells an absent ref from one that names no commit", () => {
    const { dir, base, head } = repo(WORKFLOW('["a/**"]'));
    const g = new Git(dir);
    git(dir, "update-ref", "refs/remotes/origin/release/1", base);
    git(dir, "update-ref", "refs/remotes/origin/-x", head);
    expect(currentCommit(g, "release/1")).toBe(base);
    expect(currentCommit(g, "-x")).toBe(head);
    // No such ref: another name, a folder of refs, and revision syntax.
    for (const name of ["main", "release", "-x~1"]) {
      const read = () => currentCommit(g, name);
      if (name === "-x~1") expect(read).toThrow(/names no commit/);
      else expect(read()).toBeUndefined();
    }
    git(dir, "symbolic-ref", "refs/remotes/origin/gone", "refs/remotes/origin/none");
    git(dir, "update-ref", "refs/remotes/origin/tree", git(dir, "rev-parse", "HEAD^{tree}"));
    writeFileSync(join(dir, ".git/refs/remotes/origin/broken"), "no id\n");
    for (const name of ["gone", "tree", "broken"]) {
      expect(() => currentCommit(g, name), name).toThrow(/names no commit/);
    }
  });
});

describe("checkPullRequest", () => {
  it("passes a clean pull request", () => {
    const { dir, base, head } = repo(WORKFLOW('["tests/acceptance/**"]'));
    expect(checkPullRequest(dir, pr(base, head)).every((g) => g.ok)).toBe(true);
  });

  it("fails the oracle and size gates when protected_paths is empty", () => {
    const { dir, base, head } = repo(WORKFLOW("[]"));
    const gates = checkPullRequest(dir, pr(base, head));
    expect(gates.find((g) => g.name === "oracle")?.ok).toBe(false);
    expect(gates.find((g) => g.name === "size")?.ok).toBe(false);
  });

  it("says that the install refuses the files, only when it does", () => {
    const line = /^the install of the locked tests refuses these files: /;
    for (const integrity of ["sha512-AA==", "sha1-AA=="]) {
      const { dir, base } = repo(WORKFLOW('["tests/acceptance/**"]'));
      const resolved = "https://registry.npmjs.org/vitest/-/vitest-1.0.0.tgz";
      const packages = { "node_modules/vitest": { version: "1.0.0", resolved, integrity } };
      writeFileSync(
        join(dir, "package-lock.json"),
        JSON.stringify({ lockfileVersion: 3, packages }),
      );
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "lock");
      const gates = checkPullRequest(dir, pr(base, git(dir, "rev-parse", "HEAD")));
      const workflow = gates.find((g) => g.name === "workflow");
      expect(workflow?.ok).toBe(true);
      expect(workflow?.notice).toBe(true);
      expect(workflow?.details[1]).toMatch(/node_modules\/vitest" \(changed/);
      expect(line.test(workflow?.details.at(-1) ?? "")).toBe(integrity.startsWith("sha1-"));
    }
  });

  it("refuses a HEAD that is not the pull request head", () => {
    const { dir, base } = repo(WORKFLOW('["tests/acceptance/**"]'));
    expect(() => checkPullRequest(dir, pr(base, base))).toThrow(/not the pull request head/);
  });
});

describe("gitSupportsAttrSource", () => {
  it("accepts git 2.40 or later (the option itself came with 2.41)", () => {
    expect(gitSupportsAttrSource("git version 2.40.0")).toBe(true);
    expect(gitSupportsAttrSource("git version 2.43.0")).toBe(true);
    expect(gitSupportsAttrSource("git version 3.0.1")).toBe(true);
    expect(gitSupportsAttrSource("git version 2.39.5 (Apple Git-154)")).toBe(false);
    expect(gitSupportsAttrSource("git version 2.34.1")).toBe(false);
    expect(gitSupportsAttrSource("garbage")).toBe(false);
  });
});
