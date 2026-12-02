// Path patterns for `oracle.protected_paths`: `**` crosses directories, `*`, `?` and `[...]`
// do not, `{a,b}` lists alternatives. Matching ignores case, so `tests/Acceptance` is caught on
// case-insensitive file systems (macOS, Windows); on Linux that only errs towards denying.
// Words from a command are untrusted: they are matched in linear time, and brace expansion and
// wildcard counts have budgets whose exhaustion denies the call (never a silent truncation).
import { Budget, BudgetExceeded, checkDeadline } from "./errors.js";

const GLOB_CHARS = /[*?[\]{}]/;
/** Most wildcards accepted in one word of a command before the call is denied. */
export const MAX_WILDCARDS = 64;

const escapeRegExp = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

export const hasGlob = (path: string) => GLOB_CHARS.test(path);

/**
 * Shell-style brace expansion: `a/{b,c}/d` gives `a/b/d` and `a/c/d`. Unbalanced braces stay.
 * Every produced word spends the shared budget; running out throws MalformedInput.
 */
export function expandBraces(text: string, budget = new Budget(4096, "brace expansion")): string[] {
  budget.spend();
  const open = text.indexOf("{");
  if (open === -1) return [text];
  let depth = 0;
  const commas: number[] = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      if (commas.length === 0) {
        // `{x}` is literal in the shell; keep looking after it.
        return expandBraces(text.slice(i + 1), budget).map((rest) => text.slice(0, i + 1) + rest);
      }
      const head = text.slice(0, open);
      const tail = text.slice(i + 1);
      const bounds = [open, ...commas, i];
      const results: string[] = [];
      for (let k = 0; k + 1 < bounds.length; k++) {
        const middle = text.slice((bounds[k] as number) + 1, bounds[k + 1]);
        for (const option of expandBraces(head + middle + tail, budget)) {
          budget.spend();
          results.push(option);
        }
      }
      return results;
    } else if (c === "," && depth === 1) commas.push(i);
  }
  return [text];
}

type Token = { kind: "star" } | { kind: "one" } | { kind: "set"; chars: string; negated: boolean };

function tokenize(glob: string): (Token | string)[] {
  const tokens: (Token | string)[] = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (tokens[tokens.length - 1] !== undefined && (tokens.at(-1) as Token).kind === "star") {
        continue; // `**` within one segment is `*`
      }
      tokens.push({ kind: "star" });
    } else if (c === "?") tokens.push({ kind: "one" });
    else if (c === "[" && glob.indexOf("]", i + 2) !== -1) {
      const close = glob.indexOf("]", i + 2);
      let chars = glob.slice(i + 1, close);
      const negated = chars.startsWith("!") || chars.startsWith("^");
      if (negated) chars = chars.slice(1);
      tokens.push({ kind: "set", chars: expandRanges(chars.toLowerCase()), negated });
      i = close;
    } else tokens.push(c.toLowerCase());
  }
  return tokens;
}

function expandRanges(chars: string): string {
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const a = chars.charCodeAt(i);
    if (chars[i + 1] === "-" && i + 2 < chars.length) {
      const b = chars.charCodeAt(i + 2);
      for (let c = a; c <= b && c - a < 256; c++) out += String.fromCharCode(c);
      i += 2;
    } else out += chars[i];
  }
  return out;
}

const tokenMatches = (t: Token | string, ch: string) =>
  typeof t === "string"
    ? t === ch
    : t.kind === "one"
      ? true
      : t.kind === "set"
        ? t.chars.includes(ch) !== t.negated
        : false;

/** Whether a one-segment shell glob matches `name`, ignoring case, in O(glob × name) time. */
export function wildcardMatch(glob: string, name: string): boolean {
  const tokens = tokenize(glob);
  const text = name.toLowerCase();
  let t = 0;
  let s = 0;
  let starT = -1;
  let starS = 0;
  while (s < text.length) {
    const token = tokens[t];
    if (token !== undefined && typeof token !== "string" && token.kind === "star") {
      starT = t++;
      starS = s;
    } else if (token !== undefined && tokenMatches(token, text[s] as string)) {
      t++;
      s++;
    } else if (starT !== -1) {
      t = starT + 1;
      s = ++starS;
    } else return false;
  }
  while (t < tokens.length) {
    const token = tokens[t] as Token | string;
    if (typeof token === "string" || token.kind !== "star") return false;
    t++;
  }
  return true;
}

