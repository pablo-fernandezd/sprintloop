// Strict acceptance test for S-054 (ADR 0008), added by the second-model review of PR #214, round 4.
// AC2: a pull request that changes a file the base's config lists in `setupFiles` or `globalSetup`
// fails without the label. A lone carriage return ends a `//` comment in JavaScript, so a key
// written after one is real to the locked runner. Taking the refusal of a lone CR out of the reader
// leaves every earlier acceptance test green, and then the reader sees a comment where the loader
// sees `setupFiles`. Each test asserts only what AC2 requires: the pull request fails, and no
// other gate is the reason.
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
  const dir = mkdtempSync(join(tmpdir(), "spl-s054c4-"));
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

describe("S-054 AC2 (strict, round 4): a key after a lone CR in a comment is still named", () => {
  it.each<[string, string]>([
    ["setupFiles", `setupFiles: ["tests/setup/gamma.ts"],`],
    ["globalSetup", `globalSetup: ["tests/setup/gamma.ts"],`],
  ])("fails without the label when a %s key follows a comment ended by a lone CR", (_, key) => {
    const r = checkPr(
      () => ({
        "vitest.config.ts": `${HEAD}export default defineConfig({\n  test: {\n    include: ["tests/**/*.test.ts"],\n    // note\r${key}\n  },\n});\n`,
      }),
      "tests/setup/gamma.ts",
    );
    expect(r.code, r.out).toBe(1);
    expect(r.out, r.out).not.toMatch(/^✗ (oracle|size|story)/m);
  });
});
