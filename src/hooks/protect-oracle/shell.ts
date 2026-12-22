// Bash tokenizer for the strict read-only check: simple commands, their words and write targets.
import { normalize } from "node:path";
import type { Spend } from "./errors.js";

/** `words` unquoted; `glob[k]`: word k holds an unquoted `{}*?[]`; `writes`: redirection targets;
 * `dynamic`: `$`, backquotes, `<(...)`, `((` or `NAME=` in front (run-time words: not strict). */
export type Command = { words: string[]; writes: string[]; dynamic: boolean; glob?: boolean[] };

const KEYWORDS = new Set("if then else elif fi do done while until ! { } time".split(" "));
const isAssignment = (w: string) => /^[A-Za-z_]\w*\+?=/.test(w);
/** Paths that depend on run-time state: `~+`, `~-`, `~2`, `~user`, `/proc/...`, `/dev/fd/3`... */
export const unknown = (path: string) =>
  /^~(?!\/|$)/.test(path) || /^\/(proc|dev\/(fd|std(in|out|err)))(\/|$)/.test(normalize(path));
/** Splits a command into simple commands (`;`, `&`, `|`, `(`, `)`, newlines). It does not nest:
 * a here-document's lines and a substitution's commands are read as commands of their own, and
 * text it cannot read (an unterminated quote, a redirection without a target) is not strict. */
export function parse(text: string, spend: Spend, patterns = true): Command[] {
  const commands: Command[] = [];
  let cmd: Command = { words: [], writes: [], dynamic: false };
  let [word, op, wild] = [undefined as string | undefined, "", false];
  let pattern = 0; // open parentheses of an `extglob` pattern (`@(a|b)`), where `#` is no comment
  const append = (s: string) => {
    word = (word ?? "") + s;
  };
  const endWord = () => {
    if (word === undefined) return;
    if (op.includes(">") && !(op.endsWith("&") && /^(\d+|-)$/.test(word))) cmd.writes.push(word);
    else if (op === "" && (cmd.words.length > 0 || !KEYWORDS.has(word))) {
      if (isAssignment(word) && cmd.words.every(isAssignment)) cmd.dynamic = true;
      cmd.words.push(word);
      cmd.glob = cmd.glob ?? [];
      cmd.glob.push(wild);
    }
    [op, word, wild] = ["", undefined, false];
  };
  const endCommand = () => {
    endWord();
    if (op !== "") cmd.dynamic = true;
    if (cmd.words.length > 0 || cmd.writes.length > 0 || cmd.dynamic) commands.push(cmd);
    cmd = { words: [], writes: [], dynamic: false };
  };
  for (let i = 0; i < text.length; i++) {
    spend();
    const [c, next] = [text[i] as string, text[i + 1]];
    if (c === " " || c === "\t") endWord();
    else if (c === "#" && word === undefined && pattern === 0)
      i = (text.indexOf("\n", i) + 1 || text.length + 1) - 2;
    else if (c === "\\") {
      if (text[++i] !== "\n") append(text[i] ?? ""); // `\`+newline joins lines: no word starts
    } else if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      const body = text.slice(i + 1, end === -1 ? text.length : end);
      // `"$x"`, `"\$"` and an unterminated quote are not strict (`$'\x74'`: by its `$`).
      if (end === -1 || (c === '"' && /[$`\\]/.test(body))) cmd.dynamic = true;
      append(body);
      i = end === -1 ? text.length : end;
    } else if (c === "$" || c === "`" || ((c === "<" || c === ">") && next === "(")) {
      cmd.dynamic = true;
      append(c);
    } else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (word !== undefined && /^\d+$/.test(word)) word = undefined;
      else endWord();
      if (op !== "") cmd.dynamic = true;
      op = /^(&>>|&>|<<<|<<-|<<|<>|<&|>>|>&|>\||>|<)/.exec(text.slice(i, i + 3))?.[1] ?? c;
      i += op.length - 1;
      if (op === "<<" || op === "<<-") cmd.dynamic = true; // its body is no command: not strict
    } else if (";&|()\n".includes(c)) {
      const glued = c === "(" && word !== undefined; // `extglob`, an array or a function: not strict
      if (glued) cmd.dynamic = true;
      const opens = patterns && glued && /[?*+@!]$/.test(word ?? "");
      if (c === "(" && (pattern > 0 || opens)) pattern += next === "(" ? 2 : 1; // `((` is read at once
      endCommand();
      if (c === ")" && pattern > 0 && --pattern === 0) word = ""; // `@(a)#b` is one word
      let j = i + 1; // `(\`+newline`(` is `((` too
      while (text[j] === "\\" && text[j + 1] === "\n") j += 2;
      if ((c === next && c !== ")" && c !== "\n") || (c === "|" && next === "&")) i++;
      cmd.dynamic = c === "(" && text[j] === "("; // `((`: arithmetic, where `<<` is no here-document
    } else {
      wild ||= "{}*?[]".includes(c);
      append(c);
    }
  }
  endCommand();
  return commands;
}
