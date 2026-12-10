// Strict acceptance test for S-046 AC5 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 4. It asserts only what AC5 already requires: every `it`/`test` title that is
// a plain string literal in the code of a locked file must appear as a passed test of that file.
// `"\u{0000000041}bc"` is such a literal (its value is "Abc"; a code point escape may have any
// number of leading zeros), and so is `"\u{1F600}"`.
//
// Mutant it kills, which the locked and strict tests at af7bc1b let through: the title scanner that
// looks for the `}` of a `\u{` escape only in the next few characters (c036769), which drops the
// first title, so a report without it passes.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const GIT_ENV = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "a",
  GIT_AUTHOR_EMAIL: "a@b.c",
  GIT_COMMITTER_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@b.c",
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const LOCKED = "tests/acceptance/S-953.escapes.test.ts";

function repo(): { dir: string; base: string } {
  const dir = temp("spl-s046e-");
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": [
      "version: 1",
      "states:",
      "  - id: in_progress",
      "transitions: []",
      "gates: {}",
      "oracle:",
      "  protected_paths:",
      '    - "tests/acceptance/**"',
      "limits:",
      "  max_pr_changed_lines: 600",
      "",
    ].join("\n"),
    "vitest.config.ts":
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
    [LOCKED]: [
      'import { it } from "vitest";',
      "",
      'it("\\u{0000000041}bc", () => {});',
      'it("\\u{1F600}", () => {});',
      'it("plain", () => {});',
      "",
    ].join("\n"),
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { "src/code.ts": "export const code = 1;\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: head");
  return { dir, base };
}

function judge(dir: string, base: string, titles: string[]) {
  const file = join(temp("spl-s046e-report-"), "report.json");
  const report = {
    testResults: [
      {
        name: join(dir, LOCKED),
        status: "passed",
        assertionResults: titles.map((title) => ({
          ancestorTitles: [],
          title,
          fullName: title,
          status: "passed",
        })),
      },
    ],
  };
  writeFileSync(file, JSON.stringify(report));
  const r = spawnSync(
    process.execPath,
    [CLI, "check", "tests", "--report", file, "--base", base, "--dir", dir],
    { encoding: "utf8", env: GIT_ENV, timeout: 60_000 },
  );
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-046 AC5 (strict): a literal title written with code point escapes is required", () => {
  it("passes the report with every title, and fails it, naming the title, when one is missing", () => {
    const { dir, base } = repo();
    const all = judge(dir, base, ["Abc", "\u{1F600}", "plain"]);
    expect(all.code, all.out).toBe(0);
    // The same number of passed tests, but "Abc" is not among them.
    const missing = judge(dir, base, ["\u{1F600}", "plain", "invented"]);
    expect(missing.code, missing.out).toBe(1);
    expect(missing.out).toContain('"Abc"');
  });
});
