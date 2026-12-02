#!/usr/bin/env node
// Claude Code PreToolUse hook: keeps locked acceptance tests unchanged while a story is
// in progress. Reads the hook input as JSON on stdin (https://code.claude.com/docs/en/hooks).
// Deny: exit 2, the reason on stderr and a `permissionDecision: "deny"` JSON on stdout.
// Allow: exit 0 and no output, so Claude Code's own permission checks still apply.
// Any error denies: a hook that crashes with another exit code would let the call through.
// The policy (and its dependencies) is imported inside the try for the same reason; a missing
// `dist/` or Node itself failing cannot be caught here, so register the hook with
// `"onFailure": "block"` where Claude Code supports it (wiring is S-014).
import { readFileSync } from "node:fs";
import type { Decision } from "./policy.js";

class BadJson extends Error {}

async function run(): Promise<Decision> {
  try {
    let input: unknown;
    try {
      input = JSON.parse(readFileSync(0, "utf8"));
    } catch (err) {
      throw new BadJson(`hook input is not valid JSON: ${(err as Error).message}`);
    }
    const { decide } = await import("./policy.js");
    return decide(input);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const malformed =
      err instanceof BadJson || (err as Error)?.constructor?.name === "MalformedInput";
    const kind = malformed ? "malformed input" : "internal error";
    return {
      decision: "deny",
      reason: `Sprintloop protect-oracle hook denied the call (fail closed, ${kind}): ${message}`,
    };
  }
}

const result = await run();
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
