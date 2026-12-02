import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parse } from "yaml";
import type { z } from "zod";
import { parseFrontMatter } from "./frontmatter.js";
import {
  DEFAULT_STATES,
  type Epic,
  epicSchema,
  type Story,
  storySchema,
  workflowSchema,
} from "./schema.js";

export interface Problem {
  file: string;
  field?: string;
  message: string;
}

export interface SprintProject {
  root: string;
  states: string[];
  epics: Epic[];
  stories: Story[];
  problems: Problem[];
}

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => join(dir, f));
}

function zodProblems(file: string, error: z.ZodError): Problem[] {
  return error.issues.map((issue) => {
    const field = issue.path.join(".");
    return field ? { file, field, message: issue.message } : { file, message: issue.message };
  });
}

function loadStates(sprintDir: string, problems: Problem[]): string[] {
  const file = join(sprintDir, "workflow.yaml");
  if (!existsSync(file)) return [...DEFAULT_STATES];
  try {
    const result = workflowSchema.safeParse(parse(readFileSync(file, "utf8")));
    if (!result.success) {
      problems.push(...zodProblems(file, result.error));
      return [...DEFAULT_STATES];
    }
    return result.data.states.map((s) => s.id);
  } catch (err) {
    problems.push({ file, message: (err as Error).message });
    return [...DEFAULT_STATES];
  }
}

/** Reads `<root>/.sprint/`, parsing every epic and story and collecting schema problems. */
export function loadProject(root: string): SprintProject {
  const sprintDir = join(root, ".sprint");
  const problems: Problem[] = [];
  if (!existsSync(sprintDir)) {
    problems.push({ file: sprintDir, message: "directory not found" });
    return { root, states: [...DEFAULT_STATES], epics: [], stories: [], problems };
  }
  const states = loadStates(sprintDir, problems);
  const schema = storySchema(states);

  const epics: Epic[] = [];
  for (const file of markdownFiles(join(sprintDir, "epics"))) {
    try {
      const { data, body } = parseFrontMatter(readFileSync(file, "utf8"));
      const result = epicSchema.safeParse(data);
      if (result.success) epics.push({ ...result.data, file, body });
      else problems.push(...zodProblems(file, result.error));
    } catch (err) {
      problems.push({ file, message: (err as Error).message });
    }
  }

  const stories: Story[] = [];
  for (const file of markdownFiles(join(sprintDir, "stories"))) {
    try {
      const { data, body } = parseFrontMatter(readFileSync(file, "utf8"));
      const result = schema.safeParse(data);
      if (!result.success) {
        problems.push(...zodProblems(file, result.error));
        continue;
      }
      if (`${result.data.id}.md` !== basename(file)) {
        problems.push({
          file,
          field: "id",
          message: `must match the file name (${basename(file)})`,
        });
      }
      stories.push({ ...result.data, file, body });
    } catch (err) {
      problems.push({ file, message: (err as Error).message });
    }
  }

  return { root, states, epics, stories, problems };
}
