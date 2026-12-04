import { existsSync } from "node:fs";
import { join } from "node:path";
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { loadProject } from "../../model/load.js";
import { STORY_ID } from "../../model/schema.js";
import {
  DEFAULT_TIMEOUT_MS,
  type GateOutcome,
  registerGate,
  runCommand,
} from "../../workflow/gates.js";
import { loadWorkflow } from "../../workflow/workflow.js";
import { oracleChanges } from "./oracle.js";

export const DOD_GATE = "dod_local";

/** The `command` of a ledger gate line for a failed `spl check dod --no-oracle` (S-037 AC4). */
export const NO_ORACLE_COMMAND = "spl check dod --no-oracle";

/**
 * The oracle part of the Definition of Done: the story's oracle files match its spec commit,
 * except for files added by strengthen commits (ADR 0008). `maxFiles` caps the list of changes.
 */
export function oracleOutcome(
  root: string,
  storyId: string,
  maxFiles = Infinity,
  deadlineMs?: number,
): GateOutcome {
  let patterns: string[];
  try {
    patterns = readProtectedPaths(root);
  } catch (err) {
    return { ok: false, details: [`oracle check failed: ${(err as Error).message}`] };
  }
  const report = oracleChanges(
    root,
    storyId,
    patterns,
    deadlineMs === undefined ? {} : { deadlineMs },
  );
  if (report.kind === "error") {
    return { ok: false, details: [`oracle check failed: ${report.message}`] };
  }
  if (report.kind === "unchanged") {
    const by = report.strengthenedBy;
    const except = by.length > 0 ? `, except strengthen commits ${by.join(", ")}` : "";
    const line = `oracle unchanged since the spec commit ${report.spec}${except}`;
    return { ok: true, details: [line] };
  }
  const shown = report.changes.slice(0, maxFiles);
  const more = report.changes.length - shown.length;
  return {
    ok: false,
    details: [
      `oracle files changed since the spec commit ${report.spec}:`,
      ...shown.map((c) => `  ${c.path} (${c.where})`),
      ...(more > 0 ? [`  … and ${more} more`] : []),
    ],
  };
}

export interface DodOptions {
  timeoutMs?: number;
  /** Caps on the report, for a summary an agent can act on. */
  maxFiles?: number;
  maxOutputLines?: number;
  /** Time (ms since the epoch) by which every command must end; none starts after it. */
  deadlineMs?: number;
  /** Skips the oracle check, for the harness's `no-locked-tests` condition (S-037). */
  skipOracle?: boolean;
}

export type DodReport =
  | { kind: "error"; message: string }
  | { kind: "done"; ok: boolean; outcomes: GateOutcome[] };

/**
 * Runs the Definition of Done of one story: the oracle check (unless `skipOracle`), then the
 * `dod_local` commands in order, stopping at the first that fails. Anything that keeps it from
 * running is an error.
 */
export async function checkStoryDod(
  root: string,
  storyId: string,
  options: DodOptions = {},
): Promise<DodReport> {
  const error = (message: string): DodReport => ({ kind: "error", message });
  if (!STORY_ID.test(storyId)) return error(`${storyId} is not a story id (S-001, for example).`);
  let commands: string[];
  try {
    const gate = loadWorkflow(root).gates[DOD_GATE];
    if (!gate) return error(`workflow.yaml declares no ${DOD_GATE} gate.`);
    commands = gate.commands ?? [];
  } catch (err) {
    return error((err as Error).message);
  }
  if (commands.length === 0) return error(`the ${DOD_GATE} gate in workflow.yaml has no commands.`);
  if (!loadProject(root).stories.some((s) => s.id === storyId)) {
    const exists = existsSync(join(root, ".sprint", "stories", `${storyId}.md`));
    return error(
      exists ? `${storyId}: invalid story file (see spl validate).` : `Unknown story ${storyId}.`,
    );
  }

  const outcomes = [
    options.skipOracle === true
      ? { ok: true, details: ["oracle check skipped (--no-oracle)"] }
      : oracleOutcome(root, storyId, options.maxFiles, options.deadlineMs),
  ];
  for (const command of commands) {
    let timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (options.deadlineMs !== undefined) {
      const left = options.deadlineMs - Date.now();
      if (left <= 0) {
        outcomes.push({
          ok: false,
          details: [`${command}: not run, the time for the check ran out`],
        });
        break;
      }
      timeoutMs = Math.min(timeoutMs, left);
    }
    const outcome = await runCommand(command, root, timeoutMs);
    const [head, ...output] = outcome.details;
    const keep = options.maxOutputLines ?? output.length;
    outcomes.push({ ok: outcome.ok, details: head ? [head, ...output.slice(-keep)] : [] });
    if (!outcome.ok) break;
  }
  return { kind: "done", ok: outcomes.every((o) => o.ok), outcomes };
}

/** Registers the oracle check of `dod_local`, so that `spl move` runs it with the commands. */
export function registerDodGate(): void {
  registerGate(DOD_GATE, (context) => {
    const gate = context.workflow.gates[DOD_GATE];
    if ((gate?.commands ?? []).length > 0) return oracleOutcome(context.root, context.story.id);
    const prose = [...(gate?.requires ?? []), ...(gate?.also ?? [])];
    const details = [`the ${DOD_GATE} gate in workflow.yaml has no commands.`];
    return { ok: false, details: [...details, ...prose.map((p) => `requires: ${p}`)] };
  });
}
