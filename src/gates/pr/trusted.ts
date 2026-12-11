// S-054 AC2: what a pull request changes in the files and keys that the judge reads from the base
// to judge the pull requests after it: the Vitest configuration and its setup files, .nvmrc, and
// the oracle, limits and gates keys of .sprint/workflow.yaml.
import { parse } from "yaml";
import type { Git } from "../dod/oracle.js";
import { keysNamed, literalsAt, RUNNER_CONFIGS } from "../tests/check.js";

export const TRUST_LABEL = "judge-change-approved";
const WORKFLOW_KEYS = ["oracle", "limits", "gates"];

/** The `setupFiles` and `globalSetup` entries of a Vitest configuration's text, read, never run. */
export function setupFilesOf(text: string, name: string): string[] {
  const out: string[] = [];
  for (const key of ["setupFiles", "globalSetup"]) {
    const fail = () => new Error(`${name}: ${key} must be a string literal or a list of them`);
    for (const at of keysNamed(text, key)) {
      if (at.owner !== "test") throw fail();
      out.push(...literalsAt(text, at.at, fail, true));
    }
  }
  for (const path of out) {
    if (path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error(`${name}: the setup file ${JSON.stringify(path)} is outside the project`);
    }
  }
  return out;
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
export function trustedChanges(git: Git, prefix: string, base: string): string[] {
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
  for (const [rev, label] of [
    [base, "merge base"],
    ["HEAD", "HEAD"],
  ] as const) {
    const config = RUNNER_CONFIGS.find(
      (c) => fileAt(git, rev, `${prefix}${c}`, label) !== undefined,
    );
    if (config === undefined) continue;
    const text = fileAt(git, rev, `${prefix}${config}`, label) ?? "";
    for (const file of setupFilesOf(text, `${label}: ${config}`)) {
      name(`${prefix}${file}`, `a setup file of the ${label}'s Vitest configuration`);
    }
  }
  return [
    ...[...named].map(([path, why]) => `${JSON.stringify(path)} (${why})`),
    ...workflowKeys(git, prefix, base),
  ];
}
