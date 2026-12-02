import { readFileSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { loadProject } from "../model/load.js";
import { crossCheck } from "../model/validate.js";
import { runGates } from "../workflow/gates.js";
import { setStatus } from "../workflow/status.js";
import { findTransition, loadWorkflow, nextStates } from "../workflow/workflow.js";
import { formatProblem } from "./validate.js";

interface MoveOptions {
  dir: string;
  confirm: string[];
}

const collect = (value: string, previous: string[]) => [...previous, value];

function fail(message: string): number {
  console.error(message);
  return 1;
}

/** Moves a story and returns the exit code. */
export function move(storyId: string, target: string, options: MoveOptions): number {
  const project = loadProject(options.dir);
  const problems = [...project.problems, ...crossCheck(project)];
  if (problems.length > 0) {
    for (const p of problems) console.error(formatProblem(p));
    return fail("\nFix the problems reported by `spl validate` before moving a story.");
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
    console.log(`${story.id} is already in ${target}.`);
    return 0;
  }
  const transition = findTransition(workflow, story.status, target);
  if (!transition) {
    const allowed = nextStates(workflow, story.status);
    return fail(
      `${story.id}: ${story.status} -> ${target} is not allowed. Allowed next states: ${
        allowed.length > 0 ? allowed.join(", ") : "none"
      }.`,
    );
  }

  const results = runGates(transition.gates, {
    root: options.dir,
    story,
    workflow,
    confirmed: new Set(options.confirm),
  });
  for (const r of results) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.gate}`);
    for (const line of r.ok ? [] : r.details) console.log(`    ${line}`);
  }
  const failed = results.filter((r) => !r.ok).map((r) => r.gate);
  if (failed.length > 0) {
    return fail(`${story.id} stays in ${story.status}. Gates not met: ${failed.join(", ")}.`);
  }

  writeFileSync(story.file, setStatus(readFileSync(story.file, "utf8"), target));
  console.log(`${story.id}: ${story.status} -> ${target}`);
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
    .action((storyId: string, target: string, options: MoveOptions) => {
      process.exitCode = move(storyId, target, options);
    });
}
