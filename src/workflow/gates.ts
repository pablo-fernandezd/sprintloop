import { spawnSync } from "node:child_process";
import type { Story } from "../model/schema.js";
import type { Workflow } from "./workflow.js";

export interface GateContext {
  root: string;
  story: Story;
  workflow: Workflow;
  /** Manual gates a person attested with `--confirm`. */
  confirmed: ReadonlySet<string>;
}

export interface GateOutcome {
  ok: boolean;
  details: string[];
}

export interface GateResult extends GateOutcome {
  gate: string;
  kind: "automated" | "manual";
  /** Conditions the gate declares in prose that no code checks yet. */
  unchecked: string[];
}

/** A gate implemented in code, such as the Definition of Ready. */
export type GateCheck = (context: GateContext) => GateOutcome;

const checks = new Map<string, GateCheck>();

export function registerGate(name: string, check: GateCheck): void {
  checks.set(name, check);
}

const OUTPUT_LINES = 20;

function runCommand(command: string, cwd: string): GateOutcome {
  const r = spawnSync(command, { cwd, shell: true, encoding: "utf8" });
  if (r.status === 0) return { ok: true, details: [] };
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd().split(/\r?\n/).slice(-OUTPUT_LINES);
  const exit = r.status === null ? `signal ${r.signal ?? "unknown"}` : `exit ${r.status}`;
  return { ok: false, details: [`command failed (${exit}): ${command}`, ...output] };
}

/**
 * Runs one gate. Commands declared in workflow.yaml run first, in order, and stop at the first
 * failure; then the gate's code check, if one is registered. A declared gate with neither is
 * manual and passes only when a person attests it with --confirm. An undeclared gate fails.
 */
export function runGate(name: string, context: GateContext): GateResult {
  const definition = context.workflow.gates[name];
  if (!definition) {
    const details = [`gate ${name} is not declared in workflow.yaml`];
    return { gate: name, kind: "automated", ok: false, details, unchecked: [] };
  }
  const commands = definition.commands ?? [];
  const check = checks.get(name);
  if (commands.length === 0 && !check) {
    const ok = context.confirmed.has(name);
    // For a manual gate, the declared conditions are what the person attests.
    const attests = [...(definition.requires ?? []), ...(definition.also ?? [])];
    const details = ok
      ? ["attested with --confirm"]
      : [`manual gate: attest it with --confirm ${name}`];
    return {
      gate: name,
      kind: "manual",
      ok,
      details: [...details, ...attests.map((a) => `attests: ${a}`)],
      unchecked: [],
    };
  }
  const unchecked = check ? [] : [...(definition.requires ?? []), ...(definition.also ?? [])];
  for (const command of commands) {
    const outcome = runCommand(command, context.root);
    if (!outcome.ok) return { gate: name, kind: "automated", ...outcome, unchecked };
  }
  const outcome = check ? check(context) : { ok: true, details: [] };
  return { gate: name, kind: "automated", ...outcome, unchecked };
}

/** Runs every gate, so that all failures are reported at once. */
export function runGates(names: readonly string[], context: GateContext): GateResult[] {
  return names.map((name) => runGate(name, context));
}
