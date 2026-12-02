import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { parseFrontMatter } from "../../model/frontmatter.js";
import { loadProject } from "../../model/load.js";
import { Budget, BudgetExceeded, MalformedInput } from "./errors.js";
import { isProtectedFile, mayAffect } from "./glob.js";
import { pathTokens, type WriteTarget, writeTargets } from "./shell.js";

export { MalformedInput };

/** The hook's answer: `deny` carries the reason shown to the agent; `allow` defers to Claude Code. */
export type Decision = { decision: "allow" } | { decision: "deny"; reason: string };

/** A target with the edit tools' own reach: exactly that file. */
type Target = Omit<WriteTarget, "reach"> & { reach: WriteTarget["reach"] | "file" };

const ALLOW: Decision = { decision: "allow" };
const PATH_FIELD: Record<string, string> = {
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};
/** Claude Code tools that write no files; any other tool has its string fields checked. */
const NON_WRITING_TOOLS = new Set(
  (
    "Read Grep Glob LS NotebookRead WebFetch WebSearch TodoWrite Task Agent Skill ToolSearch " +
    "AskUserQuestion ExitPlanMode EnterPlanMode BashOutput KillShell TaskOutput TaskStop " +
    "TaskCreate TaskGet TaskList TaskUpdate SendMessage ListMcpResourcesTool ReadMcpResourceTool"
  ).split(" "),
);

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
export function sprintRoots(start: string, seen = new Map<string, boolean>()): string[] {
  const roots: string[] = [];
  let dir = start;
  for (;;) {
    let has = seen.get(dir);
    if (has === undefined) {
      has = isDirectory(join(dir, ".sprint"));
      seen.set(dir, has);
    }
    if (has) roots.push(dir);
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
    throw new MalformedInput(`${file}: oracle.protected_paths must be a list of path patterns`);
  }
  return paths as string[];
}

/**
 * `target` relative to `root` with `/` separators, or undefined when outside it. For a `tree`
 * target, one that contains the root (`rm -rf ..`) counts as the root itself.
 */
function insideRoot(root: string, target: Target): string | undefined {
  const rel = relative(root, target.path);
  if (rel === "") return "";
  if (rel.startsWith("..") || isAbsolute(rel)) {
    const up = relative(target.path, root);
    return target.reach === "tree" && !up.startsWith("..") && !isAbsolute(up) ? "" : undefined;
  }
  return rel.split(sep).join("/");
}

const lower = (s: string) => s.toLowerCase();
const STORY_FILE = /(^|[\\/])\.sprint[\\/]stories[\\/][^\\/]+\.md$/i;
/** The state the hook reads, protected like the oracle while a story is in progress. */
const OWN_WORKFLOW = ".sprint/workflow.yaml";
const OWN_STORIES = ".sprint/stories/**";

/**
 * Whether a target changes the state the hook itself reads. Edit and Write may change a story
 * file except its status; shell commands may not write story files at all (they cannot be
 * told apart), and nothing may write, move or delete the workflow or the stories directory.
 */
function touchesOwnState(rel: string, target: Target): boolean {
  if (target.partial) return false;
  if (target.reach === "file") {
    return isProtectedFile(rel, OWN_WORKFLOW) || (STORY_FILE.test(rel) && target.status === true);
  }
  const reach = target.reach === "tree" ? "tree" : "path";
  if (target.reach === "tree" && rel === "") return true;
  return mayAffect(rel, OWN_WORKFLOW, reach) || mayAffect(rel, OWN_STORIES, reach);
}

function reaches(rel: string, target: Target, pattern: string): boolean {
  if (target.reach === "file") return isProtectedFile(rel, pattern);
  return mayAffect(rel, pattern, target.reach === "tree" ? "tree" : "path");
}

