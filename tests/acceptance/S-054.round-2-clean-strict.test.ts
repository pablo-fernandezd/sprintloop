// Strict acceptance tests for S-054 (ADR 0008), added by the clean-context review of PR #214,
// round 2. AC2: a pull request that changes a file the base's or the head's config lists in
// `setupFiles` or `globalSetup` fails, and the file is named, unless it has the label. The locked
// and round 1 strict tests list setup files only as plain paths, so each part of how `spl check pr`
// reads an entry the way Vitest resolves it can be taken out with every acceptance test still
// green: normalising `./` and `//`, requiring a regular file, refusing a `root` key, an imported
// config, a key not written as `key: value` in `test` or more code after the value, and reading the
// pull request base's config. Without any one of them, a pull request that changes only a listed
// setup file passes with no label. Each test asserts only what AC2 requires: that pull request
// fails, and where the entry is the file's own path, the file is named.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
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

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054c2-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** Writes (string), links ({ link }) or deletes (null) files, then commits them. */
function commit(dir: string, changes: Record<string, string | { link: string } | null>): string {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    rmSync(full, { force: true });
    if (content === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "string") writeFileSync(full, content);
    else symlinkSync(content.link, full);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "feat(S-901): change");
  return git(dir, "rev-parse", "HEAD").trim();
}

const STORY = [
  "---",
  "id: S-901",
  'title: "Fixture S-901"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "scope:",
  '  include: ["src/**", "tests/**"]',
  "---",
  "",
  "## Acceptance criteria",
  "",
  "- **AC1.** Given a, When b, Then c.",
  "",
].join("\n");

const WORKFLOW = [
  "version: 1",
  "states:",
  "  - id: backlog",
  "  - id: in_progress",
  "transitions:",
  "  - { from: backlog, to: in_progress, gates: [] }",
  "gates:",
  "  dor:",
  "    description: Ready.",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

const config = (body: string, before = "") =>
  `${before}import { defineConfig } from "vitest/config";\n\nexport default defineConfig(${body});\n`;
const inTest = (entry: string) =>
  config(`{\n  test: {\n    include: ["tests/**/*.test.ts"],\n    ${entry}\n  },\n}`);

/** main holds `base` and the setup files; the branch `topic` is checked out. */
function repo(base: Record<string, string | { link: string }>): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
    "tests/setup/gamma.ts": "export const gammaSetup = 1;\n",
    ...base,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

function checkPr(dir: string, baseSha?: string): { code: number; out: string } {
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: [],
        base: { sha: baseSha ?? git(dir, "rev-parse", "main").trim() },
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

/** Whether a line outside the size gate names `needle`. */
function names(out: string, needle: string): boolean {
  let inSize = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inSize = /^[✓✗!] size:/.test(line);
    if (!inSize && line.includes(needle)) return true;
  }
  return false;
}

const SHARED = 'export default { setupFiles: ["tests/setup/alpha.ts"] };\n';

describe("S-054 AC2 (strict, round 2): a changed setup file fails however the config lists it", () => {
  it.each([
    ["`./` inside", inTest('setupFiles: ["tests/setup/./alpha.ts"],')],
    ["`//` inside", inTest('globalSetup: "tests//setup/alpha.ts",')],
  ])("names a setup file whose entry has %s", (_, text) => {
    const dir = repo({ "vitest.config.ts": text });
    commit(dir, { [SETUP]: "export const alphaSetup = 2;\n" });
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, SETUP), r.out).toBe(true);
  });

  it.each([
    [
      "an entry with no extension",
      { "vitest.config.ts": inTest('setupFiles: ["tests/setup/alpha"],') },
    ],
    [
      "a top-level root key",
      {
        "vitest.config.ts": config('{ root: "tests", test: { setupFiles: ["setup/alpha.ts"] } }'),
        "setup/alpha.ts": "export const other = 1;\n",
      },
    ],
    [
      "a shorthand key",
      {
        "vitest.config.ts": config(
          "{ test: { setupFiles } }",
          `const setupFiles = ["${SETUP}"];\n`,
        ),
      },
    ],
    ["a computed key", { "vitest.config.ts": inTest(`["setupFiles"]: ["${SETUP}"],`) }],
    [
      "a key assigned after defineConfig",
      {
        "vitest.config.ts": `import { defineConfig } from "vitest/config";\n\nconst c = defineConfig({ test: {} });\nc.test.setupFiles = ["${SETUP}"];\nexport default c;\n`,
      },
    ],
    [
      "a list followed by more code",
      { "vitest.config.ts": inTest(`setupFiles: ["tests/setup/gamma.ts"].concat(["${SETUP}"]),`) },
    ],
    [
      "a string followed by more code",
      { "vitest.config.ts": inTest('globalSetup: "tests/setup/" + "alpha.ts",') },
    ],
    [
      "a config imported from a relative module",
      {
        "vitest.config.ts": config(
          "{ test: shared }",
          'import shared from "./tests/shared.mjs";\n',
        ),
        "tests/shared.mjs": SHARED,
      },
    ],
    [
      "a config imported with import()",
      {
        "vitest.config.ts": config('{ test: (await import("./tests/shared.mjs")).default }'),
        "tests/shared.mjs": SHARED,
      },
    ],
    [
      "an entry that is a link to the changed file",
      {
        "vitest.config.ts": inTest('setupFiles: ["tests/setup/link.ts"],'),
        "tests/setup/link.ts": { link: "alpha.ts" },
      },
    ],
  ])("fails when the base's config lists the changed setup file through %s", (_, base) => {
    const dir = repo(base);
    commit(dir, { [SETUP]: "export const alphaSetup = 2;\n" });
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
  });

  it("names a setup file that only the pull request's base config lists, past the merge base", () => {
    const dir = repo({ "vitest.config.ts": inTest('setupFiles: ["tests/setup/gamma.ts"],') });
    commit(dir, { [SETUP]: "export const alphaSetup = 2;\n" });
    git(dir, "checkout", "-q", "main");
    const baseSha = commit(dir, {
      "vitest.config.ts": inTest(`setupFiles: ["tests/setup/gamma.ts", "${SETUP}"],`),
    });
    git(dir, "checkout", "-q", "topic");
    const r = checkPr(dir, baseSha);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, SETUP), r.out).toBe(true);
  });
});
