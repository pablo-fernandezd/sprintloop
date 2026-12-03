// S-022 AC4: what a pull request changes in the job that judges it. Under `pull_request` the
// workflow, `./action` and the head's test runner packages all come from the pull request.
import type { Git } from "../dod/oracle.js";

/** The files that define the job that judges a pull request, from the repository top. */
export const JUDGE_PATHS = [".github/workflows", "action"];

/** The lockfile packages that run the locked tests: Vitest, Vite and @vitest/*. */
const RUNNER_PACKAGE = /(^|\/)node_modules\/(vitest|vite|@vitest\/[^/]+)$/;
const REGISTRY = "https://registry.npmjs.org/";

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

/** The runner packages of a `package-lock.json` text: key → entry as JSON. */
function runnerEntries(text: string | undefined): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  if (text === undefined) return out;
  const packages: unknown = Object(JSON.parse(text)).packages;
  for (const [key, entry] of Object.entries(Object(packages) as Record<string, unknown>)) {
    if (RUNNER_PACKAGE.test(key)) out.set(key, Object(entry));
  }
  return out;
}

/**
 * Lockfile entries of the test runner that the pull request adds or changes, and every such entry
 * at HEAD that is a link or does not come from the npm registry (N2 of the PR #70 review). Only a
 * notice: a real upgrade of Vitest changes these entries too.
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
    before = runnerEntries(read(base));
    after = runnerEntries(read("HEAD"));
  } catch (err) {
    if (err instanceof SyntaxError)
      return [`${file}: does not parse, so its test runner is unknown`];
    throw err;
  }
  const out: string[] = [];
  for (const [key, entry] of after) {
    const notes: string[] = [];
    if (JSON.stringify(entry) !== JSON.stringify(before.get(key))) notes.push("changed");
    if (entry.link === true) notes.push("a link");
    else if (!String(entry.resolved ?? "").startsWith(REGISTRY))
      notes.push("not from the registry");
    if (notes.length > 0) out.push(`${JSON.stringify(`${file}: ${key}`)} (${notes.join(", ")})`);
  }
  for (const key of before.keys()) {
    if (!after.has(key)) out.push(`${JSON.stringify(`${file}: ${key}`)} (removed)`);
  }
  return out;
}
