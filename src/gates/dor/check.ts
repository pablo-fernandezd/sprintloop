import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "../../model/frontmatter.js";
import { loadProject, type SprintProject } from "../../model/load.js";
import {
  CHANGE_KINDS,
  type HumanChecksRule,
  isHumanCheck,
  RISKS,
  STORY_ID,
} from "../../model/schema.js";
import { registerGate } from "../../workflow/gates.js";
import { loadWorkflow } from "../../workflow/workflow.js";
import { acceptanceCriteria, isGivenWhenThen } from "./criteria.js";

/** States in which a dependency counts as resolved. */
export const RESOLVED_STATES: readonly string[] = ["merged", "done"];

/** What the Definition of Ready looks at in a story: its raw front matter and its body. */
export interface DorInput {
  data: unknown;
  body: string;
}

/** How a dependency stands: its status, or why it has none. */
export type DependencyLookup = (
  id: string,
) => { status: string } | { problem: "unknown" | "invalid" };

const show = (value: unknown) => JSON.stringify(value) ?? String(value);

/**
 * What is missing under the workflow's `human_checks` rule (ADR 11 point 2): nothing when the
 * story has a human check, or when neither its risk nor a kind in `touches` asks for one.
 */
function missingHumanCheck(
  data: { risk?: unknown; human_checks?: unknown; touches?: unknown },
  rule: HumanChecksRule,
): string[] {
  if (Array.isArray(data.human_checks) && data.human_checks.some(isHumanCheck)) return [];
  const kinds = data.touches === undefined ? [] : data.touches;
  const known = (kind: unknown) => (CHANGE_KINDS as readonly unknown[]).includes(kind);
  if (!Array.isArray(kinds) || !kinds.every(known)) {
    return [`touches ${show(kinds)} is not a list of ${CHANGE_KINDS.join(" | ")}`];
  }
  const { risk, touches } = rule.required_for;
  const reasons = [
    ...risk.filter((r) => r === data.risk).map((r) => `risk ${r}`),
    ...touches.filter((kind) => kinds.includes(kind)).map((kind) => `touches ${kind}`),
  ];
  if (reasons.length === 0) return [];
  const why = [...new Set(reasons)].join(", ");
  return [`human_checks has no check, and ADR 11 point 2 asks for at least one (${why})`];
}

/**
 * Returns one line per Definition of Ready item the story misses, or an empty list when it is
 * ready. Works on raw front matter, so a story that fails `spl validate` is still explained.
 */
export function checkDor(
  input: DorInput,
  lookup: DependencyLookup,
  rule?: HumanChecksRule,
): string[] {
  const data = (typeof input.data === "object" && input.data !== null ? input.data : {}) as {
    risk?: unknown;
    scope?: { include?: unknown } | null;
    depends_on?: unknown;
    human_checks?: unknown;
    touches?: unknown;
  };
  const missing: string[] = [];

  if (!acceptanceCriteria(input.body).some(isGivenWhenThen)) {
    missing.push("no acceptance criterion is written as Given/When/Then");
  }

  if (data.risk === undefined || data.risk === null) {
    missing.push(`risk is not set (${RISKS.join(" | ")})`);
  } else if (!(RISKS as readonly unknown[]).includes(data.risk)) {
    missing.push(`risk ${show(data.risk)} is not one of ${RISKS.join(" | ")}`);
  }

  const include = typeof data.scope === "object" ? data.scope?.include : undefined;
  if (!Array.isArray(include)) {
    missing.push(
      include === undefined ? "scope.include is not set" : "scope.include is not a list of paths",
    );
  } else if (include.length === 0) {
    missing.push("scope.include is empty");
  }

  const depends = data.depends_on ?? [];
  if (!Array.isArray(depends)) {
    missing.push(`depends_on ${show(depends)} is not a list of story ids`);
  } else {
    for (const id of new Set(depends)) {
      if (typeof id !== "string" || !STORY_ID.test(id)) {
        missing.push(`depends_on entry ${show(id)} is not a story id`);
        continue;
      }
      const found = lookup(id);
      if ("status" in found) {
        if (!RESOLVED_STATES.includes(found.status)) {
          missing.push(`depends on ${id}, which is ${found.status}, not merged or done`);
        }
      } else if (found.problem === "unknown") {
        missing.push(`depends on ${id}, which does not exist`);
      } else {
        missing.push(`depends on ${id}, whose file is invalid (see spl validate)`);
      }
    }
  }
  if (rule) missing.push(...missingHumanCheck(data, rule));
  return missing;
}

/** Looks dependencies up among the stories of a loaded project. */
export function projectLookup(project: SprintProject): DependencyLookup {
  return (id) => {
    const story = project.stories.find((s) => s.id === id);
    if (story) return { status: story.status };
    return { problem: project.brokenIds.has(id) ? "invalid" : "unknown" };
  };
}

export type DorReport =
  | { kind: "ready"; missing: [] }
  | { kind: "not_ready"; missing: string[] }
  | { kind: "error"; message: string };

/**
 * Checks one story of the project at `root`. The story is read even when it fails validation,
 * so that every missing item can be listed.
 */
export function checkStoryDor(root: string, storyId: string): DorReport {
  if (!STORY_ID.test(storyId)) {
    return { kind: "error", message: `${storyId} is not a story id (S-001, for example).` };
  }
  if (!existsSync(join(root, ".sprint"))) {
    return { kind: "error", message: `${join(root, ".sprint")}: directory not found.` };
  }
  let rule: HumanChecksRule | undefined;
  const workflowFile = join(root, ".sprint", "workflow.yaml");
  try {
    // Only a workflow.yaml that is not there means no rule: one that cannot be read is an error.
    const found = lstatSync(workflowFile, { throwIfNoEntry: false }) !== undefined;
    rule = found ? loadWorkflow(root).human_checks : undefined;
  } catch (err) {
    return { kind: "error", message: `${workflowFile}: ${(err as Error).message}` };
  }
  const project = loadProject(root);
  const lookup = projectLookup(project);
  const story = project.stories.find((s) => s.id === storyId);
  let input: DorInput;
  if (story) {
    input = { data: story, body: story.body };
  } else {
    const file = join(root, ".sprint", "stories", `${storyId}.md`);
    if (!existsSync(file)) return { kind: "error", message: `Unknown story ${storyId}.` };
    try {
      input = parseFrontMatter(readFileSync(file, "utf8"));
    } catch (err) {
      return { kind: "error", message: `${storyId}: ${(err as Error).message}` };
    }
  }
  const missing = checkDor(input, lookup, rule);
  return missing.length === 0 ? { kind: "ready", missing: [] } : { kind: "not_ready", missing };
}

/** Registers the `dor` gate, so that `spl move` runs the same check as `spl check dor`. */
export function registerDorGate(): void {
  registerGate("dor", (context) => {
    const report = checkStoryDor(context.root, context.story.id);
    if (report.kind === "error") return { ok: false, details: [report.message] };
    return { ok: report.kind === "ready", details: report.missing };
  });
}
