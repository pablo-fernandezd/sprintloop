import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "../model/frontmatter.js";
import { STORY_ID } from "../model/schema.js";

/** A problem that makes the report impossible: the command prints nothing on stdout. */
export class ReportError extends Error {}

export interface Sprint {
  id: string;
  number: number;
  goal?: string;
  stories: string[];
}

const SPRINT_ARG = /^sprint-(\d+)$/;
const SPRINT_FILE = /^sprint-(\d+)\.md$/;

/** Finds and reads `.sprint/sprints/sprint-N.md` for `sprint-N`, ignoring zero padding. */
export function loadSprint(root: string, arg: string): Sprint {
  const match = SPRINT_ARG.exec(arg);
  if (!match)
    throw new ReportError(`not a sprint id: ${arg} (expected sprint-N, such as sprint-03)`);
  const number = Number(match[1]);
  const sprintDir = join(root, ".sprint");
  if (!existsSync(sprintDir) || !statSync(sprintDir).isDirectory()) {
    throw new ReportError(`.sprint/ not found in ${root}`);
  }
  const dir = join(sprintDir, "sprints");
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => Number(SPRINT_FILE.exec(f)?.[1] ?? Number.NaN) === number)
        .sort()
    : [];
  if (files.length === 0) throw new ReportError(`no sprint file for ${arg} in .sprint/sprints/`);
  if (files.length > 1) {
    throw new ReportError(`more than one sprint file for ${arg}: ${files.join(", ")}`);
  }
  const name = files[0] as string;
  const where = `.sprint/sprints/${name}`;
  let data: unknown;
  try {
    data = parseFrontMatter(readFileSync(join(dir, name), "utf8")).data;
  } catch (err) {
    throw new ReportError(`${where}: ${(err as Error).message}`);
  }
  const { id, goal, stories } = (data ?? {}) as Record<string, unknown>;
  if (id !== name.slice(0, -3)) throw new ReportError(`${where}: id: must be ${name.slice(0, -3)}`);
  if (
    !Array.isArray(stories) ||
    !stories.every((s): s is string => typeof s === "string" && STORY_ID.test(s))
  ) {
    throw new ReportError(`${where}: stories: must be a list of story ids such as S-001`);
  }
  if (goal !== undefined && typeof goal !== "string") {
    throw new ReportError(`${where}: goal: must be text`);
  }
  return { id, number, stories, ...(goal === undefined ? {} : { goal }) };
}
