// Path patterns for `oracle.protected_paths`: `**` crosses directories, `*` and `?` do not.

const GLOB_CHARS = /[*?[\]{}]/;

const escapeRegExp = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

/** Converts a protected path pattern (relative, `/`-separated) to an anchored regular expression. */
export function globToRegExp(pattern: string): RegExp {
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
    } else {
      out += escapeRegExp(c);
    }
  }
  return new RegExp(`^${out}$`);
}

const segments = (path: string) => path.split("/").filter((s) => s !== "" && s !== ".");

/** Leading path segments of a pattern that contain no wildcard. */
export function staticPrefix(pattern: string): string[] {
  const result: string[] = [];
  for (const s of segments(pattern)) {
    if (GLOB_CHARS.test(s)) break;
    result.push(s);
  }
  return result;
}

export const hasGlob = (path: string) => GLOB_CHARS.test(path);

/** Whether one path segment, possibly holding shell wildcards, can name `name`. */
function segmentMatches(segment: string, name: string): boolean {
  if (!hasGlob(segment)) return segment === name;
  return globToRegExp(segment.replace(/\*\*/g, "*")).test(name);
}

/** Whether a file at `path` (relative to the project root, no wildcards) is protected by `pattern`. */
export function isProtectedFile(path: string, pattern: string): boolean {
  return globToRegExp(pattern).test(segments(path).join("/"));
}

/**
 * Whether a shell command acting on `path` (relative to the project root, possibly with shell
 * wildcards) can change a file protected by `pattern`: the path is a protected file, a
 * directory that holds protected files, or a wildcard that can expand to either.
 */
export function mayAffect(path: string, pattern: string): boolean {
  const parts = segments(path);
  const prefix = staticPrefix(pattern);
  const shared = Math.min(parts.length, prefix.length);
  for (let i = 0; i < shared; i++) {
    const part = parts[i] as string;
    if (part === "**" || part.startsWith("**")) return true;
    if (!segmentMatches(part, prefix[i] as string)) return false;
  }
  // The path names the directory that holds the protected files, or one of its parents.
  if (parts.length <= prefix.length) return true;
  // Past the fixed part of the pattern, a wildcard may expand to anything: assume the worst.
  if (hasGlob(path)) return true;
  return isProtectedFile(parts.join("/"), pattern);
}
