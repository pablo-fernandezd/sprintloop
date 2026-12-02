// Path patterns for `oracle.protected_paths`: `**` crosses directories, `*`, `?` and `[...]` do
// not, `{a,b}` lists alternatives, case is ignored. Paths from commands never hold wildcards here.

export const hasGlob = (path: string) => /[*?[\]{}]/.test(path);
const segments = (path: string) => path.split("/").filter((s) => s !== "" && s !== ".");

/** A protected path pattern as a case-insensitive regular expression. */
export function globToRegExp(pattern: string): RegExp {
  let depth = 0;
  const source = pattern
    .split(/(\*\*\/|\/\*\*$|\*\*|\*|\?|\[[^\]]+\]|[{},])/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "/**") return "(?:/.*)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      if (part === "{") return ++depth && "(?:";
      if (part === "}" && depth > 0) return depth-- && ")";
      if (part === "," && depth > 0) return "|";
      if (/^\[.+\]$/.test(part)) return part.replace(/^\[[!^]/, "[^/");
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^(?:${source})$`, "i");
}

/** `./x` and `/x` mean `x`; a pattern ending in `/` or without wildcards covers everything below. */
export function normalizePattern(pattern: string): string {
  const p = pattern.replace(/\\/g, "/").replace(/^\s*(\.?\/)*|\s+$/g, "");
  return p.endsWith("/") ? `${p}**` : hasGlob(p) ? p : p === "" ? "**" : `${p}/**`;
}

/** Leading path segments of a pattern that contain no wildcard. */
export function staticPrefix(pattern: string): string[] {
  const parts = segments(pattern);
  return parts.slice(0, (parts.findIndex(hasGlob) + 1 || parts.length + 1) - 1);
}

/**
 * Whether a change at `path` (relative to the project root, no wildcards) can change a file
 * protected by `pattern`. With `tree`, the path may be a parent of protected files (`rm -r tests`).
 */
export function mayAffect(path: string, pattern: string, tree = false): boolean {
  const p = normalizePattern(pattern);
  const parts = segments(path.replace(/\\/g, "/"));
  const prefix = staticPrefix(p);
  const parent = parts.every((s, i) => s.toLowerCase() === prefix[i]?.toLowerCase());
  return (tree && parent) || globToRegExp(p).test(parts.join("/"));
}
