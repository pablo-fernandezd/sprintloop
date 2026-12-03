// Bash tokenizer: simple commands, the directories they may run in, texts that may run as scripts.
import { normalize, resolve } from "node:path";
import { MalformedInput, type Spend } from "./errors.js";

/** `words` unquoted; `operands`: the words but `cd` and `-C` directories; `writes`: redirection
 * targets; `dynamic`: `$`, backquotes, `<(...)`, `((` or `NAME=` in front (run-time words). */
export type Command = { words: string[]; operands: string[]; writes: string[]; dynamic: boolean };
/** `bodies`: here-documents, here-strings and substitutions; `dirs`: where commands may run. */
export type Script = { commands: Command[]; bodies: string[]; dirs: string[] };

const KEYWORDS = new Set("if then else elif fi do done while until ! { } time".split(" "));
const DIR_OPTION = /^(-C|--chdir|--directory|--git-dir|--work-tree)(=?)(.*)$/;
const isAssignment = (w: string) => /^[A-Za-z_]\w*\+?=/.test(w);
/** Paths that depend on run-time state: `~+`, `~-`, `~2`, `~user`, `/proc/...`, `/dev/fd/3`... */
export const unknown = (path: string) =>
  /^~(?!\/|$)/.test(path) || /^\/(proc|dev\/(fd|std(in|out|err)))(\/|$)/.test(normalize(path));
const fail = (what: string) => new MalformedInput(`the command has ${what}`);

export function parse(text: string, cwd: string, home: string, spend: Spend): Script {
  const script: Script = { commands: [], bodies: [], dirs: [cwd] };
  const heredocs: { delim: string; strip: boolean }[] = [];
  let cmd: Command = { words: [], operands: [], writes: [], dynamic: false };
  let [current, word, op, i] = [cwd, undefined as string | undefined, "", 0];
  const find = (s: string, from: number) => (text.indexOf(s, from) + 1 || text.length + 1) - 1;
  const append = (s: string) => {
    word = (word ?? "") + s;
  };
  // A `cd` folder as written and as bash names it; run-time or wildcard folders: non-strict.
  const addDir = (dir = "$") => {
    const d = dir.replace(/^~(?=\/|$)/, home);
    const raw = d.replace(/^(?!\/)/, () => `${current}/`);
    if (/[$`*?[{]/.test(d) || unknown(d)) cmd.dynamic = true;
    if (!/[$`]/.test(d) && !unknown(d)) script.dirs.push(raw, resolve(current, d)); // `cd t*` too
    return script.dirs.at(-1) as string;
  };
  const endWord = () => {
    if (word === undefined) return;
    if (op === "<<<") script.bodies.push(word);
    else if (op.startsWith("<<")) heredocs.push({ delim: word, strip: op === "<<-" });
    else if (op.includes(">") && !(op.endsWith("&") && /^(\d+|-)$/.test(word))) {
      cmd.writes.push(word);
    } else if (op === "" && (cmd.words.length > 0 || !KEYWORDS.has(word))) {
      if (isAssignment(word) && cmd.words.every(isAssignment)) cmd.dynamic = true;
      cmd.words.push(word);
    }
    [op, word] = ["", undefined];
  };
  const endCommand = () => {
    endWord();
    if (op !== "") throw fail(`a redirection (${op}) without a target`);
    const w = cmd.words;
    for (let k = 0; k < w.length; k++) {
      const m = DIR_OPTION.exec(w[k] as string);
      if (m === null) cmd.operands.push(w[k] as string);
      else addDir(m[2] || m[3] ? m[3] : w[++k]);
    }
    const name = w.findIndex((x) => !isAssignment(x));
    if (w[name] === "cd" || w[name] === "pushd") {
      const target = w.slice(name + 1).find((a) => !a.startsWith("-") || a === "-");
      if (target === "-") cmd.dynamic = true;
      else current = addDir(target ?? home);
      cmd.operands = w.slice(0, name);
    }
    if (w.length > 0 || cmd.writes.length > 0) script.commands.push(cmd);
    cmd = { words: [], operands: [], writes: [], dynamic: false };
  };
  /** Appends a `$(...)`, `<(...)`, `${...}`, `$'...'` or backquote at `k`; returns its end. */
  const substitution = (k: number): number => {
    cmd.dynamic = true;
    let end = k + (text.startsWith("$'", k) ? 2 : 1);
    if (text[k] === "`" || text.startsWith("$'", k)) {
      const quote = text[k] === "`" ? "`" : "'";
      while (end < text.length && text[end] !== quote) end += text[end] === "\\" ? 2 : 1;
      if (quote === "`") script.bodies.push(text.slice(k + 1, end));
    } else if (text[k + 1] === "{") end = find("}", k);
    else if (text[k + 1] === "(") {
      for (let depth = 0; end < text.length; end++) {
        const c = text[end];
        if (c === "'" || c === '"') end = find(c, end + 1);
        else if (c === "\\") end++;
        else if (c === "(") depth++;
        else if (c === ")" && --depth === 0) break;
      }
      script.bodies.push(text.slice(k + 2, end));
    } else end = k;
    if (end >= text.length) throw fail("an unterminated substitution");
    spend(end - k);
    append(text.slice(k, end + 1));
    return end;
  };
  for (; i < text.length; i++) {
    spend();
    const [c, next] = [text[i] as string, text[i + 1]];
    if (c === "\n") {
      endCommand();
      for (const h of heredocs.splice(0)) {
        const lines: string[] = [];
        for (let nl = i; nl !== -1 && i < text.length; ) {
          nl = text.indexOf("\n", i + 1);
          const line = text.slice(i + 1, nl === -1 ? text.length : nl);
          spend(line.length);
          i = nl === -1 ? text.length : nl;
          if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
          lines.push(line);
        }
        script.bodies.push(lines.join("\n"));
      }
    } else if (c === " " || c === "\t" || c === "\r") endWord();
    else if (c === "#" && word === undefined) i = find("\n", i) - 1;
    else if (c === "\\") append(text[++i] === "\n" ? "" : (text[i] ?? ""));
    else if (c === "'") {
      const end = find("'", i + 1);
      if (end === text.length) throw fail("an unterminated single quote");
      append(text.slice(i + 1, end));
      i = end;
    } else if (c === '"') {
      for (append(""), i++; text[i] !== '"'; i++) {
        if (i >= text.length) throw fail("an unterminated double quote");
        if (text[i] === "\\" && '"\\$`'.includes(text[i + 1] ?? "")) append(text[++i] as string);
        else if (text[i] === "$" || text[i] === "`") i = substitution(i);
        else append(text[i] as string);
      }
    } else if (c === "$" || c === "`" || ((c === "<" || c === ">") && next === "(")) {
      i = substitution(i);
    } else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (word !== undefined && /^\d+$/.test(word)) word = undefined;
      else endWord();
      if (op !== "") throw fail(`a redirection (${op}) without a target`);
      op = /^(&>>|&>|<<<|<<-|<<|<>|<&|>>|>&|>\||>|<)/.exec(text.slice(i, i + 3))?.[1] ?? c;
      i += op.length - 1;
    } else if (";&|()".includes(c)) {
      endCommand();
      if ((c === next && c !== ")") || (c === "|" && next === "&")) i++;
      cmd.dynamic = c === "(" && next === "("; // `((`: arithmetic, where `<<` is no here-document
    } else append(c);
  }
  endCommand();
  return { ...script, dirs: [...new Set(script.dirs)] };
}
