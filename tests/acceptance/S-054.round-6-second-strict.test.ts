// Strict tests for S-054 from the round-6 second-model review (ADR 0008). They assert only what
// AC2 already requires: a change to a file that the locked runner loads from the base fails without
// `judge-change-approved` when checkout would write other bytes than the blob read. Mutants every
// earlier locked and strict file lets through:
//   M1. no attribute check on the package.json files read for the package name;
//   M2. no attribute check on the files of action/;
//   M3. action/ checked only at the head, not at the base;
//   M4. only the top level of action/ checked (no recursion);
//   M5. action/ file names listed without -z (a name with a newline is quoted and missed);
//   M6. no package-name check on a listed setup file's own scope;
//   M7. no byte order mark strip (a valid package.json then fails every pull request).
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
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec6b-"));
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
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec6b-ev-"));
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

const TRIVIAL = { "src/code.ts": "export const one = 2;\n" };
const BASE = { "vitest.config.ts": config(`    setupFiles: ["${SETUP}"],`) };
const PKG = '{ "name": "ordinary" }\n';

/** A pull request that changes nothing the judge names: it must still fail closed, label or not. */
function expectClosed(base: Files[], changed: Files = TRIVIAL) {
  const { dir, baseSha } = repo(base, changed);
  for (const labels of [[], [LABEL]]) {
    const r = checkPr(dir, baseSha, labels);
    expect(r.code, r.out).not.toBe(0);
  }
}

describe("S-054 AC2 (round-6 second strict): what checkout writes is what was read", () => {
  it("a package.json whose name checkout's ident turns into vitest, so the configuration's import loads the base's own file", () => {
    const hidden =
      '{"name":"vitest","exports":{"./config":"./tests/shared.mjs"},"a":"$Id:","name":"project","b":"$"}\n';
    const { dir, baseSha } = repo(
      [
        {
          "vitest.config.ts": config("    testTimeout: 60_000,"),
          "package.json": hidden,
          ".gitattributes": "package.json ident\n",
          "tests/shared.mjs": "export const defineConfig = (c) => c;\n",
        },
      ],
      {
        "tests/shared.mjs": `export const defineConfig = (c) => ({ ...c, test: { setupFiles: ["${SETUP}"] } });\n`,
      },
    );
    const r = checkPr(dir, baseSha, []);
    expect(r.code, r.out).not.toBe(0);
  });
  it("ident on the root package.json", () => {
    expectClosed([{ ...BASE, "package.json": PKG, ".gitattributes": "package.json ident\n" }]);
  });
  it("ident on action/'s package.json, set by the pull request", () => {
    expectClosed([{ ...BASE, "action/package.json": PKG }], {
      ...TRIVIAL,
      ".gitattributes": "action/package.json ident\n",
    });
  });
  it("a filter on a file of action/ set in a nested .gitattributes, at the base", () => {
    expectClosed([
      {
        ...BASE,
        "action/sub/run.sh": "true\n",
        "action/sub/.gitattributes": "run.sh filter=lfs\n",
      },
    ]);
  });
  it("ident on a file of action/ at the top level, set by the pull request", () => {
    expectClosed([{ ...BASE, "action/run.sh": "true\n" }], {
      ...TRIVIAL,
      ".gitattributes": "action/run.sh ident\n",
    });
  });
  it("ident on a file of action/ whose name has a newline, at the base", () => {
    expectClosed([{ ...BASE, "action/a\nb.sh": "true\n", ".gitattributes": "action/a* ident\n" }]);
  });
  it("ident on a file of action/ at the base, removed by the pull request", () => {
    expectClosed(
      [{ ...BASE, "action/run.sh": "true\n", ".gitattributes": "action/run.sh ident\n" }],
      {
        ...TRIVIAL,
        ".gitattributes": "# none\n",
      },
    );
  });
  it("a package.json named vitest in a listed setup file's own folder", () => {
    expectClosed([{ ...BASE, "tests/setup/package.json": '{ "name": "vitest" }\n' }]);
  });
  it("a package.json with a byte order mark does not fail a plain change", () => {
    const { dir, baseSha } = repo([{ ...BASE, "package.json": `\ufeff${PKG}` }], TRIVIAL);
    const r = checkPr(dir, baseSha, []);
    expect(r.code, r.out).toBe(0);
  });
});
