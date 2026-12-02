import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { loadProject } from "../../model/load.js";
import { isProtectedFile, mayAffect } from "./glob.js";
import { type WriteTarget, writeTargets } from "./shell.js";

/** The hook's answer: `deny` carries the reason shown to the agent; `allow` defers to Claude Code. */
export type Decision = { decision: "allow" } | { decision: "deny"; reason: string };

/** Input that cannot be trusted to describe the tool call: the hook must fail closed. */
export class MalformedInput extends Error {}

const ALLOW: Decision = { decision: "allow" };
const PATH_FIELD: Record<string, string> = {
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function requireString(object: Record<string, unknown>, field: string, where: string): string {
  const value = object[field];
  if (typeof value !== "string" || value === "") {
    throw new MalformedInput(`${where}${field} is missing or not a string`);
  }
  return value;
}

/** Nearest directory at or above `start` that has `.sprint/workflow.yaml`. */
export function findRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".sprint", "workflow.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Reads `oracle.protected_paths`; throws when the file cannot be trusted. */
export function readProtectedPaths(root: string): string[] {
  const file = join(root, ".sprint", "workflow.yaml");
  let data: unknown;
  try {
    data = parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new MalformedInput(`cannot read ${file}: ${(err as Error).message.split("\n")[0]}`);
  }
  if (!isRecord(data)) throw new MalformedInput(`${file} is not a YAML mapping`);
  const oracle = data.oracle;
  if (oracle === undefined) return [];
  const paths = isRecord(oracle) ? oracle.protected_paths : undefined;
  if (
    paths !== undefined &&
    !(Array.isArray(paths) && paths.every((p) => typeof p === "string" && p !== ""))
  ) {
    throw new MalformedInput(`${file}: oracle.protected_paths must be a list of path patterns`);
  }
  return (paths as string[] | undefined) ?? [];
}

/** Path relative to the project root with `/` separators, or undefined when outside it. */
function insideRoot(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

/** Decides one PreToolUse call. Throws MalformedInput when it cannot decide safely. */
export function decide(input: unknown, env: NodeJS.ProcessEnv = process.env): Decision {
  if (!isRecord(input)) throw new MalformedInput("hook input is not a JSON object");
  if (input.hook_event_name !== undefined && input.hook_event_name !== "PreToolUse") {
    throw new MalformedInput(`hook_event_name is ${String(input.hook_event_name)}, not PreToolUse`);
  }
  const tool = requireString(input, "tool_name", "");
  const toolInput = input.tool_input;
  if (!isRecord(toolInput)) throw new MalformedInput("tool_input is missing or not an object");
  const pathField = PATH_FIELD[tool];
  if (pathField === undefined && tool !== "Bash") return ALLOW;

  const cwd = typeof input.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd();
  const where = "tool_input.";
  const targets: WriteTarget[] =
    pathField === undefined
      ? writeTargets(requireString(toolInput, "command", where), cwd)
      : [{ path: resolve(cwd, requireString(toolInput, pathField, where)), via: tool }];

  const projectDir = env.CLAUDE_PROJECT_DIR;
  const root = findRoot(cwd) ?? (projectDir ? findRoot(projectDir) : undefined);
  if (root === undefined) return ALLOW;
  const patterns = readProtectedPaths(root);

  const hits: { path: string; via: string; rules: string[] }[] = [];
  for (const target of targets) {
    const rel = insideRoot(root, target.path);
    if (rel === undefined) continue;
    const rules = patterns.filter((p) =>
      pathField === undefined ? mayAffect(rel, p) : isProtectedFile(rel, p),
    );
    if (rules.length > 0) hits.push({ path: rel === "" ? "." : rel, via: target.via, rules });
  }
  if (hits.length === 0) return ALLOW;

  const project = loadProject(root);
  const storyProblem = project.problems.find((p) => p.file.includes(`${sep}stories${sep}`));
  if (storyProblem) {
    throw new MalformedInput(
      `cannot tell which stories are in progress: ${storyProblem.file}: ${storyProblem.message}`,
    );
  }
  const active = project.stories.filter((s) => s.status === "in_progress").map((s) => s.id);
  if (active.length === 0) return ALLOW;

  const first = hits[0] as (typeof hits)[number];
  const rules = [...new Set(hits.flatMap((h) => h.rules))];
  const stories = active.join(", ");
  return {
    decision: "deny",
    reason:
      `Sprintloop protects the test oracle while ${stories} ${active.length > 1 ? "are" : "is"} ` +
      `in_progress: ${first.path} (${first.via}) matches oracle.protected_paths ` +
      `${rules.map((r) => `"${r}"`).join(", ")} in .sprint/workflow.yaml. ` +
      "Locked acceptance tests and fixtures may not change during implementation; " +
      "if one is wrong, stop and report it instead.",
  };
}
