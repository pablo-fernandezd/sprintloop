import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkLockedTests } from "../../../../src/gates/tests/check.js";

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
function commit(dir: string, files: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    if (text === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "c");
  return git(dir, "rev-parse", "HEAD").trim();
}
const WORKFLOW = [
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");
const testFile = (title: string) => `import { it } from "vitest";\nit("${title}", () => {});\n`;
const A = "tests/acceptance/S-901.a.test.ts";
const B = "tests/acceptance/S-901.b.test.ts";
const C = "tests/acceptance/S-902.c.test.ts";

function report(dir: string, files: [string, string][]): string {
  const path = join(dir, "..", `${Math.random()}.json`);
  const testResults = files.map(([file, title]) => ({
    name: join(dir, file),
    status: "passed",
    assertionResults: [{ title, status: "passed", ancestorTitles: [] }],
  }));
  writeFileSync(path, JSON.stringify({ testResults }));
  return path;
}

describe("checkLockedTests, files that drop out (S-054 AC3)", () => {
  function repo(): string {
    const root = mkdtempSync(join(tmpdir(), "spl-dropped-"));
    dirs.push(root);
    const dir = join(root, "r");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { ".sprint/workflow.yaml": WORKFLOW, [A]: testFile("a"), [B]: testFile("b") });
    return dir;
  }

  it("compares with the merge base: a file the base added after it is not dropped", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "-b", "topic");
    const head = commit(dir, { "src/x.ts": "1\n" });
    git(dir, "checkout", "-q", "main");
    const base = commit(dir, { [C]: testFile("c") });
    const files: [string, string][] = [
      [A, "a"],
      [B, "b"],
    ];
    const verdict = checkLockedTests(dir, report(dir, files), base, head);
    expect(verdict.ok, verdict.details.join("\n")).toBe(true);
  });

  it("names a file that the merge base locks and the head deletes", () => {
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD").trim();
    git(dir, "checkout", "-q", "-b", "topic");
    const head = commit(dir, { [B]: null });
    const verdict = checkLockedTests(dir, report(dir, [[A, "a"]]), base, head);
    expect(verdict.ok).toBe(false);
    expect(verdict.details.join("\n")).toContain(B);
    expect(verdict.details.join("\n")).not.toContain(A);
  });
});
