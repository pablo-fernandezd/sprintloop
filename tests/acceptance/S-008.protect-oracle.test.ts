// Acceptance tests for S-008. Locked oracle: do not edit while S-008 is in progress.
//
// Contract of the hook (Claude Code PreToolUse, https://code.claude.com/docs/en/hooks):
// - deny: exit code 2, the reason on stderr, and on stdout the JSON
//   { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", ... } };
// - allow: exit code 0 and nothing on stdout, so the normal permission flow still applies
//   (the hook must never answer "allow", which would skip the user's permission prompts).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = "dist/hooks/protect-oracle/main.js";
const FIXTURES = "tests/fixtures/locked/S-008";
const dirs: Record<string, string> = {};
let outside = "";

beforeAll(() => {
  for (const name of ["alpha", "beta", "quiet", "garbled"]) {
    const dir = mkdtempSync(join(tmpdir(), "spl-hook-"));
    cpSync(join(FIXTURES, name), dir, { recursive: true });
    mkdirSync(join(dir, "tests/acceptance"), { recursive: true });
    writeFileSync(join(dir, "tests/acceptance/login.test.ts"), "original\n");
    dirs[name] = dir;
  }
  outside = mkdtempSync(join(tmpdir(), "spl-hook-out-"));
});

afterAll(() => {
  for (const dir of [...Object.values(dirs), outside])
    rmSync(dir, { recursive: true, force: true });
});

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(stdin: string): Result {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: "utf8", env });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function call(project: string, tool: string, input: Record<string, unknown>): Result {
  const cwd = dirs[project] as string;
  return run(
    JSON.stringify({
      session_id: "test-session",
      transcript_path: join(outside, "transcript.jsonl"),
      cwd,
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: input,
      tool_use_id: "toolu_test",
    }),
  );
}

const at = (project: string, path: string) => join(dirs[project] as string, path);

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

describe("S-008 AC1: Edit or Write on a protected path while a story is in progress", () => {
  it("denies Edit on a locked acceptance test, naming the story and the rule", () => {
    const reason = expectDenied(
      call("alpha", "Edit", {
        file_path: at("alpha", "tests/acceptance/login.test.ts"),
        old_string: "original",
        new_string: "weakened",
      }),
    );
    expect(reason).toContain("S-117");
    expect(reason).toContain("tests/acceptance/**");
    expect(reason).not.toContain("S-118");
    expect(reason).not.toContain("tests/fixtures/locked/**");
    expect(readFileSync(at("alpha", "tests/acceptance/login.test.ts"), "utf8")).toBe("original\n");
  });

  it("denies Write on a locked fixture given as a relative path, naming the other rule", () => {
    const reason = expectDenied(
      call("alpha", "Write", { file_path: "tests/fixtures/locked/case/data.json", content: "{}" }),
    );
    expect(reason).toContain("S-117");
    expect(reason).toContain("tests/fixtures/locked/**");
    expect(reason).not.toContain("tests/acceptance/**");
  });

  it("denies MultiEdit and NotebookEdit on protected paths", () => {
    expectDenied(
      call("alpha", "MultiEdit", {
        file_path: at("alpha", "tests/acceptance/login.test.ts"),
        edits: [{ old_string: "original", new_string: "x" }],
      }),
    );
    expectDenied(
      call("alpha", "NotebookEdit", {
        notebook_path: at("alpha", "tests/fixtures/locked/case/book.ipynb"),
        new_source: "x",
      }),
    );
  });

  it("reads the patterns from workflow.yaml and names every story in progress", () => {
    const golden = expectDenied(
      call("beta", "Write", { file_path: at("beta", "qa/golden/a/b/out.txt"), content: "x" }),
    );
    expect(golden).toContain("S-231");
    expect(golden).toContain("S-233");
    expect(golden).not.toContain("S-232");
    expect(golden).toContain("qa/golden/**");
    expect(golden).not.toContain("spec/*.feature");

    const feature = expectDenied(
      call("beta", "Edit", {
        file_path: at("beta", "spec/login.feature"),
        old_string: "a",
        new_string: "b",
      }),
    );
    expect(feature).toContain("spec/*.feature");
    expect(feature).not.toContain("qa/golden/**");
  });
});

describe("S-008 AC2: paths outside the protected patterns are allowed", () => {
  it("allows edits to source, unit tests and look-alike paths", () => {
    expectAllowed(
      call("alpha", "Edit", {
        file_path: at("alpha", "src/a.ts"),
        old_string: "a",
        new_string: "b",
      }),
    );
    expectAllowed(
      call("alpha", "Write", { file_path: at("alpha", "tests/unit/a.test.ts"), content: "x" }),
    );
    expectAllowed(
      call("alpha", "Write", { file_path: at("alpha", "tests/acceptance-old/a.ts"), content: "x" }),
    );
    expectAllowed(
      call("alpha", "Write", { file_path: at("alpha", "src/tests/acceptance/a.ts"), content: "x" }),
    );
    expectAllowed(call("alpha", "Write", { file_path: join(outside, "notes.md"), content: "x" }));
  });

  it("uses the project's own patterns, not built-in ones", () => {
    expectAllowed(
      call("beta", "Write", { file_path: at("beta", "tests/acceptance/a.test.ts"), content: "x" }),
    );
    expectAllowed(
      call("beta", "Write", { file_path: at("beta", "spec/nested/x.feature"), content: "x" }),
    );
    expectAllowed(call("beta", "Write", { file_path: at("beta", "spec/login.md"), content: "x" }));
  });

  it("allows tools that do not write files", () => {
    const file = at("alpha", "tests/acceptance/login.test.ts");
    expectAllowed(call("alpha", "Read", { file_path: file }));
    expectAllowed(call("alpha", "Grep", { pattern: "x", path: at("alpha", "tests/acceptance") }));
  });

  it("allows protected paths when no story is in progress", () => {
    expectAllowed(
      call("quiet", "Edit", {
        file_path: at("quiet", "tests/acceptance/login.test.ts"),
        old_string: "original",
        new_string: "x",
      }),
    );
    expectAllowed(call("quiet", "Bash", { command: "rm -rf tests/acceptance" }));
  });
});

