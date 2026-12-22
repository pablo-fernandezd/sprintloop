#!/usr/bin/env node
// PreToolUse hook: deny = exit 2, reason on stderr and stdout JSON; allow = silent; errors deny.
// An allowed Agent call to a plugin role may come back with an `updatedInput` (S-025 routing).
import { escaped } from "../owner.js";

let reason: string | undefined;
let updatedInput: Record<string, unknown> | undefined;
try {
  const stdin = await import("../input.js");
  const input = stdin.parseHookInput(await stdin.readHookInput());
  (await import("./errors.js")).endBy(stdin.TOOL_HOOK_END_MS);
  const decision = (await import("./policy.js")).decide(input);
  if (decision.decision === "deny") reason = decision.reason;
  else {
    const answer = (await import("../model-route/route.js")).routeCall(input);
    if (answer.kind === "deny") reason = answer.reason;
    if (answer.kind === "rewrite") updatedInput = answer.input;
  }
} catch (err) {
  const malformed = (err as Error)?.name === "MalformedInput";
  const message = err instanceof Error ? err.message : String(err);
  const kind = malformed ? "malformed input" : "internal error";
  reason = `Sprintloop protect-oracle hook denied the call (fail closed, ${kind}): ${escaped(message)}`;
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
/** The last statement: `spl hook pre-tool-use` lets a call through only when all of this ran. */
export const finished = true;
