import { type ChildProcess, spawn } from "node:child_process";
import type { Story } from "../model/schema.js";
import type { Workflow } from "./workflow.js";

export interface GateContext {
  root: string;
  story: Story;
  workflow: Workflow;
  /** Manual gates a person attested with `--confirm`. */
  confirmed: ReadonlySet<string>;
  /** How long each gate command may run; defaults to DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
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
export type GateCheck = (context: GateContext) => GateOutcome | Promise<GateOutcome>;

const checks = new Map<string, GateCheck>();

export function registerGate(name: string, check: GateCheck): void {
  checks.set(name, check);
}

const OUTPUT_LINES = 20;
const LINE_CHARS = 300;
const KEEP_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** Last lines of a command's output, each cut to a readable width. */
function tail(output: string): string[] {
  return output
    .trimEnd()
    .split(/\r?\n/)
    .slice(-OUTPUT_LINES)
    .map((l) => (l.length > LINE_CHARS ? `${l.slice(0, LINE_CHARS)}… (line cut)` : l));
}

/** Kills the command's whole process group, so that its children stop too. */
function killTree(child: ChildProcess): void {
  try {
    if (process.platform !== "win32" && child.pid !== undefined)
      process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/**
 * Runs one command through the shell in `cwd`. It fails on a non-zero exit, a signal, a command
 * that cannot start, or one that runs past `timeoutMs` (then its process group is killed).
 */
export function runCommand(command: string, cwd: string, timeoutMs: number): Promise<GateOutcome> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let child: ChildProcess;
    try {
      const detached = process.platform !== "win32";
      child = spawn(command, { cwd, shell: true, detached, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      const details = [`command failed (could not start: ${(err as Error).message}): ${command}`];
      return resolve({ ok: false, details });
    }
    const finish = (problem?: string) => {
      clearTimeout(timer);
      process.off("SIGINT", interrupt).off("SIGTERM", interrupt);
      const details = problem ? [`command failed (${problem}): ${command}`, ...tail(output)] : [];
      resolve({ ok: problem === undefined, details });
    };
    // A person interrupting spl stops the command too, though it runs in its own group.
    const interrupt = (signal: NodeJS.Signals) => {
      killTree(child);
      process.kill(process.pid, signal);
    };
    process.once("SIGINT", interrupt).once("SIGTERM", interrupt);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // A child that left the group may keep the pipes open: do not wait for it.
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        finish(`timed out after ${timeoutMs / 1000} s`);
      }, 2000).unref();
    }, timeoutMs);
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-KEEP_BYTES);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", (err) => finish(`could not start: ${err.message}`));
    child.on("close", (code, signal) => {
      if (timedOut) finish(`timed out after ${timeoutMs / 1000} s`);
      else if (code === 0) finish();
      else finish(code === null ? `signal ${signal ?? "unknown"}` : `exit ${code}`);
    });
  });
}

/** A gate that passes only when a person attests it with --confirm, declared or not. */
export function manualGate(name: string, context: GateContext): GateResult {
  const definition = Object.hasOwn(context.workflow.gates, name)
    ? context.workflow.gates[name]
    : undefined;
  const ok = context.confirmed.has(name);
  // The conditions a gate declares are what the person attests.
  const attests = [...(definition?.requires ?? []), ...(definition?.also ?? [])];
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

/**
 * Runs one gate. Its code check, if one is registered, runs first; then the commands declared in
 * workflow.yaml run in order and stop at the first failure. Both are reported. A declared gate
 * with neither is manual and passes only when a person attests it with --confirm. An undeclared
 * gate fails.
 */
export async function runGate(name: string, context: GateContext): Promise<GateResult> {
  const definition = context.workflow.gates[name];
  if (!definition) {
    const details = [`gate ${name} is not declared in workflow.yaml`];
    return { gate: name, kind: "automated", ok: false, details, unchecked: [] };
  }
  const commands = definition.commands ?? [];
  const check = checks.get(name);
  if (commands.length === 0 && !check) return manualGate(name, context);
  const unchecked = check ? [] : [...(definition.requires ?? []), ...(definition.also ?? [])];
  const outcomes: GateOutcome[] = [];
  if (check) {
    try {
      outcomes.push(await check(context));
    } catch (err) {
      outcomes.push({ ok: false, details: [`gate ${name} failed: ${(err as Error).message}`] });
    }
  }
  for (const command of commands) {
    const outcome = await runCommand(
      command,
      context.root,
      context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    outcomes.push(outcome);
    if (!outcome.ok) break;
  }
  const ok = outcomes.every((o) => o.ok);
  return {
    gate: name,
    kind: "automated",
    ok,
    details: outcomes.flatMap((o) => o.details),
    unchecked,
  };
}

/** Runs every gate, one after the other, so that all failures are reported at once. */
export async function runGates(
  names: readonly string[],
  context: GateContext,
): Promise<GateResult[]> {
  const results: GateResult[] = [];
  for (const name of names) results.push(await runGate(name, context));
  return results;
}
