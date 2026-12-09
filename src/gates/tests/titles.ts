// S-046 AC5: the `it`/`test` titles that a locked test file writes as plain string literals, read
// from its text and never run, so that the judge can require them in the report. A small
// JavaScript scanner: strings, templates (with nested `${}`), comments and regular expression
// literals are skipped, so only calls in the code count.

const IDENT = /[\w$]/;
/** Modifiers that still run the test under its literal title. */
const RUNS = new Set(["only", "concurrent", "sequential", "fails"]);
/** Words after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);
const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
};

/** The value of a `'...'` or `"..."` literal at `i`, and the index after it. */
function stringAt(text: string, i: number): { value?: string | undefined; end: number } {
  const quote = text[i];
  let value: string | undefined = "";
  let j = i + 1;
  for (; j < text.length && text[j] !== quote; j++) {
    const c = text[j] as string;
    if (c === "\n") return { end: j }; // unterminated: not a title
    if (c !== "\\") {
      if (value !== undefined) value += c;
      continue;
    }
    const next = text[++j] ?? "";
    const hex = (from: number, to: number) => {
      const digits = text.slice(from, to);
      return /^[0-9a-fA-F]+$/.test(digits) ? Number.parseInt(digits, 16) : Number.NaN;
    };
    let code = Number.NaN;
    if (next === "x") {
      code = hex(j + 1, j + 3);
      j += 2;
    } else if (next === "u" && text[j + 1] === "{") {
      // Hex digits up to the `}`: an unclosed `\u{` never makes the search run past them.
      let end = j + 2;
      while (/[0-9a-fA-F]/.test(text[end] ?? "")) end++;
      const close = text[end] === "}" ? end : -1;
      code = close < 0 ? Number.NaN : hex(j + 2, close);
      j = close < 0 ? j : close;
    } else if (next === "u") {
      code = hex(j + 1, j + 5);
      j += 4;
    }
    if (value === undefined) continue;
    if (next === "\r" && text[j + 1] === "\n") j++;
    if (next === "\n" || next === "\r") continue; // a line continuation adds nothing
    if (next === "x" || next === "u") {
      value =
        Number.isNaN(code) || code > 0x10ffff ? undefined : value + String.fromCodePoint(code);
    } else if (/[1-9]/.test(next))
      value = undefined; // legacy octal: leave it out
    else value += SIMPLE_ESCAPES[next] ?? next;
  }
  return { value, end: j + 1 };
}

/** The index after a regular expression literal that starts at `i`. */
function skipRegex(text: string, i: number): number {
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") j++;
    else if (c === "\n") return j;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      let k = j + 1;
      while (IDENT.test(text[k] ?? "")) k++;
      return k;
    }
  }
  return text.length;
}

/**
 * Each title of an `it(...)` or `test(...)` call, with `.only`, `.concurrent`, `.sequential` or
 * `.fails`, whose first argument is one plain string literal followed by `,` or `)`. Calls inside
 * comments, strings, templates and regular expressions, and `.each`, `.skip`, `.todo`, `.skipIf`
 * and `.runIf` calls, are not read. A title written twice is listed twice.
 */
export function literalTitles(text: string): string[] {
  const out: string[] = [];
  // For each open template, the depth of `{` inside its current `${...}`.
  const templates: number[] = [];
  /** The last token of code read: a punctuator, a word, or "" at the start. */
  let last = "";
  /** The index after a template's text that starts at `i` (after "`" or "}"), up to "`" or "${". */
  const templateText = (i: number): number => {
    for (let j = i; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === "`") {
        templates.pop();
        last = "`";
        return j + 1;
      } else if (text[j] === "$" && text[j + 1] === "{") {
        templates[templates.length - 1] = 1;
        last = "{";
        return j + 2;
      }
    }
    return text.length;
  };
  const spaceOrComment = (i: number): number => {
    for (;;) {
      while (/\s/.test(text[i] ?? "")) i++;
      if (text.startsWith("//", i)) {
        const end = text.indexOf("\n", i);
        i = end < 0 ? text.length : end;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
      } else return i;
    }
  };

  for (let i = 0; i < text.length; ) {
    const c = text[i] as string;
    const next = spaceOrComment(i);
    if (next !== i) {
      i = next;
      continue;
    }
    if (c === '"' || c === "'") {
      i = stringAt(text, i).end;
      last = '"';
    } else if (c === "`") {
      templates.push(0);
      i = templateText(i + 1);
    } else if (c === "/") {
      const regex = last === "" || /^[^\w$)\]}"'`]$/.test(last) || BEFORE_REGEX.has(last);
      i = regex ? skipRegex(text, i) : i + 1;
      last = regex ? '"' : "/";
    } else if (c === "{" || c === "}") {
      const depth = templates[templates.length - 1];
      if (depth !== undefined && depth > 0) {
        templates[templates.length - 1] = depth + (c === "{" ? 1 : -1);
        if (c === "}" && depth === 1) {
          i = templateText(i + 1);
          continue;
        }
      }
      last = c;
      i++;
    } else if (IDENT.test(c)) {
      let end = i;
      while (IDENT.test(text[end] ?? "")) end++;
      const word = text.slice(i, end);
      if ((word === "it" || word === "test") && last !== ".") {
        const title = titleOfCall(text, end, spaceOrComment);
        if (title !== undefined) out.push(title);
      }
      last = word;
      i = end;
    } else {
      last = c;
      i++;
    }
  }
  return out;
}

/** The literal title of the call whose callee word ends at `end`, if it is a test that runs. */
function titleOfCall(text: string, end: number, skip: (i: number) => number): string | undefined {
  let j = skip(end);
  while (text[j] === ".") {
    j = skip(j + 1);
    let k = j;
    while (IDENT.test(text[k] ?? "")) k++;
    if (!RUNS.has(text.slice(j, k))) return undefined;
    j = skip(k);
  }
  if (text[j] !== "(") return undefined;
  j = skip(j + 1);
  if (text[j] !== '"' && text[j] !== "'") return undefined;
  const literal = stringAt(text, j);
  if (literal.value === undefined) return undefined;
  return /[,)]/.test(text[skip(literal.end)] ?? "") ? literal.value : undefined;
}
