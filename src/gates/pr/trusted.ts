// S-054 AC2: what a pull request changes in the files and keys that the judge reads from the base
// to judge the pull requests after it: the Vitest configuration and its setup files, .nvmrc, and
// the oracle, limits and gates keys of .sprint/workflow.yaml. S-065 adds the workflow and action
// files, the attributes that checkout applies to what the locked run reads, and each option of the
// Vitest configuration.
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { type Git, GitError, oracleFolders } from "../dod/oracle.js";
import { RUNNER_CONFIGS } from "../tests/check.js";
import { JUDGE_PATHS } from "./judge.js";

export const TRUST_LABEL = "judge-change-approved";
const WORKFLOW_KEYS = ["oracle", "limits", "gates"];

const SETUP_KEYS = ["setupFiles", "globalSetup"];
/** Keys that make Vitest resolve files from somewhere else than the literals say. */
const REFUSED_KEYS = ["root", "alias", "projects", "workspace"];
/** Options that only choose files and time limits, or whose files are named one by one. */
const PLAIN_OPTIONS = ["include", "exclude", "testTimeout", "hookTimeout", ...SETUP_KEYS].map(
  (key) => `test.${key}`,
);

/** Attributes with which checkout writes other bytes than the blob's. */
const REWRITING = ["ident", "filter", "working-tree-encoding"];
const CHECKOUT_ATTRS = ["text", "eol", "crlf", ...REWRITING];

/**
 * git's output split on NUL, with output and input as bytes, one character per byte (latin1), so
 * that a path that is not UTF-8 stays itself.
 */
const rawFields = (git: Git, args: string[], input = ""): string[] =>
  git.run(args, input, "latin1").split("\0").slice(0, -1);

/** A string as `rawFields` gives it: one character per byte of its UTF-8 form. */
const toBytes = (text: string) => Buffer.from(text, "utf8").toString("latin1");