/** The denial for one project root, if any; throws when the root cannot be read safely. */
function decideForRoot(root: string, targets: Target[]): Decision {
  const inside = targets.flatMap((t) => {
    const rel = insideRoot(root, t);
    return rel === undefined ? [] : [{ rel, target: t }];
  });
  if (inside.length === 0) return ALLOW;
  const patterns = readProtectedPaths(root);

  const oracleHits: { path: string; via: string; rules: string[] }[] = [];
  const stateHits: { path: string; via: string }[] = [];
  for (const { rel, target } of inside) {
    const path = rel === "" ? "." : rel;
    const rules = patterns.filter((p) => reaches(rel, target, p));
    if (rules.length > 0) oracleHits.push({ path, via: target.via, rules });
    else if (touchesOwnState(rel, target)) stateHits.push({ path, via: target.via });
  }
  if (oracleHits.length === 0 && stateHits.length === 0) return ALLOW;

  const project = loadProject(root);
  const storyProblem = project.problems.find((p) =>
    lower(relative(root, p.file).split(sep).join("/")).startsWith(".sprint/stories"),
  );
  if (storyProblem) {
    throw new MalformedInput(
      `cannot tell which stories are in progress: ${storyProblem.file}: ${storyProblem.message}`,
    );
  }
  const active = project.stories.filter((s) => s.status === "in_progress").map((s) => s.id);
  if (active.length === 0) return ALLOW;
  const stories = `${active.join(", ")} ${active.length > 1 ? "are" : "is"} in_progress`;

  const oracle = oracleHits[0];
  if (oracle !== undefined) {
    const rules = [...new Set(oracleHits.flatMap((h) => h.rules))];
    return {
      decision: "deny",
      reason:
        `Sprintloop protects the test oracle while ${stories}: ${oracle.path} (${oracle.via}) ` +
        `matches the protected path rule ${rules.map((r) => `"${r}"`).join(", ")}. ` +
        "Locked acceptance tests and fixtures may not change during implementation; " +
        "if one is wrong, stop and report it instead.",
    };
  }
  const state = stateHits[0] as { path: string; via: string };
  return {
    decision: "deny",
    reason:
      `Sprintloop's workflow state cannot change by hand while ${stories}: ${state.path} ` +
      `(${state.via}). Story status changes go through \`spl move\`; if the workflow itself ` +
      "is wrong, stop and report it instead.",
  };
}

/** Line-level `status:` values of a text, to tell whether an edit changes a story's status. */
const statusLines = (text: unknown) =>
  typeof text === "string"
    ? [...text.matchAll(/^[ \t]*status[ \t]*:(.*)$/gim)].map((m) => m[1]?.trim())
    : [];
/** The story's status as its front matter parses, or a marker when it does not parse. */
function parsedStatus(text: unknown): string {
  if (typeof text !== "string") return "(no text)";
  try {
    const data = parseFrontMatter(text).data;
    return JSON.stringify(isRecord(data) ? (data.status ?? null) : null);
  } catch {
    return "(unparsable front matter)";
  }
}
const changesStatus = (before: unknown, after: unknown) =>
  parsedStatus(before) !== parsedStatus(after) ||
  JSON.stringify(statusLines(before)) !== JSON.stringify(statusLines(after));

/** Applies one Edit (`old_string`, `new_string`, `replace_all`) the way the tool does. */
function applyEdit(text: string, edit: Record<string, unknown>): string {
  const from = edit.old_string;
  const to = edit.new_string;
  if (typeof from !== "string" || typeof to !== "string" || from === "") return text;
  return edit.replace_all === true ? text.split(from).join(to) : text.replace(from, () => to);
}

/**
 * Whether an edit tool changes the `status:` of a story file: the edits are applied to the
 * current file and the status lines compared. A story file that cannot be read counts as changed.
 */
function editChangesStatus(tool: string, input: Record<string, unknown>, file: string): boolean {
  if (!STORY_FILE.test(file) || !existsSync(file)) return false;
  let before: string;
  try {
    before = readFileSync(file, "utf8");
  } catch {
    return true;
  }
  let after = before;
  if (tool === "Edit") after = applyEdit(before, input);
  else if (tool === "MultiEdit") {
    const edits = Array.isArray(input.edits) ? input.edits : [];
    for (const e of edits) after = isRecord(e) ? applyEdit(after, e) : after;
  } else if (tool === "Write") after = typeof input.content === "string" ? input.content : "";
  else return true;
  return changesStatus(before, after);
}

