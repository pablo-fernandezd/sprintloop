#!/usr/bin/env node
// Claude Code PreToolUse hook keeping the test oracle while a story is in progress. Deny: exit 2,
// reason on stderr and stdout JSON; allow: exit 0, silent. Any error denies (`onFailure: "block"`).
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
