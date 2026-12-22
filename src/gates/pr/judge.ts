// S-022 AC4: what a pull request changes in the job that judges it. Under `pull_request` the
// workflow, `./action` and the head's test runner packages all come from the pull request.
import type { Git } from "../dod/oracle.js";

/** The files that define the job that judges a pull request, from the repository top. */
export const JUDGE_PATHS = [".github/workflows", "action"];

/** The benchmark workflow and its container, which run with the pilot's key (S-066). */
export const PILOT_PATHS = ["bench/actions", "bench/container"];

/** The lockfile packages that run the locked tests: Vitest, Vite and @vitest/*. */
const RUNNER_PACKAGE = /(^|\/)node_modules\/(vitest|vite|@vitest\/[^/]+)$/;
const REGISTRY = "https://registry.npmjs.org/";
/** The tarball file that action/registry-only.jq accepts after `<package>/-/`. */
const TARBALL = /^[A-Za-z0-9._~+-]+\.tgz$/;

// S-066: the other rules of action/registry-only.jq, which say what each one is for. A unit test
// runs the filter and this copy on the same files, so that neither changes alone.
const FOLDER =
  /^node_modules\/(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(\/node_modules\/(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)*$/;
const TARBALL_FOLDER = /[.](tgz|tar.gz|tar)(\/|$)/i;
const SPEC = /^(npm:(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@)?[0-9A-Za-z.^~<>=|* +-]*$/;
const FILE_SPEC = /^(npm:@?[^@]+@)?[.]|[.](tgz|tar.gz|tar)$/i;
const SPEC_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const TREE_KEYS = ["overrides", "workspaces", "bundleDependencies", "bundledDependencies"];
const ENTRY_KEYS = new Set(
  (
    "version resolved integrity name dev optional devOptional peer dependencies " +
    "optionalDependencies peerDependencies peerDependenciesMeta license engines os cpu libc bin " +
    "funding deprecated hasInstallScript"
  ).split(" "),
);
const MARKER = /<{7}|={7}|>{7}|[|]{7}/;

/** Paths under `folders` that differ between `base` and HEAD; a rename names both sides. */
export function changedUnder(git: Git, base: string, folders: string[]): string[] {
  return git.lines(
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--ignore-submodules=none",
    base,
    "HEAD",
    "--",
    ...folders.map((p) => `:(top,literal)${p}`),
  );
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The parsed JSON of `text`, or undefined when it is not one JSON value. */
function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/** The package entries of a parsed `package-lock.json`: key → entry. */
const entries = (lock: unknown) =>
  new Map(Object.entries(Object(Object(lock).packages) as Record<string, unknown>));

/**
 * Whether the text holds a merge-conflict marker, as it stands (what the install step looks for)
 * or once its `\uXXXX` escapes are read (what the filter looks for).
 */
const hasMarker = (text: string) =>
  MARKER.test(
    text.replace(/\\(?:u([0-9a-f]{4})|.)/gi, (all, hex?: string) =>
      hex === undefined ? all : String.fromCharCode(Number.parseInt(hex, 16)),
    ),
  );

/** The rules on dependency specs and refused keys that `value` breaks. */
function specNotes(value: Json, refusedKeys: string[]): string[] {
  const notes = refusedKeys.map((k) => `the key ${JSON.stringify(k)}`);
  for (const field of SPEC_FIELDS) {
    const specs = value[field] ?? {};
    if (!isObject(specs)) notes.push(`${field} is not an object`);
    else {
      for (const [name, spec] of Object.entries(specs)) {
        if (typeof spec !== "string" || !SPEC.test(spec) || FILE_SPEC.test(spec)) {
          notes.push(`a spec outside the registry for ${JSON.stringify(name)}`);
        }
      }
    }
  }
  return notes;
}
const treeKeys = (value: Json) => TREE_KEYS.filter((k) => Object.hasOwn(value, k));

/** The rules of the install filter that `package.json` at HEAD breaks. */
function packageNotes(git: Git, file: string): string[] {
  const mode = git.lines("ls-tree", "-z", "HEAD", "--", file)[0]?.split(" ")[0];
  if (mode === undefined) return [];
  if (!mode.startsWith("100")) return ["not a regular file"];
  let text: string;
  try {
    text = git.run(["show", `HEAD:${file}`]).replace(/^\uFEFF/, "");
  } catch {
    return ["could not be read"];
  }
  const notes = hasMarker(text) ? ["a merge-conflict marker"] : [];
  const pkg = parsed(text);
  if (pkg === undefined) return [...notes, "does not parse"];
  if (!isObject(pkg.value)) return [...notes, "not an object"];
  return [...notes, ...specNotes(pkg.value, treeKeys(pkg.value))];
}

/** The rules of the install filter that the lockfile breaks as a whole. */
function lockNotes(text: string, lock: { value: unknown } | undefined): string[] {
  const notes = hasMarker(text) ? ["a merge-conflict marker"] : [];
  if (lock === undefined) return notes;
  if (Object(lock.value).lockfileVersion !== 3) notes.push("lockfileVersion is not 3");
  if (!isObject(Object(lock.value).packages)) notes.push("packages is not an object");
  return notes;
}

/** The rules of the install filter that one lockfile entry breaks. */
function entryNotes(key: string, value: unknown): string[] {
  const entry = isObject(value) ? value : {};
  const notes = entry === value ? [] : ["not an object"];
  // The root entry stands for package.json: only its specs and tree keys count.
  if (key === "") return [...notes, ...specNotes(entry, treeKeys(entry))];
  const resolved = entry.resolved;
  const link = entry.link === true;
  if (link) notes.push("a link");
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
  if (!FOLDER.test(key)) notes.push("a folder that is not a package name");
  if (TARBALL_FOLDER.test(key)) notes.push("a folder that ends like a tarball");
  // A link has no tarball to check, and its note already names its key.
  if (!link && !(typeof entry.integrity === "string" && entry.integrity.startsWith("sha512-"))) {
    notes.push("integrity is not sha512");
  }
  const extra = Object.keys(entry).filter((k) => !ENTRY_KEYS.has(k) && !(link && k === "link"));
  return [...notes, ...specNotes(entry, extra)];
}

/**
 * Lockfile entries that the pull request adds, changes or removes for the test runner (Vitest,
 * Vite, @vitest/*), and everything at HEAD that action/registry-only.jq refuses, with the rules it
 * breaks: an entry of any package, the lockfile as a whole, or `package.json` (security N2, round
 * 2 N5, S-062, S-066). Only a notice: a real upgrade of Vitest changes these entries too.
 */
export function runnerChanges(git: Git, prefix: string, base: string): string[] {
  const file = `${prefix}package-lock.json`;
  const read = (rev: string) =>
    git.lines("ls-tree", "-z", rev, "--", file).length === 0
      ? undefined
      : git.run(["show", `${rev}:${file}`]);
  const [baseText, headText] = [read(base), read("HEAD")];
  const baseLock = parsed(baseText ?? "{}");
  const headLock = parsed(headText ?? "{}");
  const out: string[] = [];
  const add = (what: string, notes: string[]) => {
    if (notes.length > 0) out.push(`${JSON.stringify(what)} (${notes.join(", ")})`);
  };
  if (baseLock === undefined || headLock === undefined) {
    out.push(`${file}: does not parse, so its test runner is unknown`);
  }
  // Like the install step, judge nothing at HEAD when it has no lockfile.
  if (headText !== undefined) {
    add(`${prefix}package.json`, packageNotes(git, `${prefix}package.json`));
    add(file, lockNotes(headText, headLock));
  }
  const before = entries(baseLock?.value);
  const after = entries(headLock?.value);
  for (const [key, entry] of after) {
    const changed =
      baseLock !== undefined &&
      RUNNER_PACKAGE.test(key) &&
      JSON.stringify(entry) !== JSON.stringify(before.get(key));
    add(`${file}: ${key}`, [...(changed ? ["changed"] : []), ...entryNotes(key, entry)]);
  }
  if (headLock === undefined) return out;
  for (const key of before.keys()) {
    if (RUNNER_PACKAGE.test(key) && !after.has(key)) add(`${file}: ${key}`, ["removed"]);
  }
  return out;
}
