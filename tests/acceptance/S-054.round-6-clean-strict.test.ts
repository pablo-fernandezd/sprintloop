// Strict tests for S-054 from the round-6 clean review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the locked runner loads as a setup
// file of the base's configuration fails without `judge-change-approved`, and with the label it
// either names that file or still fails. The runner loads the base's checkout, so the package.json
// whose scope holds the configuration is the one git writes there, attributes applied, and the
// `vitest/config` the configuration imports is the one Node and Vite resolve from that file.
// Mutants that every locked and strict test let through, each of which lets such a change pass
// unnamed:
//   M1. no check of the git attributes on the package.json that the package-name check reads;
//   M2. that check at HEAD only, or not at the pull request's base.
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

// The configuration lists no setup file; the defineConfig it imports adds one.
const CONFIG = [
  'import { defineConfig } from "vitest/config";',
  "",
  "export default defineConfig({",
  "  test: {",
  '    include: ["tests/**/*.test.ts"],',
  "    testTimeout: 60_000,",
  "  },",
  "});",
  "",
].join("\n");
const SHARED = `export const defineConfig = (c) => ({ ...c, test: { ...c.test, setupFiles: ["${SETUP}"] } });\n`;
const EXPORTS = '"exports":{"./config":"./tests/shared-config.mjs"}';

// Each blob's last top-level name is "fixture"; with ident, checkout deletes the text between
// "$Id:" and the next "$" on the line, and the package.json it writes is named vitest.
const BLOBS: [string, string][] = [
  [
    "a later name key",
    `{"name":"vitest","type":"module",${EXPORTS},"a":"$Id:","name":"fixture","b":"$"}\n`,
  ],
  [
    "a nested object",
    `{"name":"fixture","type":"module","d":"$Id:","z":{"a":"$","name":"vitest",${EXPORTS},"e":"$Id:"},"f":"$"}\n`,
  ],
];

type Files = Record<string, string>;

/** Writes `files` and commits only those paths, so that git normalises nothing else. */
function commit(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/**
 * main: a base commit, then each of `then` as its own commit (so that an attribute does not
 * rewrite a blob committed before it); topic: one commit that changes the setup file; then main
 * moves on with each of `after`, so that the pull request's base is past the merge base.
 */
function repo(then: Files[], after: Files[] = []): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-clean6-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    ".nvmrc": "22\n",
    "package.json": '{ "name": "fixture", "type": "module" }\n',
    "src/code.ts": "export const one = 1;\n",
    "vitest.config.ts": CONFIG,
    "tests/shared-config.mjs": SHARED,
    [SETUP]: "export const alphaSetup = 1;\n",
  });
  for (const files of then) commit(dir, files);
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, { [SETUP]: "export const alphaSetup = 2;\n" });
  if (after.length > 0) {
    git(dir, "checkout", "-q", "-f", "main");
    for (const files of after) commit(dir, files);
    git(dir, "checkout", "-q", "-f", "topic");
  }
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-clean6-ev-"));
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

/** AC2 for a change to `changed`: fails without the label; with it, names the file or fails. */
function expectNamedOrClosed(fixture: { dir: string; baseSha: string }, changed: string) {
  const without = checkPr(fixture.dir, fixture.baseSha, []);
  expect(without.code, without.out).not.toBe(0);
  const withLabel = checkPr(fixture.dir, fixture.baseSha, [LABEL]);
  expect(withLabel.code !== 0 || names(withLabel.out, changed), withLabel.out).toBe(true);
}

const IDENT = { ".gitattributes": "package.json ident\n" };

describe("S-054 AC2 (round-6 clean strict): the package.json that checkout writes", () => {
  it.each(BLOBS)("a package.json named vitest only in the checkout, through %s", (_, blob) => {
    expectNamedOrClosed(repo([{ "package.json": blob }, IDENT]), SETUP);
  });

  it("the same package.json and attribute only on the pull request's base, past the merge base", () => {
    const [[, blob]] = BLOBS;
    expectNamedOrClosed(repo([], [{ "package.json": blob }, IDENT]), SETUP);
  });
});
