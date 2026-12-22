import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { checkNoLinks, checkProjectFile, replaceFile } from "../files/replace.js";
import { isExceptionLine, transitionException } from "../gates/exceptions.js";
import { recordGateFailures } from "../ledger/file.js";
import { parseFrontMatter } from "../model/frontmatter.js";
import { loadProject } from "../model/load.js";
import { crossCheck } from "../model/validate.js";
import { detail, say, warn } from "../security/common.js";
import { type GateContext, manualGate, runGates } from "../workflow/gates.js";
import { extraReviews, MERGED } from "../workflow/risk.js";
import { setStatus } from "../workflow/status.js";
import { findTransition, loadWorkflow, nextStates } from "../workflow/workflow.js";
import { formatProblem } from "./validate.js";

interface MoveOptions {
  dir: string;
  confirm: string[];
}

const collect = (value: string, previous: string[]) => [...previous, value];

function fail(message: string): number {
  warn(message);
  return 1;
}

function parseFrontMatterStatus(text: string): unknown {
  try {
    return (parseFrontMatter(text).data as { status?: unknown } | null)?.status;
  } catch {
    return undefined;
  }
}

/** Moves a story and returns the exit code. */
export async function move(storyId: string, target: string, options: MoveOptions): Promise<number> {
  const project = loadProject(options.dir);
  const problems = [...project.problems, ...crossCheck(project)];
  if (problems.length > 0) {
    for (const p of problems) warn(formatProblem(p));
    warn();
    return fail("Fix the problems reported by `spl validate` before moving a story.");
  }
  const story = project.stories.find((s) => s.id === storyId);
  if (!story) return fail(`Unknown story ${storyId}.`);

  let workflow: ReturnType<typeof loadWorkflow>;
  try {
    workflow = loadWorkflow(options.dir);
  } catch (err) {
    return fail((err as Error).message);
  }
  if (!workflow.states.some((s) => s.id === target)) {
    return fail(`Unknown state ${target}. States: ${workflow.states.map((s) => s.id).join(", ")}.`);
  }
  if (story.status === target) {
    say(`${story.id} is already in ${target}.`);
    return 0;
  }
  const transition = findTransition(workflow, story.status, target);
  const states = workflow.states.map((s) => s.id);
  // An approved exception (ADR 0010) is read only for a move that would fail otherwise.
  const byException = () => {
    const found = transitionException(options.dir, states, story.id, story.status, target);
    for (const line of found.lines) say(`    ${line}`);
    return found.record !== undefined;
  };
  if (!transition && !byException()) {
    const allowed = nextStates(workflow, story.status);
    return fail(
      `${story.id}: ${story.status} -> ${target} is not allowed. Allowed next states: ${
        allowed.length > 0 ? allowed.join(", ") : "none"
      }.`,
    );
  }

  let extras: string[] = [];
  try {
    if (target === MERGED) extras = extraReviews(options.dir, story.risk);
  } catch (err) {
    return fail((err as Error).message);
  }

  // Prepare the new file before any gate runs, so a file that cannot be rewritten safely
  // fails fast and nothing is half done.
  const checkStory = () => {
    checkNoLinks(story.file, options.dir);
    checkProjectFile(story.file, options.dir);
  };
  try {
    checkStory();
  } catch (err) {
    return fail((err as Error).message);
  }
  const original = readFileSync(story.file, "utf8");
  if (parseFrontMatterStatus(original) !== story.status) {
    return fail(`${story.file} changed since it was validated. Run spl move again.`);
  }
  let updated: string;
  try {
    updated = setStatus(original, target);
  } catch (err) {
    return fail(`${story.file}: ${(err as Error).message}`);
  }

  const context: GateContext = {
    root: options.dir,
    story,
    workflow,
    confirmed: new Set(options.confirm),
  };
  const results = transition ? await runGates(transition.gates, context) : [];
  // The Definition of Ready is a gate of the transition: an extra review may have the same name.
  const notReady = results.some((r) => !r.ok && r.gate === "dor");
  if (transition) {
    // A transition's manual gate of the same name already asks for the attestation.
    const asked = new Set(results.filter((r) => r.kind === "manual").map((r) => r.gate));
    results.push(...extras.filter((e) => !asked.has(e)).map((e) => manualGate(e, context)));
  }
  for (const r of results) {
    const attested = r.ok && r.kind === "manual" ? " (attested with --confirm)" : "";
    say(`${r.ok ? "✓" : "✗"} ${r.gate}${attested}`);
    const keep = (d: string) => d.startsWith("attests: ") || isExceptionLine(d);
    const shown = r.ok ? r.details.filter(keep) : r.details;
    for (const line of shown) say(detail(line));
    for (const item of r.unchecked) say(`    ! not checked yet: ${item}`);
  }
  const failed = results.filter((r) => !r.ok).map((r) => r.gate);
  // A move whose Definition of Ready fails changes no file (S-006): nothing is recorded.
  recordGateFailures(
    options.dir,
    results
      .filter((r) => !r.ok && !notReady)
      .map((r) => ({
        gate: r.gate,
        story: story.id,
        command: "spl move",
        manual: r.kind === "manual",
        from: story.status,
        to: target,
      })),
  );
  if (transition && failed.length > 0 && !byException()) {
    return fail(`${story.id} stays in ${story.status}. Gates not met: ${failed.join(", ")}.`);
  }

  try {
    checkStory();
  } catch (err) {
    return fail((err as Error).message);
  }
  if (readFileSync(story.file, "utf8") !== original) {
    return fail(`${story.file} changed while the gates ran. Run spl move again.`);
  }
  try {
    replaceFile(story.file, options.dir, updated, checkStory, "spl-move");
  } catch (err) {
    return fail(`${story.file}: ${(err as Error).message}`);
  }
  say(`${story.id}: ${story.status} -> ${target}`);
  return 0;
}

export function registerMove(program: Command): void {
  program
    .command("move")
    .description("move a story to another state, if workflow.yaml allows it and its gates pass")
    .argument("<story>", "story id, for example S-001")
    .argument("<state>", "target state")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--confirm <gate>", "attest a manual gate (repeatable)", collect, [])
    .action(async (storyId: string, target: string, options: MoveOptions) => {
      process.exitCode = await move(storyId, target, options);
    });
}
