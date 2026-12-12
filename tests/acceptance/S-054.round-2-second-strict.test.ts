// Strict tests for S-054 (ADR 0008), round 2, second reviewer. They assert only what AC2 already
// requires: a pull request that changes a file the base's configuration lists in setupFiles fails
// without the label, however the configuration spells the entry, and the configuration that the
// pull request's base commit holds counts as the base's.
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
const wrap = (setup: string, pre = "", post = "") =>
  [
    'import { defineConfig } from "vitest/config";',
    pre,
    "export default defineConfig({",
    `  test: { include: ["tests/**/*.test.ts"], ${setup} },`,
    "});",
    post,
    "",
  ].join("\n");

/** A repository whose base commit holds `files`, on a topic branch; `link` makes a link of a path. */
function repo(files: Record<string, string>, link?: [string, string]): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-r2-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".sprint/stories"), { recursive: true });
  copyFileSync(WORKFLOW, join(dir, ".sprint/workflow.yaml"));
  put(
    dir,
    ".sprint/stories/S-901.md",
    '---\nid: S-901\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n',
  );
  put(dir, "src/code.ts", "export const one = 1;\n");
  for (const [path, text] of Object.entries(files)) put(dir, path, text);
  if (link) symlinkSync(link[1], join(dir, link[0]));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}
function checkPr(dir: string, baseSha: string, labels: string[] = []) {
  const ev = join(mkdtempSync(join(tmpdir(), "spl-s054-r2-ev-")), "event.json");
  dirs.push(dirname(ev));
  writeFileSync(
    ev,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { sha: baseSha },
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
function change(dir: string, path: string, text: string) {
  put(dir, path, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
}
const main = (dir: string) => git(dir, "rev-parse", "main").trim();
const SETUP = "export const setup = 1;\n";
const base = (config: string, more: Record<string, string> = {}) => ({
  "vitest.config.ts": config,
  "tests/setup.ts": SETUP,
  "tests/a.ts": SETUP,
  "setup.ts": SETUP,
  ...more,
});

describe("S-054 AC2 (strict): a changed setup file fails whatever the entry's spelling", () => {
  const named: [string, string][] = [
    ["a ./ inside the entry", '["tests/./setup.ts"]'],
    ["a double slash inside the entry", '["tests//setup.ts"]'],
  ];
  for (const [what, list] of named) {
    it(`names the file when the entry has ${what}`, () => {
      const dir = repo(base(wrap(`setupFiles: ${list}`)));
      change(dir, "tests/setup.ts", "export const setup = 2;\n");
      const r = checkPr(dir, main(dir));
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("tests/setup.ts");
    });
  }

  const shapes: [string, string][] = [
    ["an entry with no extension", wrap('setupFiles: ["tests/setup"]')],
    [
      "a top-level root key",
      'export default { root: "tests", test: { setupFiles: ["setup.ts"] } };\n',
    ],
    ["a list followed by more code", wrap('setupFiles: ["tests/a.ts"].concat(["tests/setup.ts"])')],
    ["a string sum", wrap('setupFiles: "tests/" + "setup.ts"')],
    ["a shorthand key", wrap("setupFiles", 'const setupFiles = ["tests/setup.ts"];')],
    ["a computed key", wrap('["setupFiles"]: ["tests/setup.ts"]')],
    [
      "an assignment after the config",
      wrap("", "", 'const c = { test: {} }; c.test.setupFiles = ["tests/setup.ts"];'),
    ],
    ["a key in a comment", wrap('setupFiles: ["tests/setup.ts"]', "// see setupFiles")],
    [
      "a relative import of the test options",
      'import shared from "./shared.ts";\nexport default { test: shared };\n',
    ],
  ];
  for (const [what, config] of shapes) {
    it(`fails without the label when the config has ${what} and the file changes`, () => {
      const dir = repo(
        base(config, { "shared.ts": 'export default { setupFiles: ["tests/setup.ts"] };\n' }),
      );
      change(dir, "tests/setup.ts", "export const setup = 2;\n");
      const r = checkPr(dir, main(dir));
      expect(r.code).not.toBe(0);
    });
  }

  it("fails without the label when the listed setup file is a link and its target changes", () => {
    const dir = repo(base(wrap('setupFiles: ["tests/link.ts"]'), { "tests/real.ts": SETUP }), [
      "tests/link.ts",
      "real.ts",
    ]);
    change(dir, "tests/real.ts", "export const setup = 2;\n");
    expect(checkPr(dir, main(dir)).code).not.toBe(0);
  });

  it("names a setup file that only the pull request's base commit lists", () => {
    const dir = repo(base(wrap("")));
    git(dir, "checkout", "-q", "main");
    put(dir, "vitest.config.ts", wrap('setupFiles: ["tests/setup.ts"]'));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main lists a setup file");
    git(dir, "checkout", "-q", "topic");
    change(dir, "tests/setup.ts", "export const setup = 2;\n");
    const without = checkPr(dir, main(dir));
    expect(without.code).not.toBe(0);
    expect(without.out).toContain("tests/setup.ts");
    expect(checkPr(dir, main(dir), ["judge-change-approved"]).code).toBe(0);
  });
});
