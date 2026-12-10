// Strict acceptance test for S-047, written by its security reviewer in round 2 under ADR 0008.
// Locked oracle: do not edit while S-047 is in progress.
//
// AC4: the plugin declares the hook for every tool, with onFailure "block" and 20 s or more. The
// pinned CLI (2.1.331) runs PostToolUse only when a call succeeds; a call that fails (a script
// that writes a locked file, then exits 1) fires PostToolUseFailure instead. A mutant that drops
// the PostToolUseFailure entry passes every locked test, and then no check runs after that call.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HOOKS_JSON = join(resolve("."), "plugin", "hooks", "hooks.json");
type Entry = { matcher?: string; hooks?: Array<Record<string, unknown>> };

describe("S-047 AC4 (strict): the hook also runs after a tool call that failed", () => {
  it("hooks.json declares post-tool-use under PostToolUseFailure for every tool", () => {
    const all = (JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as { hooks: Record<string, Entry[]> })
      .hooks;
    const command = (event: string, tool: string) =>
      (all[event] ?? [])
        .filter(
          (e) =>
            [undefined, "", "*"].includes(e.matcher) || new RegExp(`^(?:${e.matcher})$`).test(tool),
        )
        .flatMap((e) => e.hooks ?? [])
        .filter((h) => h.type === "command");
    for (const tool of ["Bash", "Edit", "Write", "Read", "NotebookEdit", "mcp__files__write"]) {
      const hooks = command("PostToolUseFailure", tool);
      expect(hooks.length, tool).toBe(1);
      const hook = hooks[0] as Record<string, unknown>;
      expect(hook.onFailure, tool).toBe("block");
      expect(Number(hook.timeout), tool).toBeGreaterThanOrEqual(20);
      // The same command as after a call that succeeded.
      expect(JSON.stringify([hook.command, hook.args]), tool).toBe(
        JSON.stringify([
          command("PostToolUse", tool)[0]?.command,
          command("PostToolUse", tool)[0]?.args,
        ]),
      );
      expect(JSON.stringify(hook.args), tool).toContain("post-tool-use");
    }
  });
});
