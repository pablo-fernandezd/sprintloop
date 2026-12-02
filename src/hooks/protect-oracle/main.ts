#!/usr/bin/env node
// Claude Code PreToolUse hook: keeps locked acceptance tests unchanged while a story is
// in progress. Reads the hook input as JSON on stdin (https://code.claude.com/docs/en/hooks).
// Deny: exit 2, the reason on stderr and a `permissionDecision: "deny"` JSON on stdout.
// Allow: exit 0 and no output, so Claude Code's own permission checks still apply.
// Any error denies: a hook that crashes with another exit code would let the call through.
import { readFileSync } from "node:fs";
import { type Decision, decide, MalformedInput } from "./policy.js";

function run(): Decision {
  try {
    let input: unknown;
    try {
      input = JSON.parse(readFileSync(0, "utf8"));
    } catch (err) {
      throw new MalformedInput(`hook input is not valid JSON: ${(err as Error).message}`);
    }
    return decide(input);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const kind = err instanceof MalformedInput ? "malformed input" : "internal error";
    return {
      decision: "deny",
      reason: `Sprintloop protect-oracle hook denied the call (fail closed, ${kind}): ${message}`,
    };
  }
}

const result = run();
if (result.decision === "deny") {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: result.reason,
      },
    })}\n`,
  );
  process.stderr.write(`${result.reason}\n`);
  process.exitCode = 2;
}
