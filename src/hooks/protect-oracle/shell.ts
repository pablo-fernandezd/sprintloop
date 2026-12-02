// Best-effort reading of a Bash command: which paths could it write, move or delete, and which
// paths does it name at all? It understands quoting (also `$'...'`), command lists and pipes,
// redirections, `cd`/`pushd`/`env -C`/`git -C`, shell keywords, here-documents and here-strings
// (also as a script fed to a shell), brace expansion, `$(...)` and backquotes, `bash -c`, `eval`,
// wrappers such as `sudo -u x`, `nice -n 5` or `timeout 5`, and `$PWD`, `$HOME`, `~` and
// `$CLAUDE_PROJECT_DIR`. Commands outside a small read-only allowlist that name a path are
// reported as "mentions", so the policy can deny them without modeling every program.
// It cannot see paths computed at run time or files a program rewrites without naming them.

import { isAbsolute, resolve } from "node:path";
import { Budget, BudgetExceeded } from "./errors.js";
import { expandBraces, hasGlob, type Reach } from "./glob.js";

/** A path a command may change (`tree`/`path`) or merely names (`mention`). */
export interface WriteTarget {
  path: string;
  /** What the command does with it, for the denial message. */
  via: string;
  reach: Reach | "mention";
  /** The call may change a story's `status:` line (always true for shell writes). */
  status?: boolean;
  /** A trailing part of a longer token (`a/x` gives `x`): checked against the oracle only. */
  partial?: boolean;
}

export interface ShellContext {
  home?: string | undefined;
  projectDir?: string | undefined;
}

interface SimpleCommand {
  words: string[];
  redirects: { op: string; target: string }[];
  /** Here-document bodies and here-strings: the command's standard input, when known. */
  stdin: string[];
  /** Bodies of `$(...)` and backquotes inside this command. */
  nested: string[];
}

/** Most nested shells (`bash -c`, `eval`, `$(...)`) inspected before the call is denied. */
export const MAX_DEPTH = 5;

const SEPARATORS = new Set([";", "&&", "||", "|", "|&", "&", "\n", "(", ")"]);
const WRITE_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>"]);

const newCommand = (): SimpleCommand => ({ words: [], redirects: [], stdin: [], nested: [] });

