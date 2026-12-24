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
// The text can be of any length: a greedy repeat over a class runs out of stack at some 10 MB, so
// these look for one wrong character.
const TARBALL_FOLDER = /[.](tgz|tar.gz|tar)(\/|$)/i;
const TARBALL_SPEC = /[.](tgz|tar.gz|tar)$/i;
const NOT_IN_RANGE = /[^0-9A-Za-z.^~<>=|* +-]/;
const isNamePart = (part: string) => /^[a-z0-9]/.test(part) && !/[^a-z0-9._~-]/.test(part);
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
/** A conflict marker, each character as it stands or as its `\uXXXX` escape. */
const MARKER = /(<|\\u003c){7}|(=|\\u003d){7}|(>|\\u003e){7}|([|]|\\u007c){7}/i;
/** The escape of a high surrogate with no low one after it. */
const HALF_PAIR = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})/i;
/** How many values jq 1.8, the CI runner's, keeps open: a list is one, an object with a key two. */
const JQ_DEPTH = 10_000;

/** How much of what the filter refuses is printed: names in one entry, their length, all of it. */
const MAX_NAMES = 20;
const MAX_NAME_CHARS = 200;
const MAX_LISTED_CHARS = 1_000_000;

/** Paths under `folders` that differ between `base` and `head`; a rename names both sides. */
export function changedUnder(git: Git, base: string, folders: string[], head = "HEAD"): string[] {
  return git.lines(
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--ignore-submodules=none",
    base,
    head,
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
function entries(lock: unknown): Map<string, unknown> {
  const packages: unknown = Object(lock).packages;
  return new Map(Object.entries(isObject(packages) ? packages : {}));
}

/** Whether jq gives up on a JSON text because its lists and objects are nested too deep. */
function tooDeep(text: string): boolean {
  const open: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === "\\") i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "[" || c === "{") {
      if (open.length >= JQ_DEPTH) return true;
      open.push(c);
    } else if (c === ":") open.push(c);
    else if (c === "," || c === "]" || c === "}") {
      if (open.at(-1) === ":") open.pop();
      if (c !== ",") open.pop();
    }
  }
  return false;
}

/** What the install refuses in the text of either file, whatever its values are. */
function textNotes(text: string): string[] {
  const escapes = text.replaceAll("\\\\", " ");
  return [
    ...(MARKER.test(escapes) ? ["a merge-conflict marker"] : []),
    ...(HALF_PAIR.test(escapes) ? ["half of a surrogate pair"] : []),
    ...(tooDeep(text) ? ["nested too deep"] : []),
  ];
}

/** Whether two lockfile entries differ; one nested too deep to compare counts as changed. */
function differs(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) !== JSON.stringify(b);
  } catch {
    return true;
  }
}

/** Whether the filter takes a lockfile key: package names, each after its own `node_modules/`. */
function isFolder(key: string): boolean {
  const parts = key.split("/");
  let i = 0;
  while (i < parts.length) {
    if (parts[i++] !== "node_modules") return false;
    if (parts[i]?.startsWith("@") && !isNamePart((parts[i++] ?? "").slice(1))) return false;
    if (!isNamePart(parts[i++] ?? "")) return false;
  }
  return true;
}

