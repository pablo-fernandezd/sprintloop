// S-022 AC4: what a pull request changes in the job that judges it. Under `pull_request` the
// workflow, `./action` and the head's test runner packages all come from the pull request.
import type { Git } from "../dod/oracle.js";

/** The files that define the job that judges a pull request, from the repository top. */
export const JUDGE_PATHS = [".github/workflows", "action"];

/** The lockfile packages that run the locked tests: Vitest, Vite and @vitest/*. */
const RUNNER_PACKAGE = /(^|\/)node_modules\/(vitest|vite|@vitest\/[^/]+)$/;
const REGISTRY = "https://registry.npmjs.org/";
/** The tarball file that action/registry-only.jq accepts after `<package>/-/`. */
const TARBALL = /^[A-Za-z0-9._~+-]+\.tgz$/;

/** Paths under `JUDGE_PATHS` that differ between `base` and HEAD; a rename names both sides. */
export function judgePaths(git: Git, base: string): string[] {
  return git.lines(
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--ignore-submodules=none",
    base,
    "HEAD",
    "--",
    ...JUDGE_PATHS.map((p) => `:(top,literal)${p}`),
  );
}

/** The package entries of a `package-lock.json` text: key → entry. */
function entries(text: string | undefined): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  if (text === undefined) return out;
  const packages: unknown = Object(JSON.parse(text)).packages;
  for (const [key, entry] of Object.entries(Object(packages) as Record<string, unknown>)) {
    if (key.includes("node_modules/")) out.set(key, Object(entry));
  }
  return out;
}

/**
 * Lockfile entries that the pull request adds, changes or removes for the test runner (Vitest,
 * Vite, @vitest/*), and every entry at HEAD, of any package, that is a link, that names no source
 * or a source other than the npm registry (security N2, round 2 N5), or that names a tarball or a
 * name of another package than its folder (S-062). Only a notice: a real upgrade of Vitest changes
 * these entries too.
 */
export function runnerChanges(git: Git, prefix: string, base: string): string[] {
  const file = `${prefix}package-lock.json`;
  const read = (rev: string) =>
    git.lines("ls-tree", "-z", rev, "--", file).length === 0
      ? undefined
      : git.run(["show", `${rev}:${file}`]);
  let before: Map<string, Record<string, unknown>>;
  let after: Map<string, Record<string, unknown>>;
  try {
    before = entries(read(base));
    after = entries(read("HEAD"));
  } catch (err) {
    if (err instanceof SyntaxError)
      return [`${file}: does not parse, so its test runner is unknown`];
    throw err;
  }
  const out: string[] = [];
  for (const [key, entry] of after) {
    const notes: string[] = [];
    const runner = RUNNER_PACKAGE.test(key);
    if (runner && JSON.stringify(entry) !== JSON.stringify(before.get(key))) notes.push("changed");
    const resolved = entry.resolved;
    if (entry.link === true) notes.push("a link");
    else if (typeof resolved !== "string" || !resolved.startsWith(REGISTRY)) {
      notes.push("not from the registry");
    }
    // S-062: an entry is installed only from the package that its folder names, as
    // action/registry-only.jq requires: that package's path, one tarball file, and its name.
    const name = (key.split("/node_modules/").at(-1) ?? "").replace(/^node_modules\//, "");
    const own = `${REGISTRY}${name}/-/`;
    const registry = typeof resolved === "string" && resolved.startsWith(REGISTRY);
    if (
      ("name" in entry && entry.name !== name) ||
      (registry && !(resolved.startsWith(own) && TARBALL.test(resolved.slice(own.length))))
    ) {
      notes.push("another package's tarball");
    }
    if (notes.length > 0) out.push(`${JSON.stringify(`${file}: ${key}`)} (${notes.join(", ")})`);
  }
  for (const key of before.keys()) {
    if (RUNNER_PACKAGE.test(key) && !after.has(key)) {
      out.push(`${JSON.stringify(`${file}: ${key}`)} (removed)`);
    }
  }
  return out;
}
