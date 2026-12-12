// Strict tests for S-054 from the round-3 security review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the locked runner loads as a setup
// file of the base's configuration fails without `judge-change-approved`, and with the label it
// either names that file or still fails. Mutants every locked and strict test let through, each
// of which lets such a change pass unnamed:
//   M1. an entry with `?` or `#` not refused (the runner drops the suffix and loads the file);
//   M2. a string with a backslash read as its raw text (the runner reads the escape);
//   M3. a `projects` key not refused under `test` (the runner loads each project's
//       configuration and setup files).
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

function commit(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/** main: the base commit with `base`; topic: one commit that changes `changed` only. */
function repo(base: Files, changed: string): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec3-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    ".nvmrc": "22\n",
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
    ...base,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, { [changed]: "export const alphaSetup = 2;\n" });
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec3-ev-"));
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
function expectNamedOrClosed(base: Files, changed: string) {
  const { dir, baseSha } = repo(base, changed);
  const without = checkPr(dir, baseSha, []);
  expect(without.code, without.out).not.toBe(0);
  const withLabel = checkPr(dir, baseSha, [LABEL]);
  expect(withLabel.code !== 0 || names(withLabel.out, changed), withLabel.out).toBe(true);
}

describe("S-054 AC2 (round-3 security strict): a setup file the runner loads is named or fails", () => {
  it("an entry with a query or a hash, next to a committed file of that exact name", () => {
    for (const suffix of ["?x", "#x"]) {
      expectNamedOrClosed(
        {
          "vitest.config.ts": config(`    setupFiles: ["${SETUP}${suffix}"],`),
          [`${SETUP}${suffix}`]: "export const decoy = 1;\n",
        },
        SETUP,
      );
    }
  });

  it("a folder entry with a trailing slash, whose index file the runner loads", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": config('    setupFiles: ["tests/setup/"],'),
        "tests/setup/index.ts": "export const index = 1;\n",
      },
      "tests/setup/index.ts",
    );
  });

  it("an entry with an escape, next to a committed file named by its raw text", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": config('    setupFiles: ["tests/setup/alpha\\u002ets"],'),
        "tests/setup/alpha\\u002ets": "export const decoy = 1;\n",
      },
      SETUP,
    );
  });

  it("a projects list, whose project's configuration lists the setup file", () => {
    const project = {
      "packages/a/vitest.config.ts": 'export default { test: { setupFiles: ["./setup.ts"] } };\n',
      "packages/a/setup.ts": "export const projectSetup = 1;\n",
    };
    expectNamedOrClosed(
      { "vitest.config.ts": config('    projects: ["packages/*"],'), ...project },
      "packages/a/setup.ts",
    );
  });
});