/** Splits a command line into simple commands with their redirections. */
export function parse(command: string): SimpleCommand[] {
  const list: SimpleCommand[] = [];
  let current = newCommand();
  let word = "";
  let inWord = false;
  let pendingRedirect: string | undefined;
  const heredocs: { cmd: SimpleCommand; delimiter: string }[] = [];

  const endWord = () => {
    if (!inWord) return;
    if (pendingRedirect !== undefined) {
      if (pendingRedirect === "<<" || pendingRedirect === "<<-") {
        heredocs.push({ cmd: current, delimiter: word });
      } else if (pendingRedirect === "<<<") current.stdin.push(word);
      else current.redirects.push({ op: pendingRedirect, target: word });
      pendingRedirect = undefined;
    } else {
      current.words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    const c = current;
    if (c.words.length + c.redirects.length + c.stdin.length + c.nested.length > 0) list.push(c);
    current = newCommand();
  };
  const substitution = (from: number): number => {
    const end = closingParen(command, from + 2);
    current.nested.push(command.slice(from + 2, end));
    word += command.slice(from, end + 1);
    return end + 1;
  };
  const backquote = (from: number): number => {
    const end = command.indexOf("`", from + 1);
    const stop = end === -1 ? command.length : end;
    current.nested.push(command.slice(from + 1, stop));
    word += command.slice(from, stop + 1);
    return stop + 1;
  };

  let i = 0;
  const n = command.length;
  while (i < n) {
    const c = command[i] as string;
    const two = command.slice(i, i + 2);
    const three = command.slice(i, i + 3);
    if (c === "\\" && i + 1 < n) {
      if (command[i + 1] !== "\n") word += command[i + 1];
      inWord = true;
      i += 2;
    } else if (two === "$'" || two === '$"') {
      i++; // ANSI-C and locale quoting: read as ordinary quotes
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? n : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop + 1;
    } else if (c === '"') {
      i++;
      inWord = true;
      while (i < n && command[i] !== '"') {
        if (command[i] === "\\" && i + 1 < n) {
          word += command[i + 1];
          i += 2;
        } else if (command.startsWith("$(", i)) i = substitution(i);
        else if (command[i] === "`") i = backquote(i);
        else {
          word += command[i];
          i++;
        }
      }
      i++;
    } else if (two === "$(") {
      inWord = true;
      i = substitution(i);
    } else if (c === "`") {
      inWord = true;
      i = backquote(i);
    } else if (c === "#" && !inWord) {
      while (i < n && command[i] !== "\n") i++;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "<" || c === ">" || two === "&>") {
      // A word made only of digits right before the operator is a file descriptor (2>).
      if (inWord && /^\d+$/.test(word)) {
        word = "";
        inWord = false;
      }
      endWord();
      const op = [three, two, c].find((o) =>
        ["&>>", "<<<", "<<-", ">>", ">|", "&>", "<<", ">&", "<&", ">", "<"].includes(o),
      ) as string;
      i += op.length;
      pendingRedirect = op;
    } else if (SEPARATORS.has(two) || SEPARATORS.has(c)) {
      const op = SEPARATORS.has(two) ? two : c;
      endCommand();
      i += op.length;
      if (c === "\n" && heredocs.length > 0) i = readHeredocs(command, i, heredocs.splice(0));
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  endCommand();
  // `>&2` and `2>&1` duplicate descriptors; `>& file` writes to a file.
  for (const cmd of list) {
    cmd.redirects = cmd.redirects
      .filter((r) => !((r.op === ">&" || r.op === "<&") && /^(\d+-?|-)$/.test(r.target)))
      .map((r) => (r.op === ">&" ? { op: ">", target: r.target } : r));
  }
  return list;
}

function closingParen(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return text.length;
}

/** Reads the here-document bodies that start at `from` into their commands' stdin. */
function readHeredocs(
  text: string,
  from: number,
  pending: { cmd: SimpleCommand; delimiter: string }[],
): number {
  let i = from;
  for (const { cmd, delimiter } of pending) {
    const lines: string[] = [];
    while (i < text.length) {
      const end = text.indexOf("\n", i);
      const line = text.slice(i, end === -1 ? text.length : end);
      i = end === -1 ? text.length : end + 1;
      if (line.trim() === delimiter) break;
      lines.push(line);
    }
    cmd.stdin.push(lines.join("\n"));
  }
  return i;
}

/** Commands that run another command, with their options that take a separate value. */
const WRAPPERS: Record<string, string[]> = {
  sudo: [
    ...["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-R", "-T"],
    ...["--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user"],
  ],
  doas: ["-u", "-C"],
  env: ["-u", "-C", "-S", "--unset", "--chdir", "--split-string"],
  command: [],
  builtin: [],
  nohup: [],
  time: ["-f", "-o", "--format", "--output"],
  exec: ["-a"],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"],
  stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  chronic: [],
  xargs: ["-n", "-I", "-i", "-d", "-L", "-l", "-P", "-s", "-E", "-e", "-a", "--max-args"],
};
/** Wrappers whose first operand is a value, not the command (`timeout 5 rm x`). */
const WRAPPER_ARGUMENT = new Set(["timeout"]);
/** Wrapper options that run the command in another directory. */
const chdirOption = (wrapper: string, flag: string) =>
  (wrapper === "env" && (flag === "-C" || flag === "--chdir")) ||
  (wrapper === "sudo" && (flag === "-D" || flag === "--chdir"));
const KEYWORDS = new Set(
  "if then else elif fi do done while until case esac ! { } function coproc select".split(" "),
);
/** git options before the subcommand that take a separate value. */
const GIT_VALUE_OPTIONS = new Set(
  "-c -C --git-dir --work-tree --namespace --config-env".split(" "),
);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
// `ln` counts every operand: a link to a protected file is a way to write through it.
const ALL_ARGS = new Set("rm rmdir unlink shred touch truncate mv tee ln".split(" "));
const LAST_ARG = new Set(["cp", "install", "rsync"]);
const GIT_WRITERS = new Set(["checkout", "restore", "rm", "mv"]);
/** git subcommands that leave work-tree files alone. */
const GIT_READERS = new Set(
  (
    "diff log show status blame ls-files grep rev-parse add commit fetch push branch tag " +
    "merge-base shortlog describe"
  ).split(" "),
);
/** Commands that only read the files they name. */
const READ_ONLY = new Set(
  (
    "cat head tail less more grep egrep fgrep rg ls wc diff cmp file stat du tree md5sum " +
    "sha1sum sha256sum basename dirname realpath readlink test [ [[ true pwd which jq vitest tsc " +
    "cd pushd popd echo printf"
  ).split(" "),
);
const FIND_WRITERS = new Set(
  "-exec -execdir -ok -okdir -delete -fprint -fprint0 -fprintf -fls".split(" "),
);
const TEST_SCRIPTS = new Set(["test", "check", "lint", "build"]);

const operands = (args: string[]) => args.filter((a) => !a.startsWith("-") || a === "-");
const basename = (word: string) => word.slice(word.lastIndexOf("/") + 1);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
export const inPlace = (args: string[]) =>
  args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"));
/** Whether a sed invocation may write a file itself (`w file` or `s/a/b/w file`), not stdout. */
export function sedWritesFile(args: string[]): boolean {
  const scripts: string[] = [];
  let explicit = false;
  args.forEach((a, i) => {
    if (a === "-e" || a === "--expression") {
      explicit = true;
      scripts.push(args[i + 1] ?? "");
    } else if (a.startsWith("--expression=")) {
      explicit = true;
      scripts.push(a.slice("--expression=".length));
    } else if (a === "-f" || a.startsWith("--file")) scripts.push("w unknown-script");
  });
  if (!explicit) scripts.push(operands(args)[0] ?? "");
  // `w file`, `1w file`, `$w`, `/re/W file`, `s/a/b/gw file`, and `e cmd` (runs a command).
  return scripts.some(
    (script) =>
      /(^|[^A-Za-z])[wW]\s+[^\s;}]/.test(script) ||
      /\/[gpiImMe0-9]*[wW]\s+\S/.test(script) ||
      /(^|[^A-Za-z])e(\s|$|;)/.test(script) ||
      /\/[gpiImMw0-9]*e/.test(script),
  );
}

/** The value of `--name=value`, `--name value` or `-n value` options in `args`. */
function optionValues(args: string[], names: string[]): string[] {
  const values: string[] = [];
  args.forEach((a, i) => {
    for (const name of names) {
      if (a === name && args[i + 1] !== undefined) values.push(args[i + 1] as string);
      else if (name.startsWith("--") && a.startsWith(`${name}=`))
        values.push(a.slice(name.length + 1));
      else if (name.startsWith("--") && a.startsWith(`${name}.`) && a.includes("=")) {
        values.push(a.slice(a.indexOf("=") + 1)); // vitest --outputFile.json=x
      }
    }
  });
  return values;
}

/** The program behind `npx x`, `npm test`, `npm run check` (which run vitest and tsc here). */
function runnerOf(name: string, args: string[]): string | undefined {
  if (name === "vitest" || name === "tsc") return name;
  const [first, second] = operands(args);
  if (name === "npx") return first;
  if (name === "npm" && (first === "test" || first === "t" || first === "run")) {
    return first === "run" && second === "build" ? "tsc" : "vitest";
  }
  return undefined;
}

/**
 * Files an otherwise read-only command writes through its options, and whether an option makes
 * it unsafe altogether (`rg --pre` runs a program on every file it reads).
 */
function optionWrites(name: string, args: string[]): { word: string; reach: Reach }[] {
  const writes: { word: string; reach: Reach }[] = [];
  const runner = runnerOf(name, args);
  if (name === "git") {
    for (const v of optionValues(args, ["--output"])) writes.push({ word: v, reach: "path" });
  }
  if (runner === "vitest") {
    if (
      args.some((a) => a === "-u" || a.startsWith("--update") || /^-[a-zA-Z]*u[a-zA-Z]*$/.test(a))
    ) {
      // Snapshot updates rewrite files below the directory the tests run from.
      writes.push({ word: ".", reach: "tree" });
    }
    for (const v of optionValues(args, ["--outputFile"])) writes.push({ word: v, reach: "path" });
  }
  if (runner === "tsc") {
    for (const v of optionValues(args, ["--outFile", "--outDir", "--declarationDir"])) {
      writes.push({ word: v, reach: "tree" });
    }
  }
  if (name === "tree") {
    for (const v of optionValues(args, ["-o"])) writes.push({ word: v, reach: "path" });
  }
  return writes;
}

function gitSubcommand(rest: string[]): {
  sub: string | undefined;
  dirs: string[];
  rest: string[];
} {
  const dirs: string[] = [];
  while (rest[0]?.startsWith("-")) {
    const option = rest.shift() as string;
    const [flag, attached] = option.startsWith("--") ? option.split("=", 2) : [option];
    const value =
      GIT_VALUE_OPTIONS.has(flag as string) && attached === undefined ? rest.shift() : attached;
    if (value !== undefined && (flag === "-C" || flag === "--work-tree")) dirs.push(value);
  }
  return { sub: rest.shift(), dirs, rest };
}

/**
 * Whether a command only reads the paths it names, apart from the targets modeled for it
 * (`cp` reads its sources, `rm` and `mv` have all their operands modeled as targets).
 */
function readsOnly(name: string, args: string[]): boolean {
  if (name === "rg" && args.some((a) => a === "--pre" || a.startsWith("--pre="))) return false;
  if (READ_ONLY.has(name) || LAST_ARG.has(name) || ALL_ARGS.has(name) || name === "dd") {
    return true;
  }
  if (name === "sed") return !sedWritesFile(args);
  if (name === "gh") {
    const [area, action] = operands(args);
    if (area === "api") {
      // Only GET requests: no other method and no fields or input body.
      const method = optionValues(args, ["-X", "--method"]);
      const body = args.some(
        (a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a) || /^-[fF]./.test(a),
      );
      return method.every((m) => m.toUpperCase() === "GET") && !body;
    }
    return (area === "pr" || area === "issue") && action !== "checkout";
  }
  if (name === "find") return !args.some((a) => FIND_WRITERS.has(a));
  if (name === "git") {
    const { sub } = gitSubcommand([...args]);
    return sub !== undefined && (GIT_READERS.has(sub) || GIT_WRITERS.has(sub));
  }
  if (name === "npm") {
    const [first, second] = operands(args);
    return first === "test" || first === "t" || (first === "run" && TEST_SCRIPTS.has(second ?? ""));
  }
  if (name === "npx") {
    const tool = operands(args)[0];
    return tool === "vitest" || tool === "tsc";
  }
  return false;
}

/** Splits text into the path-like tokens it contains (for programs that may do anything). */
export function pathTokens(text: string): string[] {
  return text.split(/[\s'"`=:;()<>|&\\]+/).filter((t) => t !== "" && !t.startsWith("-"));
}

/** Paths that `command`, run in `cwd`, may write, move or delete, or names (mentions). */
export function writeTargets(
  command: string,
  cwd: string,
  context: ShellContext = {},
  depth = 0,
  budget = new Budget(20_000, "the command"),
): WriteTarget[] {
  if (depth > MAX_DEPTH) {
    throw new BudgetExceeded(`the command nests more than ${MAX_DEPTH} shells or substitutions`);
  }
  const targets: WriteTarget[] = [];
  const texts: { base: string; text: string }[] = [];
  let pipeConsumer = false;
  let dir = cwd;
  const mention = (base: string, text: string, via: string) => {
    for (const token of pathTokens(text)) {
      // `a/tests/acceptance/x` in a patch also names `tests/acceptance/x`.
      const parts = token.split("/");
      const last = isAbsolute(token) ? 1 : parts.length;
      for (let k = 0; k < last; k++) {
        add(base, parts.slice(k).join("/"), via, "mention", true, k > 0);
      }
    }
  };

  const expand = (word: string, base: string): string => {
    let w = word.replace(
      /\$\{(PWD|HOME|CLAUDE_PROJECT_DIR)\}|\$(PWD|HOME|CLAUDE_PROJECT_DIR)(?![A-Za-z0-9_])/g,
      (whole, a: string | undefined, b: string | undefined) => {
        const name = a ?? b;
        const value = name === "PWD" ? base : name === "HOME" ? context.home : context.projectDir;
        return value ?? whole;
      },
    );
    if (context.home !== undefined && (w === "~" || w.startsWith("~/"))) {
      w = context.home + w.slice(1);
    }
    return w;
  };
  const resolveIn = (base: string, path: string) => (isAbsolute(path) ? path : resolve(base, path));
  const add = (
    base: string,
    word: string,
    via: string,
    reach: WriteTarget["reach"],
    status: boolean,
    partial = false,
  ) => {
    let path = expand(word, base);
    // An unknown variable: check the rest relative to the directory, the likeliest meaning.
    if (path.startsWith("$")) path = path.replace(/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\/?/, "");
    if (path === "" || path.includes("$")) return;
    for (const p of expandBraces(path)) {
      budget.spend();
      targets.push({ path: resolveIn(base, p), via, reach, status, ...(partial && { partial }) });
    }
  };

  for (const cmd of parse(command)) {
    budget.spend();
    for (const body of cmd.nested) {
      targets.push(...writeTargets(body, dir, context, depth + 1, budget));
    }
    let words = [...cmd.words];
    let base = dir;
    let viaXargs = false;

    // Shell keywords, assignments and wrappers in front of the command name.
    for (;;) {
      const first = words[0];
      if (first === undefined) break;
      if (KEYWORDS.has(first) || ASSIGNMENT.test(first)) {
        words = words.slice(1);
        continue;
      }
      const wrapper = basename(first);
      if (!Object.hasOwn(WRAPPERS, wrapper)) break;
      const valued = WRAPPERS[wrapper] as string[];
      if (wrapper === "xargs") viaXargs = true;
      words = words.slice(1);
      while (words[0] !== undefined && (words[0].startsWith("-") || ASSIGNMENT.test(words[0]))) {
        const option = words.shift() as string;
        if (option === "--") break;
        const [flag, attached] = option.startsWith("--") ? option.split("=", 2) : [option];
        let value = attached;
        if (valued.includes(flag as string) && attached === undefined) value = words.shift();
        if (value !== undefined && chdirOption(wrapper, flag as string)) {
          base = resolveIn(base, expand(value, base));
        }
      }
      if (WRAPPER_ARGUMENT.has(wrapper)) words.shift();
    }
    const name = words[0] === undefined ? "" : basename(words[0]);
    const args = words.slice(1);
    const text = [...cmd.words, ...cmd.redirects.map((r) => r.target), ...cmd.stdin].join(" ");
    // xargs and a shell reading its script from a pipe act on paths named elsewhere in the call.
    if (viaXargs && !(READ_ONLY.has(name) && !ALL_ARGS.has(name))) pipeConsumer = true;
    // A shell write to a story file may change its status: only `spl move` and edits may.
    const status = true;
    texts.push({ base, text });

    for (const r of cmd.redirects) {
      if (WRITE_REDIRECTS.has(r.op)) add(base, r.target, `${r.op} redirection`, "path", status);
    }

    if (name === "cd" || name === "pushd") {
      const to = operands(args)[0];
      if (to !== undefined && to !== "-") dir = resolveIn(dir, expand(to, dir));
    } else if (ALL_ARGS.has(name)) {
      for (const a of operands(args)) add(base, a, name, "tree", status);
    } else if (LAST_ARG.has(name)) {
      const ops = operands(args);
      const last = ops[ops.length - 1];
      // Links (`cp -l`, `-s`) write through to their sources; `--parents` recreates the source
      // path below the destination.
      const links = args.some(
        (x) =>
          (/^-[abdfHiLlnPpRrsuvx]+$/.test(x) && /[ls]/.test(x)) ||
          /^--(link|symbolic-link)$/.test(x),
      );
      const parents = args.includes("--parents");
      if (links) for (const o of ops) add(base, o, `${name} linking`, "tree", status);
      const reach = parents ? "tree" : "path";
      if (last !== undefined && ops.length > 1) {
        add(base, last, name, reach, status);
        // When the destination is a directory, each source lands at DEST/basename(SRC).
        for (const src of ops.slice(0, -1))
          add(base, `${last}/${basename(src)}`, name, "path", status);
      }
      for (const d of targetDirectory(args)) add(base, d, name, reach, status);
    } else if (name === "sed" || name === "perl" || name === "ruby") {
      if (inPlace(args)) {
        for (const a of operands(args)) add(base, a, `${name} in-place edit`, "path", status);
      }
    } else if (name === "dd") {
      for (const a of args) if (a.startsWith("of=")) add(base, a.slice(3), "dd", "path", status);
    } else if (name === "find") {
      if (args.some((a) => FIND_WRITERS.has(a))) {
        for (const a of args) {
          if (a.startsWith("-") || a === "(" || a === "!") break;
          add(base, a, "find with -exec or -delete", "tree", status);
        }
      }
    } else if (name === "git") {
      const { sub, dirs, rest } = gitSubcommand([...args]);
      for (const d of dirs) base = resolveIn(base, expand(d, base));
      const magic = (a: string) => a.startsWith(":") || hasGlob(a);
      if (
        (sub === "reset" || sub === "stash") &&
        rest.some((a) => magic(a) || a.startsWith("--pathspec-from-file"))
      ) {
        add(base, ".", `git ${sub} with a pathspec pattern`, "tree", status);
      }
      if (sub !== undefined && GIT_WRITERS.has(sub)) {
        for (const a of operands(rest)) {
          // Pathspec magic (`:(glob)`, `:/`) and git wildcards (`*` crosses `/`) may match anything.
          const any = a.startsWith(":") || hasGlob(a);
          add(base, any ? "." : a, `git ${sub}`, "tree", status);
        }
      }
    } else if (SHELLS.has(name)) {
      const flag = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      if (flag !== -1) {
        const script = args.slice(flag + 1).find((a) => a !== "--");
        if (script !== undefined) {
          targets.push(...writeTargets(script, base, context, depth + 1, budget));
          continue;
        }
      } else if (cmd.stdin.length > 0 && operands(args).length === 0) {
        // `bash <<EOF ... EOF` and `bash <<< "..."` run their standard input as a script.
        for (const body of cmd.stdin) {
          targets.push(...writeTargets(body, base, context, depth + 1, budget));
        }
        continue;
      } else if (operands(args).length === 0) {
        pipeConsumer = true; // `... | bash`
      }
    } else if (name === "eval") {
      targets.push(...writeTargets(args.join(" "), base, context, depth + 1, budget));
      continue;
    }

    for (const w of optionWrites(name, args))
      add(base, w.word, `${name} output option`, w.reach, status);

    if (name === "" || !readsOnly(name, args)) {
      // Unknown or unsafe programs: every path they name, anywhere in their text, counts.
      mention(base, text, name === "" ? "command text" : `${name} names it`);
    }
  }
  if (pipeConsumer) {
    for (const { base, text } of texts) mention(base, text, "piped into xargs or a shell");
  }
  return targets;
}

function targetDirectory(args: string[]): string[] {
  const dirs: string[] = [];
  args.forEach((a, i) => {
    const next = args[i + 1];
    if ((a === "-t" || a === "--target-directory") && next !== undefined) dirs.push(next);
    else if (/^-t./.test(a)) dirs.push(a.slice(2));
    else if (a.startsWith("--target-directory=")) dirs.push(a.slice("--target-directory=".length));
  });
  return dirs;
}