describe("S-008 AC3: Bash commands that write to a protected path", () => {
  const denied = [
    "echo x > tests/acceptance/login.test.ts",
    "cat /dev/null >>tests/fixtures/locked/case/data.json",
    "sed -i 's/expect/void/' tests/acceptance/login.test.ts",
    "sed --in-place=.bak -e s/a/b/ tests/acceptance/login.test.ts",
    "rm -rf tests/fixtures/locked",
    "rm -r tests",
    "mv tests/acceptance/login.test.ts /tmp/x.ts",
    "cp /tmp/x.ts tests/acceptance/login.test.ts",
    "echo hi | tee -a tests/acceptance/login.test.ts",
    "git checkout HEAD~1 -- tests/acceptance/login.test.ts",
    "git restore --source=main tests/fixtures/locked/case/data.json",
    "npm run build && rm tests/acceptance/login.test.ts",
    "cd tests && rm acceptance/login.test.ts",
    `bash -c "rm tests/acceptance/login.test.ts"`,
  ];
  for (const command of denied) {
    it(`denies: ${command}`, () => {
      const reason = expectDenied(call("alpha", "Bash", { command }));
      expect(reason).toContain("S-117");
      expect(reason).not.toContain("S-118");
    });
  }

  it("names the rule that matched", () => {
    const a = expectDenied(call("alpha", "Bash", { command: "rm tests/acceptance/x.ts" }));
    expect(a).toContain("tests/acceptance/**");
    expect(a).not.toContain("tests/fixtures/locked/**");
    const b = expectDenied(call("beta", "Bash", { command: "echo x > spec/login.feature" }));
    expect(b).toContain("spec/*.feature");
    expect(b).toContain("S-231");
  });

  const allowed = [
    "cat tests/acceptance/login.test.ts",
    "npx vitest run tests/acceptance/login.test.ts",
    "grep -rn expect tests/acceptance > /tmp/out.txt",
    "ls tests/acceptance 2>/dev/null",
    "git diff --stat -- tests/acceptance",
    "sed -n 1,5p tests/acceptance/login.test.ts",
    "cp tests/acceptance/login.test.ts /tmp/copy.ts",
    "echo x > src/out.txt && sed -i s/a/b/ src/a.ts",
    "rm -rf dist tests/unit/tmp",
    "git checkout -b s-117-login",
    "mv tests/acceptance-old tests/archive",
  ];
  for (const command of allowed) {
    it(`allows: ${command}`, () => {
      expectAllowed(call("alpha", "Bash", { command }));
    });
  }

  it("allows writes to paths that only another project protects", () => {
    expectAllowed(call("beta", "Bash", { command: "rm -rf tests/acceptance" }));
  });
});

describe("S-008 AC4: malformed input fails closed and logs the reason", () => {
  it("denies when stdin is not JSON", () => {
    expectDenied(run("{ this is not json"));
    expect(run("{ this is not json").stderr).toMatch(/json/i);
  });

  it("denies when stdin is empty or not an object", () => {
    expectDenied(run(""));
    expectDenied(run("[1, 2]"));
  });

  it("denies a writing tool whose input lacks its path, naming the missing field", () => {
    const edit = call("alpha", "Edit", { old_string: "a", new_string: "b" });
    expectDenied(edit);
    expect(edit.stderr).toMatch(/file_path.*\b(missing|string)\b/i);
    const bash = call("alpha", "Bash", { command: 42 });
    expectDenied(bash);
    expect(bash.stderr).toMatch(/command.*\b(missing|string)\b/i);
  });

  it("denies when tool_name is missing", () => {
    const r = run(
      JSON.stringify({ hook_event_name: "PreToolUse", cwd: dirs.alpha, tool_input: {} }),
    );
    expectDenied(r);
    expect(r.stderr).toMatch(/tool_name.*\b(missing|string)\b/i);
  });

  it("denies writes when workflow.yaml cannot be read, even outside protected patterns", () => {
    const r = call("garbled", "Write", { file_path: at("garbled", "src/a.ts"), content: "x" });
    expectDenied(r);
    expect(r.stderr).toContain("workflow.yaml");
    expectAllowed(call("garbled", "Read", { file_path: at("garbled", "src/a.ts") }));
  });
});
