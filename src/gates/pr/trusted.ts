// S-054 AC2: what a pull request changes in the files and keys that the judge reads from the base
// to judge the pull requests after it: the Vitest configuration and its setup files, .nvmrc, and
// the oracle, limits and gates keys of .sprint/workflow.yaml.
import { posix } from "node:path";
import { parse } from "yaml";
import type { Git } from "../dod/oracle.js";
import { keysNamed, literalsAt, RUNNER_CONFIGS } from "../tests/check.js";

export const TRUST_LABEL = "judge-change-approved";
const WORKFLOW_KEYS = ["oracle", "limits", "gates"];

const SETUP_KEYS = ["setupFiles", "globalSetup"];

/**
 * The `setupFiles` and `globalSetup` entries of a Vitest configuration's text, read, never run, and
 * normalised. Anything that could make Vitest resolve other files than the literals say fails
 * closed: a `root` key, a relative import, a key not read as `key: literal` or `key: [literals]`
 * in `test` (shorthand, computed, assigned later), or more code after the value.
 */
export function setupFilesOf(text: string, name: string): string[] {
  const unreadable = (why: string) => new Error(`${name}: the setup files cannot be read (${why})`);
  if (keysNamed(text, "root").length > 0) throw unreadable("a root key");
  if (/\bfrom\s*["'`]\.|\b(import|require)\s*\(\s*["'`]\./.test(text)) {
    throw unreadable("a relative import");
  }
  const mentions = text.match(new RegExp(`\\b(${SETUP_KEYS.join("|")})\\b`, "g"))?.length ?? 0;
  const out: string[] = [];
  let read = 0;
  for (const key of SETUP_KEYS) {
    const fail = () => unreadable(`${key} must be a string literal or a list of them`);
    for (const at of keysNamed(text, key)) {
      if (at.owner !== "test") throw fail();
      const { values, end } = literalsAt(text, at.at, fail, true);
      if (!/^\s*[,}]/.test(text.slice(end))) throw fail();
      out.push(...values);
      read++;
    }
  }
  if (read !== mentions) throw unreadable("a setup key not written as key: value in test");
  return out.map((entry) => {
    const path = posix.normalize(entry);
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
  return git.run(["show", `${rev}:${path}`]);
}

/** JSON with sorted object keys, so that reordering keys changes nothing. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/** The changed `oracle`, `limits` and `gates` keys of `.sprint/workflow.yaml`, one level down. */
function workflowKeys(git: Git, prefix: string, base: string): string[] {
  const path = `${prefix}.sprint/workflow.yaml`;
  const [before, after] = [base, "HEAD"].map((rev, n) => {
    const label = n === 0 ? "merge base" : "HEAD";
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

/** Each file and key that the judge trusts and that differs between `base` and HEAD. */
export function trustedChanges(git: Git, prefix: string, base: string, baseSha = base): string[] {
  const changed = new Set(
    git.lines(
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--ignore-submodules=none",
      base,
      "HEAD",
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
  // The merge base's, the pull request base's (the one the locked runner loads) and HEAD's.
  for (const [rev, label] of [
    [base, "merge base"],
    [baseSha, "base"],
    ["HEAD", "HEAD"],
  ] as const) {
    const config = RUNNER_CONFIGS.find(
      (c) => fileAt(git, rev, `${prefix}${c}`, label) !== undefined,
    );
    if (config === undefined) continue;
    const text = fileAt(git, rev, `${prefix}${config}`, label) ?? "";
    for (const file of setupFilesOf(text, `${label}: ${config}`)) {
      // Only a regular file is read as listed; no file, a folder or a link fails closed.
      if (
        !/^100(644|755) blob /.test(
          git.lines("ls-tree", "-z", rev, "--", `${prefix}${file}`)[0] ?? "",
        )
      ) {
        throw new Error(
          `${label}: the setup file ${JSON.stringify(file)} of ${config} is not a regular file`,
        );
      }
      name(`${prefix}${file}`, `a setup file of the ${label}'s Vitest configuration`);
    }
  }
  return [
    ...[...named].map(([path, why]) => `${JSON.stringify(path)} (${why})`),
    ...workflowKeys(git, prefix, base),
  ];
}
