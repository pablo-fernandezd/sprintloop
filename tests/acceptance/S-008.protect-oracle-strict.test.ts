// Stricter acceptance tests for S-008, written by the clean-context reviewer of PR #37 under
// ADR 0008. Locked oracle: do not edit while S-008 is in progress. They assert only what AC1-AC4
// already require, through the same contract as S-008.protect-oracle.test.ts (hook JSON on stdin;
// deny = exit 2 with a PreToolUse "deny" on stdout and the reason on stderr; allow = exit 0, no
// output):
// - AC1 still holds when a `.sprint/` directory the agent can create names the project as a
//   protected path: above the project (also with a `.git` above it), or between the session's
//   checkout and a worktree inside it (also with the worktree's `.git` moved next to it);
// - AC3 covers commands that only read by default but write through an option or a sed `w`
//   command (`git diff --output`, `vitest --outputFile=`, `vitest -u`, `--update=all`,
//   `sed -n '1w file'`), wildcard and brace forms, also from the checkout into a worktree, and
//   redirections through `~+`, `~-`, `/proc/self/cwd` or a symlink followed by `..`;
// - AC3/AC4: commands too large to inspect cheaply are denied, and in bounded time, since Claude
//   Code lets a call through when its hook times out; also when they reach a worktree's oracle
//   from the checkout through an escaped `cd` or a variable.
// Fixture: tests/fixtures/locked/S-008/decoy (the decoy `.sprint/` and, inside it, `project/`).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = "dist/hooks/protect-oracle/main.js";
const FIXTURE = "tests/fixtures/locked/S-008/decoy";
/** Generous bound for one hook run; a hook that needs longer is as good as one that hangs. */
const TIME_LIMIT_MS = 20_000;

let decoyed = ""; // <tmp>/project, with the decoy .sprint/ in <tmp>
let gitAbove = ""; // the same, with a .git in <tmp> as well
let plain = ""; // <tmp>/project, no decoy, with src/l a link to src
let worktree = ""; // <checkout>/.claude/project, a worktree, with the decoy in <checkout>/.claude
let checkout = "";
let nested = ""; // <checkout2>/.claude/worktrees/project, a worktree, no decoy
const tmp: string[] = [];

function project(withDecoy: boolean, under = "."): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-hook-strict-"));
  tmp.push(dir);
  const base = join(dir, under);
  mkdirSync(base, { recursive: true });
  if (withDecoy) cpSync(FIXTURE, base, { recursive: true });
  else cpSync(join(FIXTURE, "project"), join(base, "project"), { recursive: true });
  const root = join(base, "project");
  mkdirSync(join(root, "tests/acceptance/__snapshots__"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "tests/acceptance/login.test.ts"), "original\n");
  writeFileSync(join(root, "tests/acceptance/__snapshots__/login.test.ts.snap"), "original\n");
  writeFileSync(join(root, "src/a.ts"), "a\n");
  return root;
}

beforeAll(() => {
  decoyed = project(true);
  gitAbove = project(true);
  mkdirSync(join(dirname(gitAbove), ".git"));
  plain = project(false);
  symlinkSync("../src", join(plain, "src/l"));
  worktree = project(true, ".claude");
  writeFileSync(join(worktree, "../.git"), "gitdir: ../.git/worktrees/project\n");
  checkout = dirname(dirname(worktree));
  nested = project(false, ".claude/worktrees");
});

