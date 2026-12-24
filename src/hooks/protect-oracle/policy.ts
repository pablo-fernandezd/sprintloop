import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { parseFrontMatter } from "../../model/frontmatter.js";
import { loadProject } from "../../model/load.js";
import { ownedProject, quoted, shown, shownEnds } from "../owner.js";
import { BudgetExceeded, budget, checkDeadline, MalformedInput, startDeadline } from "./errors.js";
import { globToRegExp, mayAffect, normalizePattern, staticPrefix } from "./glob.js";
import { parse, unknown } from "./shell.js";
import { GLOB, isStrict } from "./strict.js";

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
const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const NOT_STRICT = "named by a command that is not strictly read-only";
/** A `.git` or `.sprint` name (a dot-name with a wildcard, like `.gi?`, counts). */
const MARKER = /(^|[\\/])(\.(git|sprint)|\.[^\\/]*[*?[{][^\\/]*)([\\/]|$)/i;

const wordsOf = (input: unknown) => JSON.stringify(input).split(/[\s"'`;&|()<>,=]+|\\[nt"\\]/);
/** The first character of a wildcard, a variable or a substitution in a word. */
const WILD = /[*?[{$`]/;
const TILDE = /^~(?=\/|$)/;
const UP = /(^|\/)\.\.(\/|$)/;
const posix = (p: string) => p.split(sep).join("/");
const within = (outer: string, inner: string) => !/^\.\.([\\/]|$)/.test(relative(outer, inner));
const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isRecord = (v: unknown): v is Record<string, unknown> => Object(v) === v;

function requireString(object: Record<string, unknown>, field: string, where = ""): string {
  if (typeof object[field] === "string" && object[field] !== "") return object[field];
  throw new MalformedInput(`${where}${field} is missing or not a string`);
}

/** The text of the link at `path`; undefined when there is none or it cannot be read. */
function linkText(path: Buffer): string | undefined {
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
    return readlinkSync(path, "latin1");
  } catch {
    return undefined;
  }
}

/**
 * `path` (from `dir`) made absolute one name at a time: links are followed before each `..`, one
 * whose target does not exist yet included. Names are read as bytes (`latin1`), so a link or a
 * folder whose name is not UTF-8 is followed too.
 */
export function canonical(path: string, dir = process.cwd()): string {
  const bytes = (text: string) => Buffer.from(text, "latin1");
  const from = Buffer.from(isAbsolute(path) ? path : `${dir}/${path}`).toString("latin1");
  const names = from.split("/").reverse();
  let [out, links] = ["/", 0];
  while (names.length > 0) {
    checkDeadline();
    const name = names.pop() as string;
    if (name === "..") out = dirname(out);
    if (name === ".." || name === "." || name === "") continue;
    const next = join(out, name);
    if (existsSync(bytes(next))) {
      out = realpathSync.native(bytes(next), "latin1");
      continue;
    }
    // A new name stays as written, and so does a link in a loop (40 links, as Linux counts).
    const link = links < 40 ? linkText(bytes(next)) : undefined;
    if (link === undefined) out = next;
    else {
      links++;
      if (link.startsWith("/")) out = "/";
      for (const n of link.split("/").reverse()) names.push(n);
    }
  }
  return bytes(out).toString();
}

/** Every directory at or above `start` that holds a `.sprint/` the user or root owns, nearest first. */
export function sprintRoots(start: string, seen = new Map<string, boolean>()): string[] {
  const roots: string[] = [];
  for (let dir = start; ; dir = dirname(dir)) {
    checkDeadline();
    if (!seen.has(dir)) seen.set(dir, ownedProject(dir));
    if (seen.get(dir)) roots.push(dir);
    if (dirname(dir) === dir) return roots;
  }
}

/** Directories below `dir` with an owned `.sprint/` (not in `.git` or `node_modules`; no links). */
function sprintRootsBelow(dir: string, spend: () => void, out: string[] = []): string[] {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === ".git" || e.name === "node_modules") continue;
      spend();
      if (e.name === ".sprint") {
        if (ownedProject(dir)) out.push(dir);
      } else sprintRootsBelow(join(dir, e.name), spend, out);
    }
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err; // an unreadable directory holds no project
  }
  return out;
}

/** Reads `oracle.protected_paths`; throws when the file is missing or cannot be trusted. */
export function readProtectedPaths(root: string): string[] {
  const file = join(root, ".sprint", "workflow.yaml");
  let paths: unknown;
  try {
    paths = Object(
      Object(parseYaml(readFileSync(file, "utf8"), { logLevel: "error" })).oracle,
    ).protected_paths;
  } catch (err) {
    const why = shown((err as Error).message.split("\n")[0] ?? "");
    throw new MalformedInput(`cannot read ${shown(file)}: ${why}`);
  }
  const ok = Array.isArray(paths) && paths.every((p) => typeof p === "string" && p.trim() !== "");
  if (ok) return paths as string[];
  throw new MalformedInput(
    `${shown(file)}: oracle.protected_paths must be a list of path patterns`,
  );
}

/** Stories in progress in a project; throws when a story file cannot be read. */
export function activeStories(root: string): string[] {
  checkDeadline();
  const { problems, stories } = loadProject(root);
  checkDeadline(); // loading cannot stop early: one project is the overrun
  const bad = problems.find((p) => /^\.sprint\/stories/i.test(posix(relative(root, p.file))));
  if (bad)
    throw new MalformedInput(`cannot tell which stories are in progress: ${shown(bad.file)}`);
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

/** The most protected path patterns that one denial quotes. */
const RULES_MAX = 3;

/** The oracle denial for one project root, if any; throws when the root cannot be read safely. */
function decideForRoot(root: string, targets: Target[], text?: Text): string | undefined {
  const hits: [string, string, string][] = [];
  // A target that contains the root (`rm -rf ..`) reaches the root itself.
  const inside = targets.filter((t) => {
    checkDeadline();
    return within(root, t.path) || (t.tree && within(t.path, root));
  });
  if (inside.length === 0 && text === undefined) return undefined;
  for (const pattern of readProtectedPaths(root)) {
    for (const t of inside) {
      checkDeadline();
      const rel = within(root, t.path) ? posix(relative(root, t.path)) : "";
      if (mayAffect(rel, pattern, t.tree)) hits.push([rel || ".", t.via, pattern]);
    }
    const named = text && textHit(root, text, pattern);
    if (named) hits.push([named, NOT_STRICT, pattern]);
  }
  const [path, via] = hits[0] ?? [];
  const active = path === undefined ? [] : activeStories(root);
  if (active.length === 0) return undefined;
  // The patterns are the project's text: a few of them, none of which can end its own quotes, and
  // the folder that they come from (S-091).
  const all = [...new Set(hits.map((h) => quoted(shown(h[2]))))];
  const more = all.length > RULES_MAX ? ` and ${all.length - RULES_MAX} more` : "";
  const rules = `${all.slice(0, RULES_MAX).join(", ")}${more} of the project at ${shownEnds(root)}`;
  return `Sprintloop protects the test oracle while ${inProgress(active)}: ${shown(path ?? "")} (${shown(via ?? "")}) matches the protected path rule ${rules}. Locked acceptance tests and fixtures may not change during implementation; if one is wrong, stop and report it instead.`;
}
const inProgress = (ids: string[]) =>
  `${ids.map(shown).join(", ")} ${ids[1] ? "are" : "is"} in_progress`;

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
    // Over budget: denied if a project around the cwd, the anchor or a word, or below it, is busy.
    if (!(err instanceof BudgetExceeded)) throw err;
    startDeadline();
    const at = (w: string) => {
      const path = w.replace(/[*?[{$].*/s, "").replace(TILDE, home);
      try {
        return canonical(path, cwd);
      } catch (e) {
        if (e instanceof BudgetExceeded) throw e;
        return resolve(cwd, path); // `/dev/stdout` on a pipe
      }
    };
    const starts = [...new Set([...new Set(wordsOf(toolInput))].map(at))];
    if (projects(cwd, anchor, starts, true).some((r) => activeStories(r).length > 0)) throw err;
    return { decision: "allow" };
  }
}

/** Projects at or above the starts and, with `below`, under the anchor; less the own fixtures. */
export function projects(cwd: string, anchor: string, starts: string[], below: boolean): string[] {
  const seen = new Map<string, boolean>();
  // Only the session's own project (the nearest one of the anchor) may declare fixtures.
  const own = sprintRoots(anchor, seen)[0];
  const found = [cwd, anchor, ...starts].flatMap((s) => sprintRoots(s, seen));
  if (below) found.push(...sprintRootsBelow(anchor, budget(20_000, "the folders below")));
  const rel = (root: string) => (own === undefined ? "" : posix(relative(own, root)));
  const isFixture = (r: string) => readProtectedPaths(own ?? "").some((p) => mayAffect(r, p));
  return [...new Set(found)].filter(
    (root) => /^(\.\.(\/|$)|$)/.test(rel(root)) || !isFixture(rel(root)),
  );
}

/** Whether `path` lies under a protected path of a project at or above it. */
export function isProtected(path: string): boolean {
  return sprintRoots(path).some((root) => {
    const rel = posix(relative(root, path));
    return rel !== "" && readProtectedPaths(root).some((p) => mayAffect(rel, p));
  });
}

/**
 * The names that stand for a `:(glob)` operand: `[*]`, `[?]` and `[[]` are those characters, and a
 * `?` is judged as itself and as another character. None for a bare `*`, another `[` or a `\`,
 * which the hook never prints.
 */
function globNames(operand: string): string[] {
  const text = operand.slice(GLOB.length);
  if (/[[\\*]/.test(text.replace(/\[[[*?]\]/g, ""))) return [];
  return ["?", "\ue000"].map((one) => text.replace(/\[([[*?])\]|\?/g, (_, c?: string) => c ?? one));
}

/** Git's own options that take the next word as their value. */
const GIT_VALUED =
  /^(-[cC]|--(git-dir|work-tree|namespace|super-prefix|config-env|attr-source|exec-path|shallow-file))$/;

/** Whether the git at word `at` runs `restore` or `clean`, or a subcommand that cannot be told: one
 * from an expansion, or any with an alias given on the command line. */
function mayRestore(words: string[], at: number): boolean {
  let k = at + 1;
  for (; words[k]?.startsWith("-"); k++) {
    checkDeadline();
    if (GIT_VALUED.test(words[k] as string)) k++;
    if (/^(--config-env=)?alias\./i.test(words[k] ?? "")) return true;
  }
  return /^(restore|clean)$|[$`*?[{]/.test(words[k] ?? "");
}

/**
 * What the words reach through a link, which `add` does not judge: each word and its parts
 * (`-ofile`, `a,b`), from the cwd and from every folder that a word names (`cd src`), and the links
 * that a wildcard matches in its folder. From a folder that the command enters, also a way back
 * (`../tests`).
 */
function linkedTargets(words: string[], cwd: string, home: string, tree: boolean): Target[] {
  const [folders, found] = [new Set([cwd]), new Map<string, boolean>()];
  const parts = new Set(words.flatMap((w) => [w, ...w.split(/^-[A-Za-z]|[=,:{}[\]]/)]));
  const tried = new Set<string>();
  // With `all`, everything below counts: a wildcard follows.
  const follow = (path: string, entered = false, all = tree) => {
    const key = `${all} ${path}`;
    if (tried.has(key)) return;
    tried.add(key);
    try {
      const real = canonical(path);
      if (real !== resolve(path) || (entered && UP.test(path)))
        for (const reached of [real, ownName(path)])
          found.set(reached, all || found.get(reached) === true);
      // `cd link/..` goes back to the link's own folder.
      for (const dir of [real, resolve(path)]) if (isDir(dir)) folders.add(canonical(dir));
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err; // else a pipe behind `/dev/stdout`: no file
    }
  };
  const links = new Map<string, string[]>();
  const linksOf = (dir: string) => links.get(dir) ?? links.set(dir, linksIn(dir)).get(dir) ?? [];
  const visit = (part: string) => {
    if (part === "") return;
    const word = part.replace(TILDE, home);
    const cut = word.search(WILD);
    const first = word.split("/", 1)[0] ?? "";
    for (const folder of isAbsolute(word) ? ["/"] : [...folders]) {
      checkDeadline();
      // A name that is not in the folder reaches no link.
      if (!WILD.test(first) && !present(`${folder}/${first}`)) continue;
      const before = cut === -1 ? word : word.slice(0, word.lastIndexOf("/", cut) + 1);
      if (before !== "") follow(`${folder}/${before}`, folder !== cwd);
      if (cut === -1) continue;
      // A `*` or a `?` reaches the links whose name it matches; any other wildcard, all of them.
      const [name = "", ...rest] = word.slice(word.lastIndexOf("/", cut) + 1).split("/");
      // One star for all: many of them take too long against a long name.
      const match = /[[{$`]/.test(name) ? /^/ : globToRegExp(name.replace(/\*.*\*/s, "*"));
      const after = rest.join("/");
      const next = after.search(WILD);
      const below = next === -1 ? after : after.slice(0, after.lastIndexOf("/", next) + 1);
      for (const link of linksOf(before === "" ? folder : canonical(before, folder))) {
        if (!match.test(basename(link))) continue;
        follow(link);
        if (after !== "") follow(`${link}/${below}`, false, tree || next !== -1);
      }
    }
  };
  // Again while new folders turn up: a name may stand before the folder that the command enters.
  for (let known = 0; known < folders.size; ) {
    known = folders.size;
    parts.forEach(visit);
  }
  return [...found].map(([path, all]) => ({ path, via: NOT_STRICT, tree: all }));
}

/** `path` with the links before its last name followed, and that name kept as written. */
const ownName = (path: string) => join(canonical(dirname(path)), basename(path));

/** Whether a name is there, a link that leads nowhere included. */
function present(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** The links in a folder; none when it cannot be read. */
function linksIn(dir: string): string[] {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    return entries.filter((e) => e.isSymbolicLink()).map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

/** Write targets of a shell command and, unless it is strict read-only, every word it holds. */
function bashTargets(command: string, cwd: string, home: string, backslash: boolean) {
  // `!(` and a here-document's text may only look like a pattern: then also read without patterns.
  const read = (patterns: boolean) => parse(command, budget(1_000_000, "the command"), patterns);
  const commands = [...read(true), ...(/[?*+@!](["']|\\\n)*\(/.test(command) ? read(false) : [])];
  const restores = commands.filter(
    (c) => c.words[0] === "git" && /^(restore|clean)$/.test(`${c.words[1]}`),
  );
  // A `cd` with a relative write is not strict, so the folder it enters is checked as a word.
  const moves = commands.some((c) => c.words[0] === "cd");
  const relativeWrite = (w: string) => !w.startsWith("/") || unknown(w);
  const writes = commands.some((c) => c.writes.some(relativeWrite) || c.words[0] === "cp");
  // `git restore` and `git clean` are strict only on paths under a protected path (S-047).
  // An operand with an unquoted `{}*?[]` (bash expands it) or a `..` segment is not strict.
  const operands = restores.map((c) => {
    const end = c.words.indexOf("--");
    const word = (w: string, k: number) => (end !== -1 && k + 2 > end) || !w.startsWith("-");
    return c.words.slice(2).flatMap((w, k) => (word(w, k) ? [c.glob?.[k + 2] ? "*" : w] : []));
  });
  // The last name is kept as written: git restores a link itself and never follows it.
  const lastKept = (p: string) => join(canonical(dirname(p), cwd), basename(p));
  const lockedPath = (p: string) => !UP.test(p) && isProtected(lastKept(resolve(cwd, p)));
  const locked = (w: string) => {
    if (!w.startsWith(GLOB)) return w !== "*" && !unknown(w) && lockedPath(w.replace(TILDE, home));
    const names = globNames(w);
    return names.length > 0 && names.every(lockedPath);
  };
  const restoresLocked = operands.every((o) => o.length > 0 && o.every(locked));
  const strict =
    commands.every(isStrict) && !(moves && (writes || restores.length > 0)) && restoresLocked;
  const [targets, words]: [Target[], string[]] = [[], []];
  const add = (word: string | undefined, via: string, tree: boolean) => {
    // A name of `\` alone is no path separator to a POSIX shell, though `mayAffect` reads one.
    if (word === undefined || word === "") return;
    const link = () => linkText(Buffer.from(`${cwd}/${word}`));
    if (!backslash && /^\\+$/.test(word) && link() === undefined) return;
    words.push(word);
    // A wildcard or variable reaches all of the folder before it; a run-time path (`~+`), all.
    const w = unknown(word) ? "/*" : word.replace(TILDE, home);
    const p = isAbsolute(w) ? w : `${cwd}/${w}`;
    const wild = p.search(WILD);
    const cut = wild !== -1 && /\/\.\.(\/|$)/.test(p.slice(wild)) ? 0 : wild; // `t*/..`: all
    const path = cut === -1 ? p : p.slice(0, p.lastIndexOf("/", cut)) || "/";
    targets.push({ path, via, tree: tree || cut !== -1 });
  };
  for (const c of commands) {
    for (const r of c.writes) add(r, "written by a redirection", false);
    if (c.words[0] === "cp") {
      // Strict cp has no `-t`, `-l` or `-s`: its last operand is the destination.
      const files = c.words.filter((w, k) => k > 0 && !w.startsWith("-"));
      const dest = files.pop();
      const recursive = c.words.some((w) => /^(-[a-zA-Z]*[rRa]|--recursive)/.test(w));
      add(dest, "written by cp", recursive);
      for (const src of files) add(`${dest}/${basename(src)}`, "written by cp", true);
    }
  }
  // Any other pathspec magic of a restore or clean, however git is started, may reach every file (S-077).
  for (const { words: w } of strict ? [] : commands) {
    const magic = w.find((x) => x.startsWith(":"));
    if (magic && w.some((x, k) => /(^|\/)git$/.test(x) && mayRestore(w, k)))
      targets.push({ path: "/", via: `reached by git pathspec magic: ${magic}`, tree: true });
  }
  // Not strict: every word, as written (`bash -c "..."`) and as the shell reads it (`.s''print`),
  // and the part after an `=` (`--out=x`, `D=x`), from the cwd.
  const flat = command.replace(/(?<!\\)((?:\\\\)*)\\\n/g, "$1"); // bash joins a `\`+newline it does not escape
  // A program then joins a `\`, or a run of them, and a line break of its own (CR, CRLF, U+2028 and
  // U+2029 too): read with that join alone, and with every `\` and break of a run gone.
  const once = flat.replace(/(?<!\\)\\+(\r\n|[\r\n\u2028\u2029])/g, "");
  const all = command.replace(/(?<!\\)\\[\\\r\n\u2028\u2029]*[\r\n\u2028\u2029]/g, "");
  const joined = [...new Set([flat, once, all])].join("\n");
  const raw = joined.split(/[\s"'`;&|()<>]+/);
  const named = strict ? [] : [...raw, ...commands.flatMap((c) => [...c.words, ...c.writes])];
  for (const w of named) {
    checkDeadline();
    if (w.includes("=")) add(w.slice(w.indexOf("=") + 1), NOT_STRICT, true);
    add(w, NOT_STRICT, true);
  }
  targets.push(...linkedTargets(strict ? [...words] : named, cwd, home, !strict));
  // A quoted `\`+newline reaches a program as written (`xargs -d '\n'`): the text check reads it too.
  return {
    targets,
    words,
    text: strict ? undefined : { raw: `${command}\n${joined}`, dirs: [cwd] },
  };
}

function decideCall(tool: string, input: Record<string, unknown>, ...dirs: string[]) {
  const [cwd, anchor, home] = dirs as [string, string, string];
  let [targets, text, state]: [Target[], Text?, string?] = [[]];
  let words: string[] = [];
  if (EDIT.test(tool)) {
    const field = tool === "NotebookEdit" ? "notebook_path" : "file_path";
    const file = canonical(requireString(input, field, "tool_input."), cwd);
    targets = [{ path: file, via: tool, tree: false }];
    // Inside `.git`, at a `.sprint/workflow.yaml`, creating a `.sprint/`, or changing a status.
    const sprint = /^.*?[\\/]\.sprint(?=[\\/]|$)/i.exec(file)?.[0];
    const marker = /[\\/]\.git([\\/]|$)|[\\/]\.sprint[\\/]workflow\.yaml$/i.test(file);
    if (marker || (sprint && !isDir(sprint)) || changesStatus(tool, input, file)) state = file;
  } else {
    if (tool === "Bash" || typeof input.command === "string") {
      // Bash, and any other tool that runs a shell command (Monitor, PowerShell, an MCP shell).
      const command = requireString(input, "command", "tool_input.");
      // `\` separates folders for PowerShell, and may for a shell tool that is not known here.
      const posixShell = /^(Bash|Monitor)$/.test(tool) && !/powershell|pwsh/i.test(command);
      const backslash = sep !== "/" || !posixShell;
      ({ targets, text, words } = bashTargets(command, cwd, home, backslash));
    } else {
      // Any other tool (an MCP file server...): every word of its input counts.
      words = wordsOf(input).filter((w) => w !== "");
      targets = words.map((w) => ({ path: resolve(cwd, w), via: `${tool} names it`, tree: true }));
      text = { raw: JSON.stringify(input), dirs: [cwd] };
    }
  }
  if (targets.length > 50_000) throw new BudgetExceeded("the call names too many paths");
  // A link's own name counts too, after the file it leads to: `rm` and `mv` act on the link.
  const isLink = (t: Target) => linkText(Buffer.from(t.path)) !== undefined;
  const named = targets.filter(isLink).map((t) => ({ ...t, path: ownName(t.path) }));
  for (const t of targets) t.path = canonical(t.path);
  targets.push(...named);
  if (!EDIT.test(tool)) {
    // The file reached comes first, so that the reason is the same whatever name led to it.
    // An option holds a name too (`-o.git/x`), as `linkedTargets` reads it.
    const bare = words.map((w) => w.replace(/^-[A-Za-z]+(?=\.(git|sprint)([\\/]|$))/i, ""));
    state = [...targets.map((t) => t.path), ...bare].find((w) => MARKER.test(w));
    if (text && /(^|[^\w.-])\.(git|sprint)($|[^\w.-])/i.test(text.raw)) state ??= ".git or .sprint";
  }
  // Projects below the anchor count when the call may reach a whole folder or a marker.
  const below = text !== undefined || state !== undefined || targets.some((t) => t.tree);
  const starts = [...(text?.dirs ?? []), ...targets.map((t) => t.path)];
  const roots = projects(cwd, anchor, starts, below);
  for (const root of roots) {
    const reason = decideForRoot(root, targets, text);
    if (reason !== undefined) return reason;
  }
  const active = state === undefined ? [] : roots.flatMap(activeStories);
  if (active.length === 0) return undefined;
  return `Sprintloop's workflow state and project markers (.git, .sprint) cannot change by hand while ${inProgress(active)}: ${shown(state ?? "")} (${shown(tool)}). Story status changes go through \`spl move\`; if this is needed, stop and report it instead.`;
}