/** Quoted text of a `rawFields` string; when it is not UTF-8, each byte above 0x7f is `\xNN`. */
function shown(raw: string): string {
  const text = Buffer.from(raw, "latin1").toString("utf8");
  if (toBytes(text) === raw) return JSON.stringify(text);
  return JSON.stringify(raw).replace(
    /[\x80-\xff]/g,
    (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

/** An attribute's value as `rawFields` gives it: bare when it is a plain word, else quoted. */
const shownValue = (raw: string) => (/^[\w.+-]+$/.test(raw) ? raw : shown(raw));

type Value = string | number | boolean | null | Value[] | { [key: string]: Value };

const isMap = (v: Value | undefined): v is { [key: string]: Value } =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * A Vitest configuration's text parsed with an allow list, never run: imports of named bindings
 * from "vitest/config", then `export default defineConfig({ ... })` or `export default { ... }`,
 * whose keys are plain identifiers and whose values are string literals without a backslash,
 * numbers, true, false, null, lists and objects of the same. Comments are skipped. The text must be
 * printable ASCII, tabs and line feeds (CR only before LF), so that every line terminator that
 * JavaScript knows is one the patterns see. Anything else throws `fail`.
 */
function configValue(text: string, fail: (why: string) => Error): Value {
  if (/[^\t\n\r\x20-\x7e]|\r(?!\n)/.test(text))
    throw fail("a character other than printable ASCII, tab and LF, or a CR not before LF");
  const tokens: string[] = [];
  const re =
    /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"[^"\\\r\n]*"|'[^'\\\r\n]*'|\d[\d_]*(?:\.\d+)?|[A-Za-z_$][\w$]*|[{}[\]():,;]/y;
  for (let at = 0; at < text.length; ) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) throw fail(`unexpected ${JSON.stringify(text.slice(at, at + 12))}`);
    if (!/^(\s|\/[/*])/.test(m[0])) tokens.push(m[0]);
    at = re.lastIndex;
  }
  let i = 0;
  const peek = () => tokens[i] ?? "";
  const take = (want?: string | RegExp) => {
    const t = tokens[i++] ?? "";
    const ok = want === undefined || (typeof want === "string" ? t === want : want.test(t));
    if (!ok || t === "") throw fail(`unexpected ${JSON.stringify(t || "end of file")}`);
    return t;
  };
  const ident = /^[A-Za-z_$][\w$]*$/;
  const value = (): Value => {
    const t = peek();
    if (t === "{") {
      take();
      const out: { [key: string]: Value } = Object.create(null);
      while (peek() !== "}") {
        const key = take(ident);
        if (["__proto__", "constructor", "prototype"].includes(key)) throw fail(`a ${key} key`);
        if (Object.hasOwn(out, key)) throw fail(`the key ${key} twice`);
        take(":");
        out[key] = value();
        if (peek() !== "}") take(",");
      }
      take("}");
      return out;
    }
    if (t === "[") {
      take();
      const out: Value[] = [];
      while (peek() !== "]") {
        out.push(value());
        if (peek() !== "]") take(",");
      }
      take("]");
      return out;
    }
    take();
    if (/^["']/.test(t)) return t.slice(1, -1);
    if (/^\d/.test(t)) return Number(t.replaceAll("_", ""));
    if (t === "true" || t === "false") return t === "true";
    if (t === "null") return null;
    throw fail(`unexpected ${JSON.stringify(t)}`);
  };
  while (peek() === "import") {
    take();
    take("{");
    while (peek() !== "}") {
      take(ident);
      if (peek() !== "}") take(",");
    }
    take("}");
    take("from");
    take(/^["']vitest\/config["']$/);
    if (peek() === ";") take();
  }
  take("export");
  take("default");
  const wrapped = peek() === "defineConfig";
  if (wrapped) take() && take("(");
  const config = value();
  if (wrapped) take(")");
  if (peek() === ";") take();
  if (i !== tokens.length) throw fail(`unexpected ${JSON.stringify(peek())}`);
  return config;
}

/**
 * The `setupFiles` and `globalSetup` entries of a Vitest configuration, read with the allow list
 * of `configValue`, never run, and normalised. A configuration outside that list, a `root`,
 * `alias`, `projects` or `workspace` key anywhere, a setup key anywhere but directly under `test`,
 * or an entry with `?`, `#`, a trailing `/` or a path outside the project fails closed.
 */
export function setupFilesOf(text: string, name: string): string[] {
  const unreadable = (why: string) => new Error(`${name}: the setup files cannot be read (${why})`);
  const config = configValue(text, unreadable);
  const out: string[] = [];
  const walk = (v: Value, path: string[]) => {
    if (Array.isArray(v)) for (const item of v) walk(item, path);
    if (!isMap(v)) return;
    for (const [key, child] of Object.entries(v)) {
      if (REFUSED_KEYS.includes(key)) throw unreadable(`a ${key} key`);
      if (!SETUP_KEYS.includes(key)) walk(child, [...path, key]);
      else if (path.join(".") !== "test") throw unreadable(`${key} outside test`);
      else if (typeof child === "string") out.push(child);
      else if (Array.isArray(child) && child.every((e) => typeof e === "string")) {
        out.push(...(child as string[]));
      } else throw unreadable(`${key} must be a string or a list of strings`);
    }
  };
  walk(config, []);
  return out.map((entry) => {
    const path = posix.normalize(entry);
    if (/[?#]/.test(entry) || entry.endsWith("/") || path === ".") {
      throw unreadable(`the entry ${JSON.stringify(entry)} names no single file`);
    }
    if (path.startsWith("/") || path === ".." || path.startsWith("../")) {
      throw new Error(`${name}: the setup file ${JSON.stringify(entry)} is outside the project`);
    }
    return path;
  });
}

/** The text of a regular file at `rev`, or undefined when there is none; anything else throws. */
function fileAt(git: Git, rev: string, path: string, label: string): string | undefined {
  const entry = git.lines("ls-tree", "-z", rev, "--", path)[0];
  if (entry === undefined) return undefined;
  if (!/^100(644|755) blob /.test(entry))
    throw new Error(`${label}: ${path} is not a regular file`);
  return git.run(["show", `${rev}:${path}`, "--"]);
}

/** JSON with sorted object keys, so that reordering keys changes nothing. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/** A commit or tree, and its name for messages. */
type Named = readonly [rev: string, label: string];

/** The changed `oracle`, `limits` and `gates` keys of `.sprint/workflow.yaml`, one level down. */
function workflowKeys(git: Git, prefix: string, ends: Named[]): string[] {
  const path = `${prefix}.sprint/workflow.yaml`;
  const [before, after] = ends.map(([rev, label]) => {
    const text = fileAt(git, rev, path, label);
    try {
      return Object(text === undefined ? {} : parse(text, { logLevel: "error" }));
    } catch {
      throw new Error(`${label}: ${path} does not parse`);
    }
  });
  const out: string[] = [];
  const isMap = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  for (const key of WORKFLOW_KEYS) {
    const [a, b] = [before[key], after[key]];
    if (!isMap(a) || !isMap(b)) {
      if (canonical(a) !== canonical(b)) out.push(key);
      continue;
    }
    for (const sub of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (canonical(a[sub]) !== canonical(b[sub])) out.push(`${key}.${sub}`);
    }
  }
  return out.map((k) => `${JSON.stringify(path)}: ${JSON.stringify(k)}`);
}

/** The `name` of the nearest package.json at or above `dir` at `rev`, as Node finds its scope. */
function packageName(git: Git, rev: string, dir: string, label: string): unknown {
  for (let d = dir; ; d = posix.dirname(d)) {
    const path = d === "." ? "package.json" : `${d}/package.json`;
    const text = fileAt(git, rev, path, label);
    if (text !== undefined) {
      rewritten(git, rev, label, [toBytes(path)]);
      try {
        return Object(JSON.parse(text.replace(/^\uFEFF/, ""))).name;
      } catch {
        throw new Error(`${label}: ${path} does not parse`);
      }
    }
    if (d === ".") return undefined;
  }
}

/** The value of each of `attrs` at `rev`, in that order, for each of `paths` (as bytes). */
function attributes(git: Git, rev: string, attrs: string[], paths: string[]): string[][] {
  if (paths.length === 0) return [];
  const args = ["check-attr", "--stdin", "-z", "--source", rev, ...attrs];
  const out = rawFields(git, args, paths.map((p) => `${p}\0`).join(""));
  // One "path, attribute, value" triple per question, in the order asked; else fail closed.
  if (out.length !== paths.length * attrs.length * 3) {
    throw new GitError("git check-attr gave an unexpected answer");
  }
  return paths.map((path, p) =>
    attrs.map((attr, a) => {
      const at = (p * attrs.length + a) * 3;
      if (out[at] !== path || out[at + 1] !== attr) {
        throw new GitError("git check-attr gave an unexpected answer");
      }
      return out[at + 2] ?? "";
    }),
  );
}

/**
 * Fails when checkout would not write `paths` (as bytes) as their blobs at `rev`: an `ident`,
 * `filter` or `working-tree-encoding` attribute set on any of them.
 */
function rewritten(git: Git, rev: string, label: string, paths: string[]): void {
  for (const [p, values] of attributes(git, rev, REWRITING, paths).entries()) {
    const a = values.findIndex((value) => value !== "unspecified");
    if (a < 0) continue;
    const attr = `${REWRITING[a]}: ${shownValue(values[a] ?? "")}`;
    throw new Error(`${label}: ${shown(paths[p] ?? "")} has the attribute ${attr}`);
  }
}

/** The files under `paths` at `rev`, as bytes. */
const filesUnder = (git: Git, rev: string, paths: string[]) =>
  rawFields(git, ["ls-tree", "-r", "-z", "--name-only", rev, "--", ...paths]);

/**
 * The files of `trees` to which `rev` gives a state's word as `attr`'s value (`text=unset`).
 * `git check-attr` prints that value and the state (`-text`) alike, though checkout does not treat
 * them alike. git's own matching tells them apart, so every form of a line that git reads counts.
 */
function wordValues(git: Git, rev: string, attr: string, trees: Set<string>): Set<string> {
  const words = ["set", "unset", "unspecified"].map((word) => `:(top,attr:${attr}=${word})`);
  // Against the empty tree, whose id depends on the repository's hash, every file is a change.
  const empty = git.run(["hash-object", "-t", "tree", "--stdin"]).trim();
  const args = [`--attr-source=${rev}`, "diff-tree", "-r", "-z", "--name-only", "--no-renames"];
  args.push("--ignore-submodules=none", empty);
  return new Set([...trees].flatMap((tree) => rawFields(git, [...args, tree, "--", ...words])));
}

/**
 * S-065 AC2: each file under `paths`, at one of `ends` or at `baseSha`, for which an attribute that
 * checkout applies differs between the two ends, with both values.
 */
function attributeChanges(git: Git, ends: Named[], baseSha: string, paths: string[]): string[] {
  const trees = new Set([...ends.map(([rev]) => rev), baseSha]);
  const files = [...new Set([...trees].flatMap((rev) => filesUnder(git, rev, paths)))];
  const [before, after] = ends.map(([rev, label]) => {
    const words = CHECKOUT_ATTRS.map((attr) => wordValues(git, rev, attr, trees));
    const where = label === "HEAD" ? "at HEAD" : `at the ${label}`;
    const values = attributes(git, rev, CHECKOUT_ATTRS, files).map((of, f) =>
      of.map((v, a) => (words[a]?.has(files[f] ?? "") ? `the value ${shown(v)}` : shownValue(v))),
    );
    return { where, values };
  });
  return files.flatMap((file, f) => {
    const notes = CHECKOUT_ATTRS.flatMap((attr, a) => {
      const [was = "", is = ""] = [before?.values[f]?.[a], after?.values[f]?.[a]];
      return was === is ? [] : [`${attr}: ${was} ${before?.where}, ${is} ${after?.where}`];
    });
    return notes.length === 0 ? [] : [`${shown(file)} (attribute ${notes.join("; ")})`];
  });
}

/** S-065 AC3: the key path of each option whose value differs between two configurations. */
function optionChanges(before: Value | undefined, after: Value | undefined, path = ""): string[] {
  if (isDeepStrictEqual(before, after)) return [];
  const sides = [before, after].filter((v) => v !== undefined);
  const keys = new Set(sides.flatMap((v) => (isMap(v) ? Object.keys(v) : [])));
  if (keys.size === 0 || !sides.every(isMap)) return path === "" ? [] : [path];
  const at = (v: Value | undefined, key: string) => (isMap(v) ? v[key] : undefined);
  return [...keys].flatMap((key) =>
    optionChanges(at(before, key), at(after, key), path === "" ? key : `${path}.${key}`),
  );
}

/**
 * Each file and key that the judge trusts and that differs between `base` and HEAD; with a `merge`
 * (S-087), between the base branch's current commit, as `base`, and that tree. `patterns` gives the
 * protected paths, read only when a pull request changes an attribute.
 */
export function trustedChanges(
  git: Git,
  prefix: string,
  patterns: () => string[],
  base: string,
  baseSha = base,
  merge?: string,
): string[] {
  const from: Named = [base, merge === undefined ? "merge base" : "base branch"];
  const to: Named = merge === undefined ? ["HEAD", "HEAD"] : [merge, "merge"];
  const changed = new Set(
    git.lines(
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--ignore-submodules=none",
      from[0],
      to[0],
      "--",
    ),
  );
  const named = new Map<string, string>();
  const name = (path: string, why: string) => {
    if (changed.has(path) && !named.has(path)) named.set(path, why);
  };
  for (const path of changed) {
    const rest = path.slice(prefix.length);
    if (path.startsWith(prefix) && /^vitest\.config\.[^/]+$/.test(rest)) {
      name(path, "Vitest configuration");
    }
  }
  for (const path of new Set([".nvmrc", `${prefix}.nvmrc`])) name(path, "Node version");
  // S-065: the configuration of each end, and what the locked run reads.
  const configs = new Map<string, { path: string; value: Value }>();
  const read = new Set(["action"]);
  for (const file of ["package.json", "package-lock.json", ".nvmrc"]) {
    read.add(file).add(`${prefix}${file}`);
  }
  // Those of both ends, and the pull request base's (the one the locked runner loads).
  for (const [rev, label] of [from, [baseSha, "base"] as const, to]) {
    // Node resolves a package's own name first: a scope named vitest or vite would load its own
    // files for the configuration's, a setup file's or the runner's imports.
    const scopes = (dirs: string[]) => {
      for (const dir of dirs) {
        const scope = packageName(git, rev, dir, label);
        if (scope === "vitest" || scope === "vite") {
          throw new Error(`${label}: the package.json above ${dir} is named ${scope}`);
        }
      }
    };
    // The locked job loads action/ from the base checkout, written through the same attributes.
    const action = git.lines("ls-tree", "-z", rev, "--", "action")[0];
    if (action !== undefined && !action.startsWith("040000 tree ")) {
      throw new Error(`${label}: "action" is not a folder`);
    }
    rewritten(git, rev, label, filesUnder(git, rev, ["action"]));
    scopes([prefix.replace(/\/$/, "") || ".", "action"]);
    const config = RUNNER_CONFIGS.find(
      (c) => fileAt(git, rev, `${prefix}${c}`, label) !== undefined,
    );
    if (config === undefined) continue;
    const text = fileAt(git, rev, `${prefix}${config}`, label) ?? "";
    const files = setupFilesOf(text, `${label}: ${config}`);
    const loaded = [config, ...files].map((f) => `${prefix}${f}`);
    rewritten(git, rev, label, loaded.map(toBytes));
    for (const path of loaded) read.add(path);
    const value = configValue(text, (why) => new Error(`${label}: ${config}: ${why}`));
    configs.set(label, { path: `${prefix}${config}`, value });
    scopes(files.map((f) => posix.dirname(`${prefix}${f}`)));
    for (const file of files) {
      // Only a regular file at exactly that path is read as listed; no file, a folder (whose
      // first child ls-tree would print) or a link fails closed.
      const entry = git.lines("ls-tree", "-z", rev, "--", `${prefix}${file}`)[0] ?? "";
      if (
        !/^100(644|755) blob [0-9a-f]+\t/.test(entry) ||
        entry.split("\t")[1] !== `${prefix}${file}`
      ) {
        throw new Error(
          `${label}: the setup file ${JSON.stringify(file)} of ${config} is not a regular file`,
        );
      }
      name(`${prefix}${file}`, `a setup file of the ${label}'s Vitest configuration`);
    }
  }
  // The paths of S-022's notice, as bytes.
  const diff = ["diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=none"];
  const folders = JUDGE_PATHS.map((path) => `:(top,literal)${path}`);
  const judge = rawFields(git, [...diff, from[0], to[0], "--", ...folders]);
  const [before, after] = [configs.get(from[1]), configs.get(to[1])];
  const config = JSON.stringify((after ?? before)?.path);
  const options = optionChanges(before?.value, after?.value).map((path) => {
    const plain = PLAIN_OPTIONS.includes(path);
    const why = plain ? "" : " (an option that can load code or change what a test asserts)";
    return `${config}: ${JSON.stringify(path)}${why}`;
  });
  // Only a changed .gitattributes can change an attribute, so other pull requests pay nothing.
  const attrs = [...changed].some((path) => posix.basename(path) === ".gitattributes")
    ? attributeChanges(git, [from, to], baseSha, [...read, ...oracleFolders(patterns(), prefix)])
    : [];
  return [
    ...judge.map((path) => `${shown(path)} (how the locked tests run)`),
    ...[...named].map(([path, why]) => `${JSON.stringify(path)} (${why})`),
    ...options,
    ...attrs,
    ...workflowKeys(git, prefix, [from, to]),
  ];
}
