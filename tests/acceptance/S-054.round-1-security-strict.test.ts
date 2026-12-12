// Strict tests for S-054 from the round-1 security review (ADR 0008). They assert only what the
// acceptance criteria already require, for mutants that every locked and strict test let through:
//   M1. AC1: an `if:` on the judge's hash-check step (skip it when the published value is empty,
//       or always): the step never fails in CI, though the locked tests run it unconditionally.
//   M2. AC2: `git diff` with rename detection: a vitest.config.* or a listed setup file moved to
//       another name is reported only under its new name, and the old one is not named.
//   M3. AC2: workflow.yaml keys compared over the head's keys only: a deleted key is not named.
//   M4. AC2: the same over the base's keys only: an added key is not named.
//   M5. AC2: a setup file that the base's config lists outside the project (`../`, absolute) is
//       accepted: no changed path can ever match it, so no change to it is named.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");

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

// ---------------------------------------------------------------------------------------------
// AC1: the judge's hash check runs whenever the job reaches it
// ---------------------------------------------------------------------------------------------

interface Step {
  if?: unknown;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  "continue-on-error"?: unknown;
}
interface Job {
  outputs?: Record<string, string>;
  steps?: Step[];
}

describe("S-054 AC1 (security strict): the judge's hash check cannot be skipped", () => {
  it("the step that reads the test job's output has no condition that can skip it, and may not fail softly", () => {
    const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
    const jobs = Object.entries(ci.jobs as Record<string, Job>);
    const tests = jobs.filter(([, j]) =>
      (j.steps ?? []).some((s) => s.uses?.startsWith("actions/upload-artifact@")),
    );
    const gates = jobs.filter(([, j]) => (j.steps ?? []).some((s) => s.uses === "./action"));
    expect(tests.length).toBe(1);
    expect(gates.length).toBe(1);
    const [testsId, testsJob] = tests[0] as [string, Job];
    const outputs = Object.keys(testsJob.outputs ?? {});
    expect(outputs.length).toBe(1);
    const key = `needs.${testsId}.outputs.${outputs[0]}`;
    const steps = (gates[0] as [string, Job])[1].steps ?? [];
    const readers = steps.filter((s) => JSON.stringify(s.env ?? {}).includes(key));
    expect(readers.length).toBe(1);
    const reader = readers[0] as Step;
    // No condition, or one that runs it as every step before ./action runs.
    const cond = String(reader.if ?? "success()")
      .replace(/^\s*\$\{\{|\}\}\s*$/g, "")
      .replace(/\s+/g, "");
    expect(["success()", "always()", "!cancelled()"], String(reader.if)).toContain(cond);
    expect(reader["continue-on-error"] ?? false).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: temp repositories (main: the base commit; topic: the pull request)
// ---------------------------------------------------------------------------------------------

function workflow(extra: { oracle?: string[]; limits?: string[]; gates?: string[] } = {}): string {
  return [
    "version: 1",
    "gates:",
    "  dor:",
    "    description: Ready.",
    "  ci_gates:",
    "    description: Green.",
    ...(extra.gates ?? []),
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    '    - "tests/fixtures/locked/**"',
    ...(extra.oracle ?? []),
    "limits:",
    "  max_pr_changed_lines: 600",
    "  max_story_points: 8",
    ...(extra.limits ?? []),
    "",
  ].join("\n");
}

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

const config = (setup: string) =>
  [
    'import { defineConfig } from "vitest/config";',
    "",
    "export default defineConfig({",
    "  test: {",
    '    include: ["tests/**/*.test.ts"],',
    `    setupFiles: ${setup},`,
    "  },",
    "});",
    "",
  ].join("\n");

function commit(dir: string, subject: string, changes: Record<string, string | null>) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A", "--", ...Object.keys(changes));
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

function repo(base: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(),
    ".sprint/stories/S-901.md": STORY,
    "vitest.config.ts": config('["tests/setup/alpha.ts"]'),
    "tests/setup/alpha.ts": "export const alphaSetup = 1;\n",
    ".nvmrc": "22\n",
    "src/code.ts": "export const one = 1;\n",
    ...base,
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

function checkPr(dir: string): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec-ev-"));
  dirs.push(evDir);
  const event = join(evDir, "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: [],
        base: { sha: git(dir, "rev-parse", "main").trim() },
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

describe("S-054 AC2 (security strict): a moved file and a deleted or added key are named", () => {
  it("names a vitest.config.ts that the head moves to another name, content unchanged", () => {
    const dir = repo();
    mkdirSync(join(dir, "tools"));
    git(dir, "mv", "vitest.config.ts", "tools/vitest-base.ts");
    git(dir, "commit", "-q", "-m", "chore(S-901): move");
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, "vitest.config.ts"), r.out).toBe(true);
  });

  it("names a listed setup file that the head moves to another name, content unchanged", () => {
    const dir = repo();
    git(dir, "mv", "tests/setup/alpha.ts", "tests/setup/alpha-moved.ts");
    git(dir, "commit", "-q", "-m", "chore(S-901): move");
    const r = checkPr(dir);
    expect(r.code, r.out).toBe(1);
    expect(names(r.out, "tests/setup/alpha.ts"), r.out).toBe(true);
  });

  it("names a limits or gates key that the head deletes", () => {
    for (const [from, gone] of [
      ["  max_story_points: 8\n", "max_story_points"],
      ["  ci_gates:\n    description: Green.\n", "ci_gates"],
    ] as const) {
      const dir = repo();
      commit(dir, "chore(S-901): drop", {
        ".sprint/workflow.yaml": workflow().replace(from, ""),
      });
      const r = checkPr(dir);
      expect(r.code, `${gone}\n${r.out}`).toBe(1);
      expect(names(r.out, gone), `${gone}\n${r.out}`).toBe(true);
    }
  });

  it("names an oracle or gates key that the head adds", () => {
    for (const [extra, added] of [
      [{ oracle: ["  locked_extra: true"] }, "locked_extra"],
      [{ gates: ["  extra_gate:", "    description: More."] }, "extra_gate"],
    ] as const) {
      const dir = repo();
      commit(dir, "chore(S-901): add", { ".sprint/workflow.yaml": workflow(extra) });
      const r = checkPr(dir);
      expect(r.code, `${added}\n${r.out}`).toBe(1);
      expect(names(r.out, added), `${added}\n${r.out}`).toBe(true);
    }
  });

  it("fails when the base's config lists a setup file outside the project", () => {
    for (const setup of ['["../head/tests/setup/alpha.ts"]', '["/var/tmp/alpha.ts"]']) {
      const dir = repo({ "vitest.config.ts": config(setup) });
      commit(dir, "feat(S-901): code", { "src/code.ts": "export const one = 2;\n" });
      const r = checkPr(dir);
      expect(r.code, `${setup}\n${r.out}`).toBe(1);
    }
  });
});
