import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parse } from "yaml";
import type { z } from "zod";
import { type ApprovedException, EXCEPTION_ID, exceptionSchema } from "./exception.js";
import { parseFrontMatter } from "./frontmatter.js";
import {
  DEFAULT_STATES,
  EPIC_ID,
  type Epic,
  epicSchema,
  STORY_ID,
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
  /** Approved exceptions in `.sprint/exceptions/` of the work tree (ADR 0010). */
  exceptions: (ApprovedException & { file: string; body: string })[];
  /** Ids of epic and story files that exist but failed to parse or validate. */
  brokenIds: Set<string>;
  problems: Problem[];
}

const isDirectory = (path: string) => existsSync(path) && statSync(path).isDirectory();

function markdownFiles(dir: string, problems: Problem[]): string[] {
  if (!existsSync(dir)) return [];
  if (!isDirectory(dir)) {
    problems.push({ file: dir, message: "must be a directory" });
    return [];
  }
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

/** Best guess at the id of a file that failed validation, so references to it are not "unknown". */
function brokenId(file: string, data: unknown, pattern: RegExp): string | undefined {
  const name = basename(file, ".md");
  if (pattern.test(name)) return name;
  const id = (data as { id?: unknown } | null)?.id;
  return typeof id === "string" && pattern.test(id) ? id : undefined;
}

function loadStates(sprintDir: string, problems: Problem[]): string[] {
  const file = join(sprintDir, "workflow.yaml");
  if (!existsSync(file)) return [...DEFAULT_STATES];
  try {
    const result = workflowSchema.safeParse(
      parse(readFileSync(file, "utf8"), { logLevel: "error" }),
    );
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

function loadFiles<T extends { id: string }>(
  dir: string,
  schema: z.ZodType<T>,
  idPattern: RegExp,
  problems: Problem[],
  brokenIds: Set<string>,
): (T & { file: string; body: string })[] {
  const items: (T & { file: string; body: string })[] = [];
  for (const file of markdownFiles(dir, problems)) {
    let data: unknown;
    try {
      // A FIFO or a device would block the read (and the Stop hook) forever.
      if (!statSync(file).isFile()) throw new Error("must be a regular file");
      const document = parseFrontMatter(readFileSync(file, "utf8"));
      data = document.data;
      const result = schema.safeParse(data);
      if (!result.success) {
        problems.push(...zodProblems(file, result.error));
      } else if (`${result.data.id}.md` !== basename(file)) {
        problems.push({
          file,
          field: "id",
          message: `must match the file name (${basename(file)})`,
        });
      } else {
        items.push({ ...result.data, file, body: document.body });
        continue;
      }
    } catch (err) {
      problems.push({ file, message: (err as Error).message });
    }
    const id = brokenId(file, data, idPattern);
    if (id) brokenIds.add(id);
  }
  return items;
}

/** Reads `<root>/.sprint/`, parsing every epic and story and collecting schema problems. */
export function loadProject(root: string): SprintProject {
  const sprintDir = join(root, ".sprint");
  const problems: Problem[] = [];
  const brokenIds = new Set<string>();
  const empty = {
    root,
    states: [...DEFAULT_STATES],
    epics: [],
    stories: [],
    exceptions: [],
    brokenIds,
    problems,
  };
  if (!existsSync(sprintDir)) {
    problems.push({ file: sprintDir, message: "directory not found" });
    return empty;
  }
  if (!isDirectory(sprintDir)) {
    problems.push({ file: sprintDir, message: "must be a directory" });
    return empty;
  }
  const states = loadStates(sprintDir, problems);
  const epics = loadFiles(join(sprintDir, "epics"), epicSchema, EPIC_ID, problems, brokenIds);
  const stories = loadFiles(
    join(sprintDir, "stories"),
    storySchema(states),
    STORY_ID,
    problems,
    brokenIds,
  );
  const exceptions = loadFiles(
    join(sprintDir, "exceptions"),
    exceptionSchema(states),
    EXCEPTION_ID,
    problems,
    new Set(),
  );
  return { root, states, epics, stories, exceptions, brokenIds, problems };
}