/** One brace-free pattern as regular expression source. Only used on trusted config patterns. */
function patternSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === "*" && pattern[i + 1] === "*") {
      const slashBefore = i === 0 || pattern[i - 1] === "/";
      const slashAfter = pattern[i + 2] === "/";
      const atEnd = i + 2 === pattern.length;
      if (slashBefore && slashAfter) {
        out += "(?:.*/)?";
        i += 2;
      } else if (slashBefore && atEnd && out.endsWith("/")) {
        // `dir/**` also matches `dir` itself.
        out = `${out.slice(0, -1)}(?:/.*)?`;
        i += 1;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "[") {
      const close = pattern.indexOf("]", i + 2);
      if (close === -1) {
        out += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, close);
      const negated = body.startsWith("!") || body.startsWith("^");
      if (negated) body = body.slice(1);
      out += `[${negated ? "^/" : ""}${body.replace(/[\\\]^]/g, "\\$&")}]`;
      i = close;
    } else {
      out += escapeRegExp(c);
    }
  }
  return out;
}

/**
 * Converts a protected path pattern to an anchored, case-insensitive regular expression.
 * Only for patterns from `workflow.yaml`, which the hook protects; command words never reach it.
 */
export function globToRegExp(pattern: string): RegExp {
  return new RegExp(`^(?:${expandBraces(pattern).map(patternSource).join("|")})$`, "i");
}

/**
 * Normalizes a protected path pattern: `./x` and `/x` mean `x`, and a pattern without
 * wildcards or ending in `/` is a directory (or file) protected with everything under it.
 */
export function normalizePattern(pattern: string): string {
  let p = pattern.trim().replace(/\\/g, "/");
  while (p.startsWith("./") || p.startsWith("/")) p = p.slice(p.startsWith("./") ? 2 : 1);
  if (p.endsWith("/")) return `${p}**`;
  if (!hasGlob(p)) return p === "" ? "**" : `${p}/**`;
  return p;
}

const segments = (path: string) => path.split("/").filter((s) => s !== "" && s !== ".");

/** Leading path segments of a pattern that contain no wildcard. */
export function staticPrefix(pattern: string): string[] {
  const result: string[] = [];
  for (const s of segments(pattern)) {
    if (hasGlob(s)) break;
    result.push(s);
  }
  return result;
}

/** Whether one path segment, possibly holding shell wildcards, can name `name`. */
function segmentMatches(segment: string, name: string): boolean {
  if (!hasGlob(segment)) return segment.toLowerCase() === name.toLowerCase();
  return wildcardMatch(segment, name);
}

/** Whether a file at `path` (relative to the project root, no wildcards) is protected by `pattern`. */
export function isProtectedFile(path: string, pattern: string): boolean {
  return globToRegExp(normalizePattern(pattern)).test(segments(path).join("/"));
}

/** How a command relates to a path: it may change the tree below it, or only that path. */
export type Reach = "tree" | "path";

function reachesOne(parts: string[], pattern: string, reach: Reach): boolean {
  const prefix = staticPrefix(pattern);
  const shared = Math.min(parts.length, prefix.length);
  for (let i = 0; i < shared; i++) {
    const part = parts[i] as string;
    if (part.startsWith("**")) return true;
    if (!segmentMatches(part, prefix[i] as string)) return false;
  }
  // The path names the directory that holds the protected files, or one of its parents:
  // removing or moving it changes them; merely naming a parent does not.
  if (parts.length < prefix.length) return reach === "tree";
  if (parts.length === prefix.length) return true;
  // Past the fixed part of the pattern, a wildcard may expand to anything: assume the worst.
  if (hasGlob(parts.join("/"))) return true;
  return globToRegExp(pattern).test(parts.join("/"));
}

function checkWildcards(path: string): void {
  let count = 0;
  for (const c of path) if (c === "*" || c === "?" || c === "[") count++;
  if (count > MAX_WILDCARDS) {
    throw new BudgetExceeded(`a path has more than ${MAX_WILDCARDS} wildcards`);
  }
}

/**
 * Whether a command acting on `path` (relative to the project root, possibly with shell
 * wildcards and braces) can change a file protected by `pattern`. With `tree` the path may also
 * be a parent directory of the protected files (`rm -r tests`); with `path` it must be the
 * protected directory, a protected file, or a wildcard that can expand to one.
 */
export function mayAffect(path: string, pattern: string, reach: Reach = "tree"): boolean {
  checkDeadline();
  checkWildcards(path);
  const patterns = expandBraces(normalizePattern(pattern));
  return expandBraces(path).some((p) => patterns.some((q) => reachesOne(segments(p), q, reach)));
}
