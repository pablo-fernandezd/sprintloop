// S-046 AC5: the `it`/`test` titles that a locked test file writes as plain string literals, read
// from its text and never run, so that the judge can require them in the report.

const IDENT = /[\w$]/;
/** Modifiers that still run the test under its literal title. */
const RUNS = new Set(["only", "concurrent", "sequential", "fails"]);

/** Skips a string or template literal that starts at `i`; returns the index after it. */
function skipQuoted(text: string, i: number): number {
  const quote = text[i];
  for (i++; i < text.length && text[i] !== quote; i++) {
    if (text[i] === "\\") i++;
    else if (quote !== "`" && text[i] === "\n") break;
  }
  return i + 1;
}

/** The value of a plain `'...'` or `"..."` literal at `i`, or undefined for any other escape. */
function literalAt(text: string, i: number): { value: string; end: number } | undefined {
  const quote = text[i];
  if (quote !== '"' && quote !== "'") return undefined;
  let value = "";
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j] as string;
    if (c === quote) return { value, end: j + 1 };
    if (c === "\n") return undefined;
    if (c === "\\") {
      const next = text[++j] ?? "";
      const simple: Record<string, string> = { "\\": "\\", '"': '"', "'": "'", n: "\n", t: "\t" };
      if (!(next in simple)) return undefined;
      value += simple[next];
    } else value += c;
  }
  return undefined;
}

const spaces = (text: string, i: number) => {
  while (/\s/.test(text[i] ?? "")) i++;
  return i;
};

/**
 * Each title of an `it(...)` or `test(...)` call, with `.only`, `.concurrent`, `.sequential` or
 * `.fails`, whose first argument is one plain string literal followed by `,` or `)`. Calls inside
 * comments, strings and templates, and `.each`, `.skip`, `.todo`, `.skipIf` and `.runIf` calls,
 * are not read. A title written twice is listed twice.
 */
export function literalTitles(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; ) {
    const c = text[i] as string;
    if (c === '"' || c === "'" || c === "`") {
      i = skipQuoted(text, i);
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (IDENT.test(c)) {
      let end = i;
      while (IDENT.test(text[end] ?? "")) end++;
      const word = text.slice(i, end);
      const before = text.slice(0, i).trimEnd().slice(-1);
      if ((word === "it" || word === "test") && before !== "." && !IDENT.test(text[i - 1] ?? "")) {
        let j = end;
        let runs = true;
        while (text[spaces(text, j)] === ".") {
          j = spaces(text, spaces(text, j) + 1);
          let k = j;
          while (IDENT.test(text[k] ?? "")) k++;
          if (!RUNS.has(text.slice(j, k))) runs = false;
          j = k;
        }
        j = spaces(text, j);
        if (runs && text[j] === "(") {
          const lit = literalAt(text, spaces(text, j + 1));
          if (lit && /[,)]/.test(text[spaces(text, lit.end)] ?? "")) out.push(lit.value);
        }
      }
      i = end;
    } else i++;
  }
  return out;
}
