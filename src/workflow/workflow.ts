import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { workflowSchema } from "../model/schema.js";

const transitionSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  gates: z.array(z.string().min(1)).default([]),
  reason: z.string().optional(),
});

const gateSchema = z.object({
  description: z.string().optional(),
  commands: z.array(z.string().min(1)).optional(),
});

export const fullWorkflowSchema = workflowSchema.extend({
  transitions: z.array(transitionSchema).default([]),
  gates: z.record(z.string(), gateSchema).default({}),
});

export type Workflow = z.infer<typeof fullWorkflowSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type GateDefinition = z.infer<typeof gateSchema>;

/** Parses a workflow definition and checks that every transition uses declared states. */
export function parseWorkflow(data: unknown): Workflow {
  const result = fullWorkflowSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`invalid workflow: ${issues.join("; ")}`);
  }
  const workflow = result.data;
  const states = new Set(workflow.states.map((s) => s.id));
  for (const t of workflow.transitions) {
    for (const end of [t.from, t.to]) {
      if (!states.has(end)) {
        throw new Error(
          `invalid workflow: transition ${t.from} -> ${t.to} uses unknown state ${end}`,
        );
      }
    }
  }
  return workflow;
}

/** Reads `<root>/.sprint/workflow.yaml`. */
export function loadWorkflow(root: string): Workflow {
  const file = join(root, ".sprint", "workflow.yaml");
  if (!existsSync(file)) throw new Error(`${file}: not found`);
  return parseWorkflow(parse(readFileSync(file, "utf8")));
}

/** States a story in `from` may move to, in declaration order. */
export function nextStates(workflow: Workflow, from: string): string[] {
  return workflow.transitions.filter((t) => t.from === from).map((t) => t.to);
}

export function findTransition(
  workflow: Workflow,
  from: string,
  to: string,
): Transition | undefined {
  return workflow.transitions.find((t) => t.from === from && t.to === to);
}
