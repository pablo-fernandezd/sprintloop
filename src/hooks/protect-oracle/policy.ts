import { readFileSync, realpathSync, statSync } from "node:fs";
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

/**
 * `path` made absolute with symbolic links resolved, as far as it exists: the deepest existing
 * ancestor goes through realpath and the missing tail is appended, so a file that does not exist
 * yet still resolves through a symlinked directory.
 */
export function canonical(path: string): string {
  let existing = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(existing), ...tail);
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return resolve(path);
      tail.unshift(existing.slice(parent.length).replace(/^[\\/]/, ""));
      existing = parent;
    }
  }
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Every directory at or above `start` that holds a `.sprint/` directory, nearest first. */
export function sprintRoots(start: string): string[] {
  const roots: string[] = [];
  let dir = canonical(start);
  for (;;) {
    if (isDirectory(join(dir, ".sprint"))) roots.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return roots;
    dir = parent;
  }
}

/** Reads `oracle.protected_paths`; throws when the file is missing or cannot be trusted. */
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
  const paths = isRecord(oracle) ? oracle.protected_paths : undefined;
  if (!(Array.isArray(paths) && paths.every((p) => typeof p === "string" && p.trim() !== ""))) {
    throw new MalformedInput(
      `${file}: oracle.protected_paths must be a list of path patterns (use [] to protect nothing)`,
    );
  }
  return paths as string[];
}

/**
 * `target` relative to `root` with `/` separators, or undefined when outside it. With
 * `ancestors`, a target that contains the root (`rm -rf ..`) counts as the root itself.
 */
function insideRoot(root: string, target: string, ancestors: boolean): string | undefined {
  const rel = relative(root, target);
  if (rel === "") return "";
  if (rel.startsWith("..") || isAbsolute(rel)) {
    const up = relative(target, root);
    return ancestors && !up.startsWith("..") && !isAbsolute(up) ? "" : undefined;
  }
  return rel.split(sep).join("/");
}

/** The denial for one project root, if any; throws when the root cannot be read safely. */
function decideForRoot(root: string, targets: WriteTarget[], shell: boolean): Decision {
  const patterns = readProtectedPaths(root);
  const hits: { path: string; via: string; rules: string[] }[] = [];
  for (const target of targets) {
    const rel = insideRoot(root, target.path, shell);
    if (rel === undefined) continue;
    const rules = patterns.filter((p) => (shell ? mayAffect(rel, p) : isProtectedFile(rel, p)));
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

  const cwd = canonical(
    typeof input.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd(),
  );
  const where = "tool_input.";
  const shell = pathField === undefined;
  const targets: WriteTarget[] = (
    shell
      ? writeTargets(requireString(toolInput, "command", where), cwd)
      : [{ path: resolve(cwd, requireString(toolInput, pathField, where)), via: tool }]
  ).map((t) => ({ ...t, path: canonical(t.path) }));

  // Every Sprintloop project around the call gets a say: the nearest `.sprint/` may be a
  // fixture nested inside the real project, and the agent can `cd` anywhere.
  const starts = [cwd, ...targets.map((t) => t.path)];
  if (env.CLAUDE_PROJECT_DIR) starts.push(env.CLAUDE_PROJECT_DIR);
  const roots = [...new Set(starts.flatMap(sprintRoots))];
  for (const root of roots) {
    const decision = decideForRoot(root, targets, shell);
    if (decision.decision === "deny") return decision;
  }
  return ALLOW;
}
