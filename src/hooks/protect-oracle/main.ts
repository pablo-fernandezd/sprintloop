#!/usr/bin/env node
// PreToolUse hook: deny = exit 2, reason on stderr and stdout JSON; allow = silent; errors deny.
// An allowed Agent call to a plugin role may come back with an `updatedInput` (S-025 routing).
import { readFileSync } from "node:fs";

let reason: string | undefined;
let updatedInput: Record<string, unknown> | undefined;
try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const decision = (await import("./policy.js")).decide(input);
  if (decision.decision === "deny") reason = decision.reason;
  else {
    const answer = (await import("../model-route/route.js")).routeCall(input);
    if (answer.kind === "deny") reason = answer.reason;
    if (answer.kind === "rewrite") updatedInput = answer.input;
  }
  // A commit must not lock in what a background job wrote after the last check (S-047).
  if (reason === undefined && /\bcommit\b/.test(String(Object(Object(input).tool_input).command))) {
    const check = (await import("./state.js")).postToolUse(JSON.stringify(input));
    if (check.code !== 0) reason = `No commit while locked files differ. ${check.message}`;
  }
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
} else if (updatedInput !== undefined) {
  const json = { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } };
  process.stdout.write(`${JSON.stringify(json)}\n`);
}
