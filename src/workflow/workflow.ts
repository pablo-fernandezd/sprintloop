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
  /** Conditions written as prose; reported as not checked until code implements them. */
  requires: z.array(z.string()).optional(),
  also: z.array(z.string()).optional(),
  /** A release gate: the first version it applies to (S-045). */
  since: z.string().optional(),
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
  const fail = (message: string) => {
    throw new Error(`invalid workflow: ${message}`);
  };
  const states = new Set<string>();
  for (const { id } of workflow.states) {
    if (states.has(id)) fail(`state ${id} is declared twice`);
    states.add(id);
  }
  const pairs = new Set<string>();
  for (const t of workflow.transitions) {
    for (const end of [t.from, t.to]) {
      if (!states.has(end)) fail(`transition ${t.from} -> ${t.to} uses unknown state ${end}`);
    }
    const pair = `${t.from} -> ${t.to}`;
    if (pairs.has(pair)) fail(`transition ${pair} is declared twice`);
    pairs.add(pair);
    for (const gate of t.gates) {
      if (!Object.hasOwn(workflow.gates, gate)) {
        fail(`transition ${pair} uses gate ${gate}, which is not declared under gates`);
      }
    }
  }
  return workflow;
}

/** The YAML of `<root>/.sprint/workflow.yaml`, not checked. */
export function readWorkflowFile(root: string): unknown {
  const file = join(root, ".sprint", "workflow.yaml");
  if (!existsSync(file)) throw new Error(`${file}: not found`);
  // Without the library's own warnings, which quote the file raw on stderr (S-069 AC6).
  return parse(readFileSync(file, "utf8"), { logLevel: "error" });
}

/** Reads `<root>/.sprint/workflow.yaml`. */
export function loadWorkflow(root: string): Workflow {
  return parseWorkflow(readWorkflowFile(root));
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