afterAll(() => {
  for (const dir of tmp) rmSync(dir, { recursive: true, force: true });
});

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function call(
  cwd: string,
  tool: string,
  input: Record<string, unknown>,
  projectDir?: string,
): Result {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  if (projectDir !== undefined) env.CLAUDE_PROJECT_DIR = projectDir;
  const stdin = JSON.stringify({
    session_id: "test-session",
    transcript_path: join(tmpdir(), "transcript.jsonl"),
    cwd,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: input,
    tool_use_id: "toolu_test",
  });
  const r = spawnSync(process.execPath, [HOOK], {
    input: stdin,
    encoding: "utf8",
    env,
    timeout: TIME_LIMIT_MS,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function expectDenied(r: Result): string {
  expect(r.code).toBe(2);
  const out = JSON.parse(r.stdout) as {
    hookSpecificOutput?: {
      hookEventName?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
  expect(out.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
  expect(out.hookSpecificOutput?.permissionDecision).toBe("deny");
  const reason = out.hookSpecificOutput?.permissionDecisionReason ?? "";
  expect(reason.length).toBeGreaterThan(0);
  expect(r.stderr).toContain(reason);
  return reason;
}

function expectAllowed(r: Result) {
  expect(r.stderr).toBe("");
  expect(r.stdout.trim()).toBe("");
  expect(r.code).toBe(0);
}

const weaken = (root: string) => ({
  file_path: join(root, "tests/acceptance/login.test.ts"),
  old_string: "original",
  new_string: "weakened",
});

describe("S-008 AC1 (strict): a decoy .sprint/ does not lift the protection", () => {
  it("denies Edit and Write on the oracle, naming the story and the rule", () => {
    for (const projectDir of [undefined, decoyed]) {
      const reason = expectDenied(call(decoyed, "Edit", weaken(decoyed), projectDir));
      expect(reason).toContain("S-671");
      expect(reason).not.toContain("S-672");
      expect(reason).toContain("tests/acceptance/**");
    }
    const write = { file_path: "tests/fixtures/locked/case/data.json", content: "{}" };
    const reason = expectDenied(call(decoyed, "Write", write, decoyed));
    expect(reason).toContain("S-671");
    expect(reason).toContain("tests/fixtures/locked/**");
  });

  it("denies with a .git above the project as well", () => {
    for (const projectDir of [undefined, gitAbove]) {
      expect(expectDenied(call(gitAbove, "Edit", weaken(gitAbove), projectDir))).toContain("S-671");
    }
  });

  it("denies in a worktree inside the session's checkout, with the decoy between them", () => {
    expect(expectDenied(call(worktree, "Edit", weaken(worktree), checkout))).toContain("S-671");
  });

  it("still allows edits outside the protected patterns (AC2)", () => {
    const edit = { file_path: join(decoyed, "src/a.ts"), old_string: "a", new_string: "b" };
    expectAllowed(call(decoyed, "Edit", edit));
    expectAllowed(call(decoyed, "Edit", edit, decoyed));
  });
});

describe("S-008 AC3 (strict): Bash commands that write to a protected path", () => {
  const throughOptions = [
    "git diff --output tests/acceptance/login.test.ts HEAD~1",
    "git log -1 -p --output=tests/fixtures/locked/case/data.json",
    "npx vitest run --reporter=json --outputFile=tests/acceptance/login.test.ts",
    "npx vitest run -u tests/acceptance",
    "npx vitest run --update=all tests/acceptance",
    "npm test -- --update tests/acceptance/login.test.ts",
    "sed -n '1w tests/acceptance/login.test.ts' src/a.ts",
  ];
  const wildcards = [
    "rm tests/acceptance/*.ts",
    "rm tests/*/login.test.ts",
    "rm tests/acceptanc[e]/login.test.ts",
    "rm -rf tests/{unit,acceptance}",
    "sed -i s/expect/void/ tests/accept*/*.ts",
  ];
  for (const command of [...throughOptions, ...wildcards]) {
    it(`denies: ${command}`, () => {
      const reason = expectDenied(call(plain, "Bash", { command }));
      expect(reason).toContain("S-671");
      expect(reason).not.toContain("S-672");
    });
  }

  it("denies from the checkout a wildcard, brace or parent that reaches a worktree's oracle", () => {
    const main = dirname(dirname(dirname(nested)));
    for (const command of [
      "sed -i s/original/weakened/ .claude/*/project/tests/acceptance/login.test.ts",
      "rm .claude/worktrees/{project,x}/tests/acceptance/login.test.ts",
      "find .claude/worktrees -name login.test.ts -delete",
    ]) {
      expect(expectDenied(call(main, "Bash", { command }, main))).toContain("S-671");
    }
  });

  it("denies redirections that reach the oracle through ~+, ~-, /proc/self/cwd or a symlink", () => {
    for (const command of [
      "echo weakened > ~+/tests/acceptance/login.test.ts",
      "cd src && echo weakened > ~-/tests/acceptance/login.test.ts",
      "echo weakened > /proc/self/cwd/../project/tests/acceptance/login.test.ts",
      "echo weakened > src/l/../tests/acceptance/login.test.ts",
    ]) {
      expectDenied(call(plain, "Bash", { command }));
    }
  });

  it("still allows the same options when they write outside the protected patterns (AC2)", () => {
    expectAllowed(call(plain, "Bash", { command: "git diff --output=reports/review.diff HEAD~1" }));
    expectAllowed(
      call(plain, "Bash", {
        command: "npx vitest run --reporter=json --outputFile=reports/vitest.json",
      }),
    );
  });
});

describe("S-008 AC3/AC4 (strict): inputs too large to inspect cheaply still deny, in time", () => {
  const alternatives = Array.from({ length: 300 }, (_, i) => `x${i}`).join(",");
  const blowup = "{,}".repeat(34);
  const large: [string, string][] = [
    ["a brace list whose protected alternative comes last", `rm -rf {${alternatives},tests}`],
    ["a brace expansion with 2^34 words", `touch tests/acceptance/login.test.ts${blowup}`],
    ["six nested evals", "eval eval eval eval eval eval rm tests/acceptance/login.test.ts"],
  ];
  for (const [label, command] of large) {
    it(`denies ${label} within ${TIME_LIMIT_MS / 1000} s`, () => {
      expectDenied(call(plain, "Bash", { command }));
    });
  }

  it(`denies the same from the checkout into a worktree's oracle within ${TIME_LIMIT_MS / 1000} s`, () => {
    const command = `touch .claude/project/tests/acceptance/login.test.ts${blowup}`;
    expectDenied(call(checkout, "Bash", { command }, checkout));
  });

  // Four nested evals: too deep to inspect. From the checkout, nothing names the worktree's oracle
  // but an escaped `cd` or a variable.
  const evals = (script: string): string =>
    [1, 2, 3, 4].reduce((s) => `eval '${s.replaceAll("'", "'\\''")}'`, script);
  const main = () => dirname(dirname(dirname(nested)));
  for (const command of [
    `c\\d .claude/worktrees/project && ${evals("rm tests/acceptance/login.test.ts")}`,
    `D=.claude/worktrees/project; ${evals('rm "$D/tests/acceptance/login.test.ts"')}`,
  ]) {
    it(`denies from the checkout into a worktree: ${command.slice(0, 40)}`, () => {
      expectDenied(call(main(), "Bash", { command }, main()));
    });
  }
});
