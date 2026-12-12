// Strict acceptance tests for S-054 (ADR 0008), added by the clean-context review of PR #214,
// round 3. AC2: a pull request that changes a file the base's config lists in `setupFiles` or
// `globalSetup` fails without the label. The locked and earlier strict tests pin the shapes of
// rounds 1 and 2 only where they fail for another reason, so parts of the round 3 allow list can be
// taken out with every acceptance test still green: refusing an import from another module than
// `vitest/config`, more code after the export, an `alias`, `projects` or `workspace` key, an entry
// with `?`, `#` or a trailing `/`, and a backslash in a string. In each shape below the locked
// runner loads a file that the pull request changes. Each test asserts only what AC2 requires: the
// pull request fails, and no other gate is the reason.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const dir = mkdtempSync(join(tmpdir(), "spl-s054c3-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function commit(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat(S-901): change");
}

const STORY = [
  "---",
  "id: S-901",
  'title: "Fixture S-901"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "scope:",
  '  include: ["src/**", "tests/**", "packages/**"]',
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

const HEAD = 'import { defineConfig } from "vitest/config";\n\n';
const inTest = (entries: string) =>
  `${HEAD}export default defineConfig({\n  test: {\n    include: ["tests/**/*.test.ts"],\n    ${entries}\n  },\n});\n`;

/** main holds the files `base(dir)` returns; the pull request then changes only `changed`. */
function checkPr(base: (dir: string) => Record<string, string>, changed: string) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
    "tests/setup/gamma.ts": "export const gammaSetup = 1;\n",
    ...base(dir),
  });
  const baseSha = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, { [changed]: "export const changed = 2;\n" });
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: [],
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

const PROJECT = `${HEAD}export default defineConfig({ test: { setupFiles: ["./setup.ts"] } });\n`;

describe("S-054 AC2 (strict, round 3): a changed setup file fails however Vitest is led to it", () => {
  it.each<[string, (dir: string) => Record<string, string>, string]>([
    [
      "a folder entry",
      () => ({
        "vitest.config.ts": inTest('setupFiles: ["tests/setup/"],'),
        "tests/setup/index.ts": "export const indexSetup = 1;\n",
      }),
      "tests/setup/index.ts",
    ],
    [
      "an entry with a query, next to a file of that exact name",
      () => ({
        "vitest.config.ts": inTest(`setupFiles: ["${SETUP}?x"],`),
        [`${SETUP}?x`]: "export const decoy = 1;\n",
      }),
      SETUP,
    ],
    [
      "an entry with a hash, next to a file of that exact name",
      () => ({
        "vitest.config.ts": inTest(`setupFiles: ["${SETUP}#x"],`),
        [`${SETUP}#x`]: "export const decoy = 1;\n",
      }),
      SETUP,
    ],
    [
      "an escape in the entry, next to a file named as written",
      () => ({
        "vitest.config.ts": inTest('setupFiles: ["tests/setup/alph\\u0061.ts"],'),
        "tests/setup/alph\\u0061.ts": "export const decoy = 1;\n",
      }),
      SETUP,
    ],
    [
      "an alias that leads the listed entry to another file",
      (dir) => ({
        "vitest.config.ts": inTest(
          `alias: [{ find: "${dir}/${SETUP}", replacement: "${dir}/tests/setup/gamma.ts" }],\n    setupFiles: ["${SETUP}"],`,
        ),
      }),
      "tests/setup/gamma.ts",
    ],
    [
      "projects given as folders",
      () => ({
        "vitest.config.ts": inTest('projects: ["packages/*"],'),
        "packages/a/vitest.config.ts": PROJECT,
        "packages/a/setup.ts": "export const aSetup = 1;\n",
      }),
      "packages/a/setup.ts",
    ],
    [
      "a workspace given as folders",
      () => ({
        "vitest.config.ts": inTest('workspace: ["packages/*"],'),
        "packages/a/vitest.config.ts": PROJECT,
        "packages/a/setup.ts": "export const aSetup = 1;\n",
      }),
      "packages/a/setup.ts",
    ],
    [
      "defineConfig imported from a relative module",
      () => ({
        "vitest.config.ts": `import { defineConfig } from "./tests/shared.mjs";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n`,
        "tests/shared.mjs": `export const defineConfig = (c) => ({ ...c, test: { ...c.test, setupFiles: ["${SETUP}"] } });\n`,
      }),
      SETUP,
    ],
    [
      "code after the export that lists the file",
      () => ({
        "vitest.config.ts": `${inTest("")}eval("Object.defineProperty(Object.prototype, 'setupFiles', { value: ['${SETUP}'] })");\n`,
      }),
      SETUP,
    ],
    [
      "an import after the export, in an .mjs config",
      () => ({
        "vitest.config.mjs": `${inTest("")}import { extra } from "./tests/extra.mjs";\n`,
        "tests/extra.mjs": `Object.defineProperty(Object.prototype, "setupFiles", { value: ["${SETUP}"] });\nexport const extra = 1;\n`,
      }),
      SETUP,
    ],
  ])("fails without the label when the base's config uses %s", (_, base, changed) => {
    const r = checkPr(base, changed);
    expect(r.code, r.out).toBe(1);
    expect(r.out, r.out).not.toMatch(/^✗ (oracle|size|story)/m);
  });
});
