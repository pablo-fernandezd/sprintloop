// Strict tests for S-054 from the round-5 clean review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the locked runner loads as a setup
// file of the base's or the head's configuration fails without `judge-change-approved`, and with
// the label it either names that file or still fails. The runner loads the base's checkout, so
// the configuration it reads is the one git writes there, and the `vitest/config` it imports is
// the one Node and Vite resolve from there. Mutants every locked and strict test let through, each
// of which lets such a change pass unnamed:
//   M1. no check of the git attributes that make checkout write other bytes than the blob's;
//   M2. no check of the name of the package whose scope holds the configuration.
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
 * main: a base commit with `base`, then a commit with `then` (each committed apart, so that an
 * attribute added in `then` does not rewrite a blob of `base`); topic: one commit with `pr`; then
 * main moves on with `after`, so that the pull request's base is past the merge base.
 */
function repo(
  base: Files,
  then: Files,
  pr: (dir: string) => Files,
  after: Files = {},
): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-clean5-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    ".nvmrc": "22\n",
    "package.json": '{ "name": "fixture", "type": "module" }\n',
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
    ...base,
  });
  if (Object.keys(then).length > 0) commit(dir, then);
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, pr(dir));
  if (Object.keys(after).length > 0) {
    git(dir, "checkout", "-q", "main");
    commit(dir, after);
    git(dir, "checkout", "-q", "topic");
  }
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-clean5-ev-"));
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

const changeSetup = () => ({ [SETUP]: "export const alphaSetup = 2;\n" });

describe("S-054 AC2 (round-5 clean strict): the file the runner loads from the checkout", () => {
  it("an entry that checkout rewrites with ident: the expanded name is the file loaded", () => {
    const entry = "tests/setup/hook-$Id$.ts";
    const fixture = repo(
      {
        "vitest.config.ts": config(`    setupFiles: ["${entry}"],`),
        [entry]: "export const decoy = 1;\n",
      },
      { ".gitattributes": "vitest.config.ts ident\n" },
      (dir) => {
        const blob = git(dir, "rev-parse", "HEAD:vitest.config.ts").trim();
        return { [`tests/setup/hook-$Id: ${blob} $.ts`]: "export const loaded = 1;\n" };
      },
    );
    const blob = git(fixture.dir, "rev-parse", "main:vitest.config.ts").trim();
    expectNamedOrClosed(fixture, `hook-$Id: ${blob} $.ts`);
  });

  it("a setup key that the blob comments out and the checkout, with ident, does not", () => {
    const fixture = repo(
      { "vitest.config.ts": config(`    /*$Id:*///$*/ setupFiles: ["${SETUP}"],`) },
      { ".gitattributes": "vitest.config.ts ident\n" },
      changeSetup,
    );
    expectNamedOrClosed(fixture, SETUP);
  });

  it("the same key, with the attribute added by the pull request that changes the setup file", () => {
    const fixture = repo(
      { "vitest.config.ts": config(`    /*$Id:*///$*/ setupFiles: ["${SETUP}"],`) },
      {},
      () => ({ ".gitattributes": "vitest.config.ts ident\n", ...changeSetup() }),
    );
    expectNamedOrClosed(fixture, SETUP);
  });

  const SHARED =
    'export const defineConfig = (c) => ({ ...c, test: { ...c.test, setupFiles: ["tests/setup/alpha.ts"] } });\n';
  const NAMED = JSON.stringify({
    name: "vitest",
    type: "module",
    exports: { "./config": "./tests/shared-config.mjs" },
  });

  it("a package named vitest that the base's configuration imports itself from", () => {
    const fixture = repo(
      {
        "vitest.config.ts": config("    testTimeout: 60_000,"),
        "package.json": `${NAMED}\n`,
        "tests/shared-config.mjs": SHARED,
      },
      {},
      changeSetup,
    );
    expectNamedOrClosed(fixture, SETUP);
  });

  it("the same package name and import, set by the pull request that changes the setup file", () => {
    const fixture = repo({ "vitest.config.ts": config("    testTimeout: 60_000,") }, {}, () => ({
      "package.json": `${NAMED}\n`,
      "tests/shared-config.mjs": SHARED,
      ...changeSetup(),
    }));
    expectNamedOrClosed(fixture, SETUP);
  });

  it("the attribute only on the pull request's base, past the merge base and the head", () => {
    const fixture = repo(
      { "vitest.config.ts": config(`    /*$Id:*///$*/ setupFiles: ["${SETUP}"],`) },
      {},
      changeSetup,
      { ".gitattributes": "vitest.config.ts ident\n" },
    );
    expectNamedOrClosed(fixture, SETUP);
  });

  it("the package name and import only on the pull request's base, past the merge base", () => {
    const fixture = repo(
      { "vitest.config.ts": config("    testTimeout: 60_000,") },
      {},
      changeSetup,
      {
        "package.json": `${NAMED}\n`,
        "tests/shared-config.mjs": SHARED,
      },
    );
    expectNamedOrClosed(fixture, SETUP);
  });
});