/** Nearest directory at or above `start` that holds `.git` (a directory or a worktree file). */
function gitTop(start: string): string | undefined {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

const within = (outer: string, inner: string) => {
  const rel = relative(outer, inner);
  return !rel.startsWith("..") && !isAbsolute(rel);
};

/** Whether any project around the session has a story in progress (budget errors only). */
function anyStoryInProgress(starts: string[]): boolean {
  const seen = new Map<string, boolean>();
  for (const root of new Set(starts.flatMap((s) => sprintRoots(s, seen)))) {
    const project = loadProject(root);
    if (project.problems.length > 0) return true;
    if (project.stories.some((s) => s.status === "in_progress")) return true;
  }
  return false;
}

/** All strings inside a tool input, for tools the hook does not model. */
function strings(value: unknown, budget: Budget, out: string[] = []): string[] {
  budget.spend();
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, budget, out);
  else if (isRecord(value)) for (const v of Object.values(value)) strings(v, budget, out);
  return out;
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
  if (NON_WRITING_TOOLS.has(tool)) return ALLOW;
  if (input.cwd !== undefined && (typeof input.cwd !== "string" || input.cwd === "")) {
    throw new MalformedInput("cwd is not a string");
  }
  const cwd = canonical(typeof input.cwd === "string" ? input.cwd : process.cwd());
  const projectDir = env.CLAUDE_PROJECT_DIR || undefined;
  const home = env.HOME || homedir();

  try {
    return decideCall(tool, toolInput, cwd, projectDir, home);
  } catch (err) {
    // A budget only protects the oracle: with nothing in progress there is nothing to protect.
    if (err instanceof BudgetExceeded) {
      // Every project the call could reach: around the session and above the fixed prefix of
      // every path-like word of the input.
      const starts = new Set(projectDir ? [cwd, canonical(projectDir)] : [cwd]);
      for (const text of strings(toolInput, new Budget(Number.POSITIVE_INFINITY, "input"))) {
        for (const token of pathTokens(text)) {
          const fixed = token.split(/[*?[{$]/, 1)[0] ?? "";
          const expanded = fixed.startsWith("~") ? home + fixed.slice(1) : fixed;
          starts.add(canonical(dirname(resolve(cwd, expanded === "" ? "." : `${expanded}x`))));
        }
      }
      if (!anyStoryInProgress([...starts])) return ALLOW;
    }
    throw err;
  }
}

function decideCall(
  tool: string,
  toolInput: Record<string, unknown>,
  cwd: string,
  projectDir: string | undefined,
  home: string,
): Decision {
  const where = "tool_input.";
  let targets: Target[];
  const pathField = PATH_FIELD[tool];
  if (pathField !== undefined) {
    const file = canonical(resolve(cwd, requireString(toolInput, pathField, where)));
    const status = editChangesStatus(tool, toolInput, file);
    targets = [{ path: file, via: tool, reach: "file", status }];
  } else if (tool === "Bash") {
    const command = requireString(toolInput, "command", where);
    targets = writeTargets(command, cwd, { home, projectDir });
  } else {
    // Any other tool (an MCP file server, PowerShell...): every path its input names counts.
    const budget = new Budget(20_000, "the tool input");
    targets = strings(toolInput, budget).flatMap((text) =>
      pathTokens(text).map((token) => {
        budget.spend();
        return { path: resolve(cwd, token), via: `${tool} names it`, reach: "mention" as const };
      }),
    );
  }
  const budget = new Budget(50_000, "the call");
  targets = targets.map((t) => {
    budget.spend();
    return { ...t, path: canonical(t.path) };
  });

  // Every Sprintloop project around the call gets a say when the call touches it: the nearest
  // `.sprint/` may be a fixture nested inside the real project, and the agent can `cd` anywhere.
  const seen = new Map<string, boolean>();
  const starts = [cwd, ...targets.map((t) => t.path)];
  if (projectDir) starts.push(canonical(projectDir));
  const roots = [...new Set(starts.flatMap((s) => sprintRoots(s, seen)))];
  const patterns = new Map<string, string[] | undefined>();
  const patternsOf = (root: string) => {
    if (!patterns.has(root)) {
      try {
        patterns.set(root, readProtectedPaths(root));
      } catch {
        patterns.set(root, undefined);
      }
    }
    return patterns.get(root);
  };
  // Only a project inside the session's own project may declare a nested one a fixture, so a
  // decoy `.sprint/` written above the project cannot switch the hook off.
  // Only the session's own project may declare nested projects fixtures: the nearest project
  // of CLAUDE_PROJECT_DIR, and of the cwd's git work tree when that lies inside or beside it (a
  // worktree), never a work tree that contains it (a `.git` moved above the project). Without
  // CLAUDE_PROJECT_DIR, only the cwd's nearest project. A decoy `.sprint/` above is never one.
  const anchor = projectDir ? canonical(projectDir) : undefined;
  const top = gitTop(cwd);
  const anchorDirs = anchor === undefined ? [cwd] : [anchor];
  if (anchor !== undefined && top !== undefined && !within(top, anchor)) anchorDirs.push(top);
  const deciders = new Set(anchorDirs.flatMap((dir) => sprintRoots(dir, seen).slice(0, 1)));
  for (const root of roots) {
    // A project inside another project's protected paths is a fixture: the outer one decides.
    const fixture = roots.some((outer) => {
      if (!deciders.has(outer)) return false;
      const rel = relative(outer, root);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
      const outerPatterns = patternsOf(outer);
      const relPosix = rel.split(sep).join("/");
      return outerPatterns?.some((p) => isProtectedFile(relPosix, p)) ?? false;
    });
    if (fixture) continue;
    const decision = decideForRoot(root, targets);
    if (decision.decision === "deny") return decision;
  }
  return ALLOW;
}
