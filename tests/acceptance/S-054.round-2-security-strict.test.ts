// Strict tests for S-054 from the round-2 security review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the base's configuration lists in
// `setupFiles` (as the locked runner resolves the entry) fails without `judge-change-approved`,
// and with the label it either names that file or still fails. Mutants every locked and strict
// test let through, each of which lets such a change pass unnamed:
//   M1. no regular-file check of an entry (no extension, a folder, a link);
//   M2. entries not normalised (`tests/./x.ts`, `tests//x.ts`);
//   M3. a top-level `root` key not refused;
//   M4. a relative import of shared configuration not refused;
//   M5. the count of setup keys not compared (shorthand, a key assigned after defineConfig);
//   M6. code after the list not refused (`[...].concat([...])`);
//   M7. the configuration of the pull request's base commit not read, only the merge base's.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
const config = (test: string, top = "") =>
  `${IMPORT}\nexport default defineConfig({\n${top}  test: {\n    include: ["tests/**/*.test.ts"],\n${test}\n  },\n});\n`;

type Files = Record<string, string | { link: string } | null>;

function commit(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    if (content === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "string") writeFileSync(full, content);
    else symlinkSync(content.link, full);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/** main: the base commit with `base`; topic: one commit that changes `changed` only. */
function repo(base: Files, changed: string, mainAfter?: Files): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec2-"));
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
  if (mainAfter) {
    git(dir, "checkout", "-q", "main");
    commit(dir, mainAfter);
    git(dir, "checkout", "-q", "topic");
  }
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec2-ev-"));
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
function expectNamedOrClosed(base: Files, changed: string, mainAfter?: Files) {
  const { dir, baseSha } = repo(base, changed, mainAfter);
  const without = checkPr(dir, baseSha, []);
  expect(without.code, without.out).not.toBe(0);
  const withLabel = checkPr(dir, baseSha, [LABEL]);
  expect(withLabel.code !== 0 || names(withLabel.out, changed), withLabel.out).toBe(true);
}

describe("S-054 AC2 (round-2 security strict): a setup file the runner loads is named or fails", () => {
  it("an entry with no extension, a linked entry, and an entry in a linked folder", () => {
    expectNamedOrClosed(
      { "vitest.config.ts": config('    setupFiles: ["tests/setup/alpha"],') },
      SETUP,
    );
    expectNamedOrClosed(
      {
        "vitest.config.ts": config('    setupFiles: ["tests/setup/link.ts"],'),
        "tests/setup/link.ts": { link: "alpha.ts" },
      },
      SETUP,
    );
    expectNamedOrClosed(
      {
        "vitest.config.ts": config('    setupFiles: ["tests/linked/alpha.ts"],'),
        "tests/linked": { link: "setup" },
      },
      SETUP,
    );
  });

  it("an entry with ./ or // inside", () => {
    for (const entry of [
      "tests/./setup/alpha.ts",
      "tests//setup/alpha.ts",
      "tests/setup/../setup/alpha.ts",
    ]) {
      expectNamedOrClosed({ "vitest.config.ts": config(`    setupFiles: ["${entry}"],`) }, SETUP);
    }
  });

  it("a root key, with a file at the entry's path from the project root as well", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": config('    setupFiles: ["setup/alpha.ts"],', '  root: "tests",\n'),
        "setup/alpha.ts": "export const other = 1;\n",
      },
      SETUP,
    );
  });

  it("a relative import of shared configuration", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": `${IMPORT}import shared from "./tests/shared.ts";\n\nexport default defineConfig({ test: shared });\n`,
        "tests/shared.ts": `export default { include: ["tests/**/*.test.ts"], setupFiles: ["${SETUP}"] };\n`,
      },
      SETUP,
    );
  });

  it("shorthand, and a key assigned after defineConfig", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": `${IMPORT}const setupFiles = ["${SETUP}"];\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"], setupFiles } });\n`,
      },
      SETUP,
    );
    expectNamedOrClosed(
      {
        "vitest.config.ts": `${IMPORT}const config = defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\nconfig.test.setupFiles = ["${SETUP}"];\nexport default config;\n`,
      },
      SETUP,
    );
  });

  it("a list followed by more code", () => {
    expectNamedOrClosed(
      {
        "vitest.config.ts": config(
          `    setupFiles: ["tests/setup/gamma.ts"].concat(["${SETUP}"]),`,
        ),
        "tests/setup/gamma.ts": "export const gamma = 1;\n",
      },
      SETUP,
    );
  });

  it("a setup file that only the pull request's base commit lists, past the merge base", () => {
    expectNamedOrClosed({ "vitest.config.ts": config("") }, SETUP, {
      "vitest.config.ts": config(`    setupFiles: ["${SETUP}"],`),
    });
  });
});
