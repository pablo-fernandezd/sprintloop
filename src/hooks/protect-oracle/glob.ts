// Path patterns for `oracle.protected_paths`: `**` crosses directories, `*`, `?` and `[...]`
// do not, `{a,b}` lists alternatives. Matching ignores case, so `tests/Acceptance` is caught on
// case-insensitive file systems (macOS, Windows); on Linux that only errs towards denying.

const GLOB_CHARS = /[*?[\]{}]/;

const escapeRegExp = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

export const hasGlob = (path: string) => GLOB_CHARS.test(path);

/** Shell-style brace expansion: `a/{b,c}/d` gives `a/b/d` and `a/c/d`. Unbalanced braces stay. */
export function expandBraces(text: string, limit = 256): string[] {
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
        return expandBraces(text.slice(i + 1), limit).map((rest) => text.slice(0, i + 1) + rest);
      }
      const head = text.slice(0, open);
      const tail = text.slice(i + 1);
      const bounds = [open, ...commas, i];
      const results: string[] = [];
      for (let k = 0; k + 1 < bounds.length; k++) {
        const middle = text.slice((bounds[k] as number) + 1, bounds[k + 1]);
        for (const option of expandBraces(head + middle + tail, limit)) {
          if (results.length < limit) results.push(option);
        }
      }
      return results;
    } else if (c === "," && depth === 1) commas.push(i);
  }
  return [text];
}

/** One brace-free pattern as regular expression source. */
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

/** Converts a glob (relative, `/`-separated) to an anchored, case-insensitive regular expression. */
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
  return globToRegExp(segment.replace(/\*\*/g, "*")).test(name);
}

/** Whether a file at `path` (relative to the project root, no wildcards) is protected by `pattern`. */
export function isProtectedFile(path: string, pattern: string): boolean {
  return globToRegExp(normalizePattern(pattern)).test(segments(path).join("/"));
}

function mayAffectOne(parts: string[], pattern: string): boolean {
  const prefix = staticPrefix(pattern);
  const shared = Math.min(parts.length, prefix.length);
  for (let i = 0; i < shared; i++) {
    const part = parts[i] as string;
    if (part.startsWith("**")) return true;
    if (!segmentMatches(part, prefix[i] as string)) return false;
  }
  // The path names the directory that holds the protected files, or one of its parents.
  if (parts.length <= prefix.length) return true;
  // Past the fixed part of the pattern, a wildcard may expand to anything: assume the worst.
  if (hasGlob(parts.join("/"))) return true;
  return globToRegExp(pattern).test(parts.join("/"));
}

/**
 * Whether a shell command acting on `path` (relative to the project root, possibly with shell
 * wildcards and braces) can change a file protected by `pattern`: the path is a protected
 * file, a directory that holds protected files, or a wildcard that can expand to either.
 */
export function mayAffect(path: string, pattern: string): boolean {
  const patterns = expandBraces(normalizePattern(pattern));
  return expandBraces(path).some((p) => patterns.some((q) => mayAffectOne(segments(p), q)));
}
