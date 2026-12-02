#!/usr/bin/env node
// Claude Code PreToolUse hook (https://code.claude.com/docs/en/hooks) that keeps the test oracle
// unchanged while a story is in progress. Deny: exit 2, reason on stderr, `permissionDecision:
// "deny"` on stdout. Allow: exit 0, no output. Any error denies (the policy is imported inside the
// try); register with `"onFailure": "block"` for what cannot be caught here.
import { readFileSync } from "node:fs";

let reason: string | undefined;
try {
  const decision = (await import("./policy.js")).decide(JSON.parse(readFileSync(0, "utf8")));
  if (decision.decision === "deny") reason = decision.reason;
} catch (err) {
  const malformed = err instanceof SyntaxError || (err as Error)?.name === "MalformedInput";
  const message = err instanceof Error ? err.message : String(err);
  const kind = malformed ? "malformed input" : "internal error";
  reason = `Sprintloop protect-oracle hook denied the call (fail closed, ${kind}): ${message}`;
}
if (reason !== undefined) {
  const output = { hookEventName: "PreToolUse", permissionDecision: "deny" };
  const json = { hookSpecificOutput: { ...output, permissionDecisionReason: reason } };
  process.stdout.write(`${JSON.stringify(json)}\n`);
  process.stderr.write(`${reason}\n`);
  process.exitCode = 2;
}
