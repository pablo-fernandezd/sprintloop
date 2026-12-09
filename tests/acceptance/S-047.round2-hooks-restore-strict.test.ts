// Strict additions for S-047, round 2 (ADR 0008). Nothing here goes beyond what the criteria say:
// AC1 and AC4 (the check runs after every tool call, failed ones too, and blocks on failure) and
// AC6 (the restore forms are allowed on a protected file; `git clean -e` stays denied in its long
// form; a restore or clean of anything else is not allowed by being a "strict" form).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const A = "specs/accept/S-471.a.txt";
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function pre(command: string) {
  const dir = mkdtempSync(join(tmpdir(), "s047-r2-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const input = JSON.stringify({
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  });
  const env = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir };
  const r = spawnSync(process.execPath, [PRE_HOOK], { input, encoding: "utf8", env });
  const out = r.stdout.trim() === "" ? {} : JSON.parse(r.stdout);
  return { status: r.status, decision: out.hookSpecificOutput?.permissionDecision as string };
}

type Entry = { matcher?: string; hooks?: Array<Record<string, unknown>> };

describe("S-047 strict: the check also runs after a failed tool call", () => {
  const file = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as { hooks: Record<string, Entry[]> };
  const commandsFor = (event: string, tool: string) =>
    (file.hooks[event] ?? [])
      .filter((e) => e.matcher === undefined || e.matcher === "" || e.matcher === "*")
      .flatMap((e) => e.hooks ?? [])
      .filter((h) => h.type === "command" && (event === "PostToolUse" || tool !== ""));
  it("PostToolUseFailure runs the same command as PostToolUse, for every tool, blocking", () => {
    const ok = commandsFor("PostToolUse", "Bash");
    expect(ok).toHaveLength(1);
    const failed = commandsFor("PostToolUseFailure", "Bash");
    expect(failed).toHaveLength(1);
    const [a, b] = [ok[0], failed[0]] as Array<Record<string, unknown>>;
    expect(b?.command).toBe(a?.command);
    expect(b?.args).toEqual(a?.args);
    expect(b?.onFailure).toBe("block");
    expect(Number(b?.timeout)).toBeGreaterThanOrEqual(20);
  });
});

describe("S-047 AC6 strict: the restore and clean forms are allowed only for protected files", () => {
  it("allows the printed forms on a protected file", () => {
    for (const c of [
      `git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits -- ${A}`,
      "git clean -f -- specs/accept/new.txt",
    ]) {
      expect(pre(c), c).toEqual({ status: 0, decision: undefined });
    }
  });
  const denied = [
    "git clean -f --exclude=x -- specs/accept/new.txt",
    "git clean -f --exclude x -- specs/accept/new.txt",
    "git clean -f --include=x -- specs/accept/new.txt",
    "git restore --source=HEAD --staged --worktree -- .sprint/stories/S-471.md",
    "git restore --source=HEAD -- .",
    "git clean -f -- .",
    `git restore --source=HEAD -- ${A} src/main.ts`,
    `git restore --source=HEAD -- ${A} .sprint/stories/S-471.md`,
  ];
  for (const c of denied) {
    it(`denies: ${c}`, () => {
      expect(pre(c).decision).toBe("deny");
    });
  }
});
