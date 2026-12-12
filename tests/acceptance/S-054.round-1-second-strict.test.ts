// Strict tests for S-054 (ADR 0008), round 1, second reviewer. They assert only what AC2 already
// requires: a renamed or retyped file that the judge trusts is still a change, and a pull request
// without the label fails however many changes it makes.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const WORKFLOW = resolve(".sprint/workflow.yaml");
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
  return r.stdout;
}
function put(dir: string, path: string, text: string) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
const CONFIG = [
  'import { defineConfig } from "vitest/config";',
  "export default defineConfig({",
  '  test: { include: ["tests/**/*.test.ts"], setupFiles: ["./tests/setup/alpha.ts"] },',
  "});",
  "",
].join("\n");

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-strict-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".sprint/stories"), { recursive: true });
  copyFileSync(WORKFLOW, join(dir, ".sprint/workflow.yaml"));
  put(
    dir,
    ".sprint/stories/S-901.md",
    '---\nid: S-901\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n',
  );
  put(dir, "vitest.config.ts", CONFIG);
  put(dir, "tests/setup/alpha.ts", "export const alpha = 1;\n");
  put(dir, ".nvmrc", "22\n");
  put(dir, "src/code.ts", "export const one = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}
function checkPr(dir: string, labels: string[] = []) {
  const ev = join(mkdtempSync(join(tmpdir(), "spl-s054-strict-ev-")), "event.json");
  dirs.push(dirname(ev));
  writeFileSync(
    ev,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { sha: git(dir, "rev-parse", "main").trim() },
        head: { sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", ev], {
    encoding: "utf8",
    env: { ...ENV, GITHUB_ACTIONS: "true" },
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
function commitAll(dir: string) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
}
const namesLine = (out: string, needle: string) =>
  out.split("\n").some((l) => l.includes(needle) && !/max_pr_changed_lines/.test(l));

describe("S-054 AC2 (strict): every route to a change is named", () => {
  it("names .nvmrc when the head moves it to another path unchanged", () => {
    const dir = repo();
    git(dir, "mv", ".nvmrc", "src/nvmrc-copy");
    commitAll(dir);
    const r = checkPr(dir);
    expect(r.code).not.toBe(0);
    expect(namesLine(r.out, '".nvmrc"')).toBe(true);
  });

  it("names a setup file of the base's config that the head moves, config unchanged", () => {
    const dir = repo();
    git(dir, "mv", "tests/setup/alpha.ts", "tests/setup/alpha-moved.ts");
    commitAll(dir);
    const r = checkPr(dir);
    expect(r.code).not.toBe(0);
    expect(namesLine(r.out, "tests/setup/alpha.ts")).toBe(true);
  });

  it("names a setup file that the head replaces with a link", () => {
    const dir = repo();
    put(dir, "tests/other.ts", "export {};\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "other");
    git(dir, "checkout", "-q", "main");
    git(dir, "merge", "-q", "--ff-only", "topic");
    git(dir, "checkout", "-q", "-b", "topic2");
    rmSync(join(dir, "tests/setup/alpha.ts"));
    symlinkSync("../other.ts", join(dir, "tests/setup/alpha.ts"));
    commitAll(dir);
    const r = checkPr(dir);
    expect(r.code).not.toBe(0);
    expect(namesLine(r.out, "tests/setup/alpha.ts")).toBe(true);
  });

  it("fails without the label, and passes with it, however many changes there are", () => {
    const dir = repo();
    put(dir, "vitest.config.ts", `${CONFIG}// tuned\n`);
    put(dir, "tests/setup/alpha.ts", "export const alpha = 2;\n");
    put(dir, ".nvmrc", "24\n");
    put(dir, "vitest.config.mts", "export default {};\n");
    commitAll(dir);
    const without = checkPr(dir);
    expect(without.code).not.toBe(0);
    for (const n of ["vitest.config.ts", "vitest.config.mts", "tests/setup/alpha.ts", ".nvmrc"]) {
      expect(namesLine(without.out, n), n).toBe(true);
    }
    const label = checkPr(dir, ["judge-change-approved"]);
    expect(label.code).toBe(0);
    expect(namesLine(label.out, ".nvmrc")).toBe(true);
  });
});
