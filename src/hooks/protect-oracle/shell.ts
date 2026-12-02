// Best-effort reading of a Bash command: which paths could it write, move or delete?
// It understands quoting, command lists and pipes, redirections, `cd`, here-documents and
// here-strings (also as a script fed to a shell), brace expansion, `$(...)`, `bash -c`, `eval`
// and wrappers such as `sudo -u x`, `nice -n 5` or `timeout 5`. It cannot see what a program does by itself (`node -e`, a build tool).

import { isAbsolute, resolve } from "node:path";
import { expandBraces } from "./glob.js";

/** A path a command may change, resolved against the directory the command runs in. */
export interface WriteTarget {
  path: string;
  /** What the command does with it, for the denial message. */
  via: string;
}

interface SimpleCommand {
  words: string[];
  redirects: { op: string; target: string }[];
  /** Here-document bodies and here-strings: the command's standard input, when known. */
  stdin: string[];
}

interface Parsed {
  commands: SimpleCommand[];
  nested: string[]; // bodies of $(...) and backquotes
}

const SEPARATORS = new Set([";", "&&", "||", "|", "|&", "&", "\n", "(", ")"]);
const WRITE_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>"]);

/** Splits a command line into simple commands with their redirections. */
export function parse(command: string): Parsed {
  const list: SimpleCommand[] = [];
  const nested: string[] = [];
  let current: SimpleCommand = { words: [], redirects: [], stdin: [] };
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
    if (current.words.length > 0 || current.redirects.length > 0) list.push(current);
    current = { words: [], redirects: [], stdin: [] };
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
        } else if (command.startsWith("$(", i)) {
          const end = closingParen(command, i + 2);
          nested.push(command.slice(i + 2, end));
          word += command.slice(i, end + 1);
          i = end + 1;
        } else {
          word += command[i];
          i++;
        }
      }
      i++;
    } else if (two === "$(") {
      const end = closingParen(command, i + 2);
      nested.push(command.slice(i + 2, end));
      word += command.slice(i, end + 1);
      inWord = true;
      i = end + 1;
    } else if (c === "`") {
      const end = command.indexOf("`", i + 1);
      const stop = end === -1 ? n : end;
      nested.push(command.slice(i + 1, stop));
      word += command.slice(i, stop + 1);
      inWord = true;
      i = stop + 1;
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
      pendingRedirect = op === ">&" ? ">&" : op;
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
      .filter((r) => !(r.op === ">&" && /^(\d+|-)$/.test(r.target)))
      .map((r) => (r.op === ">&" ? { op: ">", target: r.target } : r));
  }
  return { commands: list, nested };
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
  sudo: ["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-R", "-T"],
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
/** git options before the subcommand that take a separate value. */
const GIT_VALUE_OPTIONS = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
// `ln` counts every operand: a link into a protected directory is a way to write through it.
const ALL_ARGS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "touch",
  "truncate",
  "mv",
  "tee",
  "ln",
]);
const LAST_ARG = new Set(["cp", "install", "rsync"]);
const GIT_WRITERS = new Set(["checkout", "restore", "rm", "mv"]);

const operands = (args: string[]) => args.filter((a) => !a.startsWith("-") || a === "-");
const basename = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** Paths that `command`, run in `cwd`, may write, move or delete. */
export function writeTargets(command: string, cwd: string, depth = 0): WriteTarget[] {
  if (depth > 5) return [];
  const { commands, nested } = parse(command);
  const targets: WriteTarget[] = [];
  let dir = cwd;
  const add = (path: string, via: string) => {
    if (path === "" || path.startsWith("$")) return;
    for (const p of expandBraces(path))
      targets.push({ path: isAbsolute(p) ? p : resolve(dir, p), via });
  };

  for (const cmd of commands) {
    for (const r of cmd.redirects)
      if (WRITE_REDIRECTS.has(r.op)) add(r.target, `${r.op} redirection`);

    const words = [...cmd.words];
    while (words[0] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    for (;;) {
      const wrapper = words[0] === undefined ? undefined : basename(words[0]);
      const valued = wrapper === undefined ? undefined : WRAPPERS[wrapper];
      if (wrapper === undefined || valued === undefined || !Object.hasOwn(WRAPPERS, wrapper)) break;
      words.shift();
      while (
        words[0] !== undefined &&
        (words[0].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]))
      ) {
        const option = words.shift() as string;
        if (option === "--") break;
        if (valued.includes(option)) words.shift();
      }
      if (WRAPPER_ARGUMENT.has(wrapper)) words.shift();
    }
    const name = words[0] === undefined ? "" : basename(words[0]);
    const args = words.slice(1);

    if (name === "cd" || name === "pushd") {
      const to = args[0];
      if (to !== undefined && to !== "-" && !to.startsWith("$") && !to.startsWith("~")) {
        dir = resolve(dir, to);
      }
    } else if (ALL_ARGS.has(name)) {
      for (const a of operands(args)) add(a, name);
    } else if (LAST_ARG.has(name)) {
      const ops = operands(args);
      const last = ops[ops.length - 1];
      if (last !== undefined && ops.length > 1) add(last, name);
      targetDirectory(args).forEach((d) => {
        add(d, name);
      });
    } else if (name === "sed" || name === "perl" || name === "ruby") {
      if (args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"))) {
        for (const a of operands(args)) add(a, `${name} in-place edit`);
      }
    } else if (name === "dd") {
      for (const a of args) if (a.startsWith("of=")) add(a.slice(3), "dd");
    } else if (name === "find") {
      if (args.includes("-delete")) {
        for (const a of args) {
          if (a.startsWith("-") || a === "(" || a === "!") break;
          add(a, "find -delete");
        }
      }
    } else if (name === "git") {
      const rest = args;
      while (rest[0]?.startsWith("-")) {
        const option = rest.shift() as string;
        const [flag, attached] = option.startsWith("--") ? option.split("=", 2) : [option];
        const value =
          GIT_VALUE_OPTIONS.has(flag as string) && attached === undefined ? rest.shift() : attached;
        if (value !== undefined && (flag === "-C" || flag === "--work-tree"))
          dir = resolve(dir, value);
      }
      const sub = rest.shift();
      if (sub !== undefined && GIT_WRITERS.has(sub)) {
        for (const a of operands(rest)) add(a, `git ${sub}`);
      }
    } else if (SHELLS.has(name)) {
      const flag = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      const script = flag === -1 ? undefined : args[flag + 1];
      if (script !== undefined) targets.push(...writeTargets(script, dir, depth + 1));
      // `bash <<EOF ... EOF` and `bash <<< "..."` run their standard input as a script.
      if (flag === -1)
        for (const body of cmd.stdin) targets.push(...writeTargets(body, dir, depth + 1));
    } else if (name === "eval") {
      targets.push(...writeTargets(args.join(" "), dir, depth + 1));
    }
  }
  for (const body of nested) targets.push(...writeTargets(body, cwd, depth + 1));
  return targets;
}

function targetDirectory(args: string[]): string[] {
  const dirs: string[] = [];
  args.forEach((a, i) => {
    if (a === "-t" && args[i + 1] !== undefined) dirs.push(args[i + 1] as string);
    else if (a.startsWith("--target-directory=")) dirs.push(a.slice("--target-directory=".length));
  });
  return dirs;
}
