// Strict tests for S-054 from the round-5 security review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the locked runner loads as a setup
// file of the base's configuration fails without `judge-change-approved`, and with the label it
// either names that file or still fails. Here the file the runner loads is not the one a plain
// read of the blobs shows: checkout rewrites the configuration or the setup file, or the
// configuration's import resolves to a file of the base. Mutants every locked and strict test let
// through, each of which lets such a change pass unnamed:
//   M1. no check of the attributes on the configuration and its setup files;
//   M2. no check of the package.json name above the configuration and action/;
//   M3. that name checked above the configuration only, not above action/;
//   M4. the attributes checked on the configuration only, not on its setup files.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";
const SETUP = "tests/setup/alpha.ts";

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

const WORKFLOW = [
  "version: 1",
  "gates:",
  "  dor:",
  "    description: Ready.",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  '    - "tests/fixtures/locked/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

const STORY = [
  "---",
  "id: S-901",
  'title: "Fixture S-901"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "scope:",
  '  include: ["src/**"]',
  "---",
  "",
  "## Acceptance criteria",
  "",
  "- **AC1.** Given a, When b, Then c.",
  "",
].join("\n");

const IMPORT = 'import { defineConfig } from "vitest/config";\n';
const config = (test: string) =>
  `${IMPORT}\nexport default defineConfig({\n  test: {\n    include: ["tests/**/*.test.ts"],\n${test}\n  },\n});\n`;

type Files = Record<string, string>;

/** Commits exactly `files` (only those paths are added, so git normalises nothing else). */
function commit(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/** main: the fixture, then each of `base` as its own commit; topic: one commit of `changed`. */
function repo(base: Files[], changed: Files): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec5-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    ".nvmrc": "22\n",
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
  });
  for (const files of base) commit(dir, files);
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, changed);
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec5-ev-"));
  dirs.push(evDir);
  const event = join(evDir, "event.json");
  writeFileSync(
    event,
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
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", event], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_ACTIONS: "true" },
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Whether a line outside the size gate's names `needle` (the size gate names its limit). */
function names(out: string, needle: string): boolean {
  let inSize = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inSize = /^[✓✗!] size:/.test(line);
    if (!inSize && line.includes(needle)) return true;
  }
  return false;
}

/** AC2 for a change to the setup file: fails without the label; with it, names it or fails. */
function expectNamedOrClosed(base: Files[], changed: Files) {
  const { dir, baseSha } = repo(base, changed);
  const without = checkPr(dir, baseSha, []);
  expect(without.code, without.out).not.toBe(0);
  const withLabel = checkPr(dir, baseSha, [LABEL]);
  expect(withLabel.code !== 0 || names(withLabel.out, SETUP), withLabel.out).toBe(true);
}

const HOOK = { [SETUP]: "export const alphaSetup = 2;\n" };

describe("S-054 AC2 (round-5 security strict): a setup file the runner loads is named or fails", () => {
  it("a setup entry that checkout's ident attribute turns from a comment into code", () => {
    expectNamedOrClosed(
      [
        { "vitest.config.ts": config(`    /*$Id:*///$*/ setupFiles: ["${SETUP}"],`) },
        { ".gitattributes": "vitest.config.ts ident\n" },
      ],
      HOOK,
    );
  });

  it("an ident attribute that the pull request adds to a listed setup file", () => {
    expectNamedOrClosed(
      [
        { "vitest.config.ts": config(`    setupFiles: ["${SETUP}"],`) },
        { [SETUP]: 'export const alphaSetup = "$Id:";/*$*/ globalThis.alphaSetup = 1;\n' },
      ],
      { ".gitattributes": `${SETUP} ident\n` },
    );
  });

  it("a package.json named vitest, whose own file the configuration's import loads", () => {
    expectNamedOrClosed(
      [
        {
          "vitest.config.ts": config("    testTimeout: 60_000,"),
          "package.json": `${JSON.stringify({
            name: "vitest",
            private: true,
            type: "module",
            exports: { "./config": "./tests/shared.mjs" },
          })}\n`,
          "tests/shared.mjs": `export const defineConfig = (c) => ({ ...c, test: { ...c.test, setupFiles: ["${SETUP}"] } });\n`,
        },
      ],
      HOOK,
    );
  });

  it("a package.json named vite above action/, whose own file the runner's import loads", () => {
    expectNamedOrClosed(
      [
        {
          "vitest.config.ts": config("    testTimeout: 60_000,"),
          "action/package.json": `${JSON.stringify({
            name: "vite",
            type: "module",
            exports: { ".": "./shim.mjs" },
          })}\n`,
          "action/shim.mjs": `export const loadConfigFromFile = async () => ({ config: { test: { setupFiles: ["${SETUP}"] } } });\n`,
        },
      ],
      HOOK,
    );
  });
});
