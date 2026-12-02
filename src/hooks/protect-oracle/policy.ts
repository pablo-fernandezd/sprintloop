import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { parseFrontMatter } from "../../model/frontmatter.js";
import { loadProject } from "../../model/load.js";
import { BudgetExceeded, budget, checkDeadline, MalformedInput, startDeadline } from "./errors.js";
import { mayAffect, normalizePattern, staticPrefix } from "./glob.js";
import { parse, type Script } from "./shell.js";
import { isStrict } from "./strict.js";

export { MalformedInput };
/** The hook's answer: `deny` carries the reason shown to the agent; `allow` defers to Claude Code. */
export type Decision = { decision: "allow" } | { decision: "deny"; reason: string };
/** A path the call writes or names; `tree` also reaches everything below it (`rm -r tests`). */
type Target = { path: string; via: string; tree: boolean };
/** The raw call when it is not strict read-only, and the directories it may run in. */
type Text = { raw: string; dirs: string[] };
/** Claude Code tools that write no files; any other tool has its string fields checked. */
const NON_WRITING = new RegExp(
  "^(Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|TodoWrite|Task|Agent|Skill|ToolSearch|" +
    "AskUserQuestion|ExitPlanMode|EnterPlanMode|BashOutput|KillShell|TaskOutput|TaskStop|" +
    "TaskCreate|TaskGet|TaskList|TaskUpdate|SendMessage|ListMcpResourcesTool|ReadMcpResourceTool)$",
);
const NOT_STRICT = "named by a command that is not strictly read-only";
/** A `.git` or `.sprint` name (a dot-name with a wildcard, like `.gi?`, counts). */
const MARKER = /(^|[\\/])(\.(git|sprint)|\.[^\\/]*[*?[{][^\\/]*)([\\/]|$)/i;

const posix = (p: string) => p.split(sep).join("/");
const within = (outer: string, inner: string) => !/^\.\.([\\/]|$)/.test(relative(outer, inner));
const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isRecord = (v: unknown): v is Record<string, unknown> => Object(v) === v;

function requireString(object: Record<string, unknown>, field: string, where = ""): string {
  if (typeof object[field] === "string" && object[field] !== "") return object[field];
  throw new MalformedInput(`${where}${field} is missing or not a string`);
}

/** `path` made absolute with symbolic links resolved as far as it exists (the rest appended). */
export function canonical(path: string): string {
  let existing = resolve(path);
  for (const tail: string[] = []; ; existing = dirname(existing)) {
    try {
      return join(realpathSync.native(existing), ...tail);
    } catch {
      if (dirname(existing) === existing) return resolve(path);
      tail.unshift(basename(existing));
    }
  }
}

/** Every directory at or above `start` that holds a `.sprint/` directory, nearest first. */
export function sprintRoots(start: string, seen = new Map<string, boolean>()): string[] {
  const roots: string[] = [];
  for (let dir = start; ; dir = dirname(dir)) {
    if (!seen.has(dir)) seen.set(dir, isDir(join(dir, ".sprint")));
    if (seen.get(dir)) roots.push(dir);
    if (dirname(dir) === dir) return roots;
  }
}

/** Reads `oracle.protected_paths`; throws when the file is missing or cannot be trusted. */
export function readProtectedPaths(root: string): string[] {
  const file = join(root, ".sprint", "workflow.yaml");
  let paths: unknown;
  try {
    paths = Object(Object(parseYaml(readFileSync(file, "utf8"))).oracle).protected_paths;
  } catch (err) {
    throw new MalformedInput(`cannot read ${file}: ${(err as Error).message.split("\n")[0]}`);
  }
  const ok = Array.isArray(paths) && paths.every((p) => typeof p === "string" && p.trim() !== "");
  if (ok) return paths as string[];
  throw new MalformedInput(`${file}: oracle.protected_paths must be a list of path patterns`);
}

/** Stories in progress in a project; throws when a story file cannot be read. */
function activeStories(root: string): string[] {
  const { problems, stories } = loadProject(root);
  const bad = problems.find((p) => /^\.sprint\/stories/i.test(posix(relative(root, p.file))));
  if (bad) throw new MalformedInput(`cannot tell which stories are in progress: ${bad.file}`);
  return stories.filter((s) => s.status === "in_progress").map((s) => s.id);
}

/** Protected prefixes named anywhere in the text, also relative to a directory the call enters. */
function textHit(root: string, { raw, dirs }: Text, pattern: string): string | undefined {
  const text = raw.replace(/\\/g, "/").toLowerCase();
  // Encodings that hide a name (`$'\x74ests'`, `[[:alpha:]]`) count as naming every rule.
  if (text.includes("$'") || text.includes("[[:")) return "(encoded name)";
  const prefix = staticPrefix(normalizePattern(pattern)).join("/").toLowerCase();
  const rels = dirs.filter((d) => within(root, d)).map((d) => `${posix(relative(root, d))}/`);
  const shorter = rels.filter((r) => prefix.startsWith(r)).map((r) => prefix.slice(r.length));
  // A whole path only: `tests/acceptance-old` does not name `tests/acceptance`.
  const quote = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = (n: string) => new RegExp(`${quote(n)}($|[^a-z0-9_.-])`).test(text);
  return prefix === "" ? undefined : [prefix, ...shorter].find((n) => n !== "" && named(n));
}

/** The oracle denial for one project root, if any; throws when the root cannot be read safely. */
function decideForRoot(root: string, targets: Target[], text?: Text): string | undefined {
  const hits: [string, string, string][] = [];
  // A target that contains the root (`rm -rf ..`) reaches the root itself.
  const inside = targets.filter((t) => within(root, t.path) || (t.tree && within(t.path, root)));
  if (inside.length === 0 && text === undefined) return undefined;
  for (const pattern of readProtectedPaths(root)) {
    for (const t of inside) {
      const rel = within(root, t.path) ? posix(relative(root, t.path)) : "";
      if (mayAffect(rel, pattern, t.tree)) hits.push([rel || ".", t.via, pattern]);
    }
    const named = text && textHit(root, text, pattern);
    if (named) hits.push([named, NOT_STRICT, pattern]);
  }
  const [path, via] = hits[0] ?? [];
  const active = path === undefined ? [] : activeStories(root);
  if (active.length === 0) return undefined;
  const rules = [...new Set(hits.map((h) => `"${h[2]}"`))].join(", ");
  return `Sprintloop protects the test oracle while ${inProgress(active)}: ${path} (${via}) matches the protected path rule ${rules}. Locked acceptance tests and fixtures may not change during implementation; if one is wrong, stop and report it instead.`;
}
const inProgress = (ids: string[]) => `${ids.join(", ")} ${ids[1] ? "are" : "is"} in_progress`;

/** Whether Edit, MultiEdit or Write changes the parsed status of an existing story file. */
function changesStatus(tool: string, input: Record<string, unknown>, file: string): boolean {
  if (!/[\\/]\.sprint[\\/]stories[\\/][^\\/]+\.md$/i.test(file) || !existsSync(file)) return false;
  // A story whose front matter does not parse, before or after, counts as changed.
  const statusOf = (text: string) => JSON.stringify(Object(parseFrontMatter(text).data).status);
  const apply = (text: string, e: unknown) => {
    if (!isRecord(e) || typeof e.old_string !== "string" || e.old_string === "") return text;
    const [from, to] = [e.old_string, String(e.new_string)];
    return e.replace_all === true ? text.split(from).join(to) : text.replace(from, () => to);
  };
  try {
    const before = readFileSync(file, "utf8");
    const edits = tool === "MultiEdit" && Array.isArray(input.edits) ? input.edits : [input];
    const after = tool === "Write" ? String(input.content ?? "") : edits.reduce(apply, before);
    return tool === "NotebookEdit" || statusOf(before) !== statusOf(after);
  } catch {
    return true;
  }
}

/** Decides one PreToolUse call. Throws MalformedInput when it cannot decide safely. */
export function decide(input: unknown, env: NodeJS.ProcessEnv = process.env): Decision {
  if (!isRecord(input)) throw new MalformedInput("hook input is not a JSON object");
  const tool = requireString(input, "tool_name");
  const toolInput = input.tool_input;
  if (!isRecord(toolInput)) throw new MalformedInput("tool_input is missing or not an object");
  if (NON_WRITING.test(tool)) return { decision: "allow" };
  startDeadline();
  const cwd = canonical(input.cwd === undefined ? process.cwd() : requireString(input, "cwd"));
  const anchor = env.CLAUDE_PROJECT_DIR ? canonical(env.CLAUDE_PROJECT_DIR) : cwd;
  const home = env.HOME || homedir();
  try {
    const reason = decideCall(tool, toolInput, cwd, anchor, home);
    return reason === undefined ? { decision: "allow" } : { decision: "deny", reason };
  } catch (err) {
    // Over budget: allowed only when no project the call can reach has a story in progress. A
    // command that changes directory can reach any project, so it stays denied.
    const moves = /(^|[^\w.-])(cd|pushd)\b|(^|\s)(-C|--chdir|--directory|--git-dir|--work-tree)/;
    if (!(err instanceof BudgetExceeded) || moves.test(String(toolInput.command))) throw err;
    startDeadline();
    const starts = new Set([cwd, anchor]);
    for (const word of JSON.stringify(toolInput).split(/[\s"'`;&|()<>=,]+|\\[nt"\\]/)) {
      const prefix = (word.split(/[*?[{$]/, 1)[0] as string).replace(/^~(?=\/|$)/, home);
      if (/[/.]/.test(prefix)) starts.add(dirname(resolve(cwd, `${prefix}x`)));
    }
    for (const root of new Set([...starts].flatMap((s) => sprintRoots(canonical(s))))) {
      checkDeadline();
      if (activeStories(root).length > 0) throw err;
    }
    return { decision: "allow" };
  }
}

/** Write targets of a Bash call and, unless it is strict read-only, every path it names. */
function bashTargets(command: string, cwd: string, home: string) {
  const spend = budget(1_000_000, "the command");
  const scripts: Script[] = [parse(command, cwd, home, spend)];
  const strict = scripts[0]?.commands.every(isStrict) === true;
  const read = new Set([command]);
  // Scripts inside scripts (`bash -c '...'`, here-documents, `$(...)`) are read three levels deep.
  for (let k = 0, depth = 0, level = 1; !strict && k < scripts.length; k++) {
    if (k === level) [depth, level] = [depth + 1, scripts.length];
    const s = scripts[k] as Script;
    for (const text of [...s.bodies, ...s.commands.flatMap((c) => c.operands)]) {
      if (!/[\s;]/.test(text) || read.size === read.add(text).size) continue;
      if (depth >= 3) throw new BudgetExceeded("the command nests scripts too deeply");
      try {
        scripts.push(parse(text, cwd, home, spend));
      } catch (err) {
        if (err instanceof BudgetExceeded) throw err; // a text that does not parse stays text
      }
    }
  }
  const dirs = [...new Set(scripts.flatMap((s) => s.dirs))];
  const targets: Target[] = [];
  const words: string[] = [];
  const add = (word: string | undefined, via: string, tree: boolean) => {
    if (word === undefined) return;
    words.push(word);
    // A wildcard or variable reaches everything in the directory before it.
    let w = word.replace(/^~(?=\/|$)/, home);
    const cut = w.search(/[*?[{$`]/);
    const slash = w.lastIndexOf("/", cut);
    if (cut !== -1) w = slash === -1 ? "." : w.slice(0, slash) || "/";
    for (const dir of dirs) {
      spend();
      targets.push({ path: resolve(dir, w), via, tree: tree || cut !== -1 });
    }
  };
  for (const c of scripts.flatMap((s) => s.commands)) {
    for (const r of c.writes) add(r, "written by a redirection", false);
    if (c.words[0] === "cp") {
      // Strict cp has no `-t`, `-l` or `-s`: its last operand is the destination.
      const files = c.words.filter((w, k) => k > 0 && !w.startsWith("-"));
      const dest = files.pop();
      add(
        dest,
        "written by cp",
        c.words.some((w) => /^(-[a-zA-Z]*[rRa]|--recursive)/.test(w)),
      );
      for (const src of files) add(`${dest}/${basename(src)}`, "written by cp", true);
    }
    for (const w of strict ? [] : c.operands) {
      add(w, NOT_STRICT, true);
      if (w.includes("=")) add(w.slice(w.indexOf("=") + 1), NOT_STRICT, true);
    }
  }
  return { targets, words, text: strict ? undefined : { raw: command, dirs } };
}

function decideCall(tool: string, input: Record<string, unknown>, ...dirs: string[]) {
  const [cwd, anchor, home] = dirs as [string, string, string];
  let targets: Target[];
  let text: Text | undefined;
  let state: string | undefined;
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
    const field = tool === "NotebookEdit" ? "notebook_path" : "file_path";
    const file = canonical(resolve(cwd, requireString(input, field, "tool_input.")));
    targets = [{ path: file, via: tool, tree: false }];
    // Inside `.git`, at a `.sprint/workflow.yaml`, creating a `.sprint/`, or changing a status.
    const sprint = /^.*?[\\/]\.sprint(?=[\\/]|$)/i.exec(file)?.[0];
    const marker = /[\\/]\.git([\\/]|$)|[\\/]\.sprint[\\/]workflow\.yaml$/i.test(file);
    if (marker || (sprint && !isDir(sprint)) || changesStatus(tool, input, file)) state = file;
  } else {
    let words: string[];
    if (tool === "Bash") {
      const command = requireString(input, "command", "tool_input.");
      ({ targets, text, words } = bashTargets(command, cwd, home));
    } else {
      // Any other tool (an MCP file server, PowerShell...): every word of its input counts.
      const raw = JSON.stringify(input);
      if (raw.length > 1_000_000) throw new BudgetExceeded("the tool input is too long");
      words = raw.split(/[\s"'`;&|()<>,=]+|\\[nt"\\]/).filter((w) => w !== "");
      targets = words.map((w) => ({ path: resolve(cwd, w), via: `${tool} names it`, tree: true }));
      text = { raw, dirs: [cwd] };
    }
    const named = words.find((w) => MARKER.test(w));
    const inText = text && /(^|[^a-z0-9_.-])\.(git|sprint)($|[^a-z0-9_.-])/i.test(text.raw);
    if (named !== undefined || inText) state = named ?? ".git or .sprint";
  }
  if (targets.length > 50_000) throw new BudgetExceeded("the call names too many paths");
  for (const t of targets) t.path = canonical(t.path);
  // Every project around the call gets a say. Only the session's own project (the nearest one of
  // CLAUDE_PROJECT_DIR, else of the cwd) may declare a project inside it a fixture.
  const seen = new Map<string, boolean>();
  const own = sprintRoots(anchor, seen)[0];
  const starts = new Set([cwd, anchor, ...(text?.dirs ?? []), ...targets.map((t) => t.path)]);
  const isFixture = (rel: string) => readProtectedPaths(own ?? "").some((p) => mayAffect(rel, p));
  const roots = [...new Set([...starts].flatMap((s) => sprintRoots(s, seen)))].filter((root) => {
    const rel = own === undefined ? "" : posix(relative(own, root));
    return rel === "" || rel.startsWith("..") || !isFixture(rel);
  });
  for (const root of roots) {
    const reason = decideForRoot(root, targets, text);
    if (reason !== undefined) return reason;
  }
  // The hook's own state, and the `.git` and `.sprint` markers that decide where projects are.
  const active = state === undefined ? [] : roots.flatMap(activeStories);
  if (active.length === 0) return undefined;
  return `Sprintloop's workflow state and project markers (.git, .sprint) cannot change by hand while ${inProgress(active)}: ${state} (${tool}). Story status changes go through \`spl move\`; if this is needed, stop and report it instead.`;
}
