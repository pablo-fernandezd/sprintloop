import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decide, MalformedInput } from "../../../../src/hooks/protect-oracle/policy.js";

let root = "";

function story(id: string, status: string) {
  writeFileSync(
    join(root, ".sprint/stories", `${id}.md`),
    `---\nid: ${id}\ntitle: "t"\nepic: E1\nstatus: ${status}\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Story\n\nx\n`,
  );
}

function workflow(extra: string) {
  writeFileSync(
    join(root, ".sprint/workflow.yaml"),
    `version: 1\nstates:\n  - id: refined\n  - id: in_progress\n${extra}`,
  );
}

const edit = (file: string, cwd = root) => ({
  hook_event_name: "PreToolUse",
  cwd,
  tool_name: "Write",
  tool_input: { file_path: file, content: "x" },
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-policy-"));
  mkdirSync(join(root, ".sprint/stories"), { recursive: true });
  workflow(`oracle:\n  protected_paths: ["locked/**"]\n`);
  story("S-901", "in_progress");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("decide", () => {
  it("finds the project from a subdirectory", () => {
    mkdirSync(join(root, "src/deep"), { recursive: true });
    const d = decide(edit("../../locked/a", join(root, "src/deep")), {});
    expect(d.decision).toBe("deny");
  });

  it("falls back to CLAUDE_PROJECT_DIR when cwd is outside the project", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "spl-elsewhere-"));
    try {
      const input = edit(join(root, "locked/a"), elsewhere);
      expect(decide(input, {}).decision).toBe("allow");
      expect(decide(input, { CLAUDE_PROJECT_DIR: root }).decision).toBe("deny");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("allows everything when the workflow protects nothing", () => {
    workflow("");
    expect(decide(edit("locked/a"), {}).decision).toBe("allow");
  });

  it("fails closed when protected_paths is not a list of strings", () => {
    workflow("oracle:\n  protected_paths: locked\n");
    expect(() => decide(edit("src/a"), {})).toThrow(/protected_paths/);
  });

  it("fails closed for a protected path when a story file cannot be read", () => {
    writeFileSync(join(root, ".sprint/stories/S-902.md"), "no front matter\n");
    expect(() => decide(edit("locked/a"), {})).toThrow(/S-902/);
    expect(decide(edit("src/a"), {}).decision).toBe("allow");
  });

  it("rejects input from another hook event", () => {
    expect(() => decide({ ...edit("src/a"), hook_event_name: "PostToolUse" }, {})).toThrow(
      MalformedInput,
    );
  });

  it("allows tools it does not inspect without reading the project", () => {
    workflow("oracle: [");
    const input = { hook_event_name: "PreToolUse", cwd: root, tool_name: "Glob", tool_input: {} };
    expect(decide(input, {}).decision).toBe("allow");
  });
});