/** One note for each of the first names, and one for how many are left. */
function nameNotes(what: string, names: string[]): string[] {
  const notes = names.slice(0, MAX_NAMES).map((name) => {
    const shown = name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}…` : name;
    return `${what} ${JSON.stringify(shown)}`;
  });
  const left = names.length - notes.length;
  return left > 0 ? [...notes, `${what} ${left} more`] : notes;
}

/** Whether the filter takes the text as a package name, with or without a scope. */
function isName(name: string): boolean {
  if (!name.startsWith("@")) return isNamePart(name);
  const parts = name.slice(1).split("/");
  return parts.length === 2 && parts.every(isNamePart);
}

/** Whether the filter takes a dependency spec: a range, a tag, or an `npm:` alias of one. */
function isRegistrySpec(spec: unknown): boolean {
  if (typeof spec !== "string") return false;
  // The alias's name can start with its own "@".
  const at = spec.startsWith("npm:") ? spec.indexOf("@", 5) : -1;
  const range = spec.slice(at + 1);
  return (
    (at === -1 || isName(spec.slice(4, at))) &&
    !NOT_IN_RANGE.test(range) &&
    !range.startsWith(".") &&
    !TARBALL_SPEC.test(range)
  );
}

/** The rules on dependency specs and refused keys that `value` breaks. */
function specNotes(value: Json, refusedKeys: string[]): string[] {
  const notes = nameNotes("the key", refusedKeys);
  for (const field of SPEC_FIELDS) {
    const specs = value[field] ?? {};
    if (!isObject(specs)) notes.push(`${field} is not an object`);
    else {
      const refused = Object.keys(specs).filter((name) => !isRegistrySpec(specs[name]));
      notes.push(...nameNotes("a spec outside the registry for", refused));
    }
  }
  return notes;
}
const treeKeys = (value: Json) => TREE_KEYS.filter((k) => Object.hasOwn(value, k));

const NOT_REGULAR = "not a regular file";
const modeAtHead = (git: Git, file: string) =>
  git.lines("ls-tree", "-z", "HEAD", "--", file)[0]?.split(" ")[0];
/** npm and jq read past a byte order mark, which JSON.parse refuses. */
const withoutMark = (text: string) => text.replace(/^\uFEFF/, "");

/** The rules of the install filter that `package.json` at HEAD breaks. */
function packageNotes(git: Git, file: string): string[] {
  const mode = modeAtHead(git, file);
  if (mode === undefined) return [];
  if (!mode.startsWith("100")) return [NOT_REGULAR];
  let text: string;
  try {
    text = withoutMark(git.run(["show", `HEAD:${file}`, "--"]));
  } catch {
    return ["could not be read"];
  }
  const notes = textNotes(text);
  const pkg = parsed(text);
  if (pkg === undefined) return [...notes, "does not parse"];
  if (!isObject(pkg.value)) return [...notes, "not an object"];
  return [...notes, ...specNotes(pkg.value, treeKeys(pkg.value))];
}

/** The rules of the install filter that the lockfile breaks as a whole. */
function lockNotes(text: string, lock: { value: unknown } | undefined): string[] {
  const notes = textNotes(text);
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
  if (!isFolder(key)) notes.push("a folder that is not a package name");
  if (TARBALL_FOLDER.test(key)) notes.push("a folder that ends like a tarball");
  // A link has no tarball to check, and its note already names its key.
  if (!link && !(typeof entry.integrity === "string" && entry.integrity.startsWith("sha512-"))) {
    notes.push("integrity is not sha512");
  }
  const extra = Object.keys(entry).filter((k) => !ENTRY_KEYS.has(k) && !(link && k === "link"));
  return [...notes, ...specNotes(entry, extra)];
}

/**
 * Lockfile entries for the test runner (Vitest, Vite, @vitest/*) that one of `heads` adds, changes
 * or removes since `base`, and what action/registry-only.jq refuses at HEAD, with the rules it
 * breaks: an entry of any package, the lockfile as a whole, or `package.json` (security N2, round 2
 * N5, S-062, S-066). `heads` can be the merges' results; CI installs HEAD (S-087). Only a notice: a
 * real upgrade of Vitest changes these entries too. `refused` says whether the filter refuses
 * anything.
 */
export function runnerChanges(
  git: Git,
  prefix: string,
  base: string,
  heads = ["HEAD"],
): { lines: string[]; refused: boolean } {
  const file = `${prefix}package-lock.json`;
  const read = (rev: string) =>
    git.lines("ls-tree", "-z", rev, "--", file).length === 0
      ? undefined
      : git.run(["show", `${rev}:${file}`, "--"]);
  const baseLock = parsed(read(base) ?? "{}");
  const installed = read("HEAD");
  const strict = parsed(installed ?? "{}");
  const judged = strict ?? parsed(withoutMark(installed ?? ""));
  const headLocks = heads.map((rev) => (rev === "HEAD" ? strict : parsed(read(rev) ?? "{}")));
  const lines: string[] = [];
  let refused = judged === undefined;
  let room = MAX_LISTED_CHARS;
  let left = 0;
  const add = (what: string, changed: string[], refusals: string[]) => {
    if (refusals.length > 0) refused = true;
    if (changed.length + refusals.length === 0) return;
    const line = () => `${JSON.stringify(what)} (${[...changed, ...refusals].join(", ")})`;
    // A change to the test runner is always listed.
    if (changed.length > 0) lines.push(line());
    else if (what.length > room) left += 1;
    else {
      const text = line();
      room -= text.length;
      lines.push(text);
    }
  };
  if ([baseLock, strict, ...headLocks].includes(undefined)) {
    lines.push(`${file}: does not parse, so its test runner is unknown`);
  }
  // Like the install step, judge nothing at HEAD when it has no lockfile.
  if (installed !== undefined) {
    add(`${prefix}package.json`, [], packageNotes(git, `${prefix}package.json`));
    const link = modeAtHead(git, file)?.startsWith("100") ? [] : [NOT_REGULAR];
    add(file, [], [...link, ...lockNotes(installed, judged)]);
  }
  const before = entries(baseLock?.value);
  const refusable = entries(judged?.value);
  const afters = headLocks.flatMap((lock) => (lock ? [entries(lock.value)] : []));
  // With several heads, one line says what any of them does to a package and why HEAD's is refused.
  const several = heads.length > 1;
  const listed = new Set([refusable, ...afters].flatMap((packages) => [...packages.keys()]));
  for (const key of listed) {
    const runner = baseLock !== undefined && RUNNER_PACKAGE.test(key);
    const changed =
      runner && afters.some((a) => a.has(key) && differs(a.get(key), before.get(key)));
    const removed = several && runner && before.has(key) && afters.some((a) => !a.has(key));
    const notes = refusable.has(key) ? entryNotes(key, refusable.get(key)) : [];
    const what = [...(changed ? ["changed"] : []), ...(removed ? ["removed"] : [])];
    add(`${file}: ${key}`, what, notes);
  }
  for (const key of before.keys()) {
    if (several && listed.has(key)) continue;
    const removed = RUNNER_PACKAGE.test(key) && afters.some((a) => !a.has(key));
    if (removed) add(`${file}: ${key}`, ["removed"], []);
  }
  if (left > 0) lines.push(`and ${left} more that the install refuses`);
  return { lines, refused };
}
