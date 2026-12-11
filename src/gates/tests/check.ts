// `spl check tests` (S-022 AC1): proves from a Vitest JSON report that every test of every locked
// acceptance test file ran and passed, so that a change to the test runner cannot hide them.
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import { Git, oracleFolders } from "../dod/oracle.js";
import { readConfig } from "../pr/check.js";
import { literalTitles } from "./titles.js";

/** Vitest's default `include`, used when the base has no runner configuration or no `include`. */
export const VITEST_DEFAULT_INCLUDE = ["**/*.{test,spec}.?(c|m)[jt]s?(x)"];
/** The runner configuration files Vitest looks for, in its order. */
export const RUNNER_CONFIGS = ["ts", "mts", "cts", "js", "mjs", "cjs"].map(
  (ext) => `vitest.config.${ext}`,
);

export interface TestsVerdict {
  ok: boolean;
  details: string[];
}

interface Assertion {
  title: string;
  ancestorTitles: string[];
  status: string;
}
interface FileResult {
  name: string;
  status: string;
  assertionResults: Assertion[];
}

/** Options whose own `include` is not the test pattern; an `include` they hold is skipped. */
const OTHER_INCLUDES = new Set(["coverage", "optimizeDeps", "typecheck", "benchmark", "deps"]);

/**
 * Each `name:` key in `text` (`include` by default), with the key of the object that holds it
 * (`test` for `test: { include }`; undefined when no key names that object). Strings and comments
 * are skipped.
 */
export function keysNamed(
  text: string,
  name = "include",
): { at: number; owner: string | undefined }[] {
  const out: { at: number; owner: string | undefined }[] = [];
  const owners: (string | undefined)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? "";
    if (c === '"' || c === "'" || c === "`") {
      const at = i;
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      // A quoted key: "include": [...].
      if (text.slice(at + 1, i) === name && /^\s*:/.test(text.slice(i + 1, i + 40))) {
        out.push({ at: i, owner: owners[owners.length - 1] });
      }
    } else if (text.startsWith("//", i)) {
      i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
    } else if (text.startsWith("/*", i)) {
      i = text.indexOf("*/", i) < 0 ? text.length : text.indexOf("*/", i) + 1;
    } else if (c === "{") {
      owners.push(/([A-Za-z_$][\w$]*)["']?\s*:\s*$/.exec(text.slice(Math.max(0, i - 200), i))?.[1]);
    } else if (c === "}") {
      owners.pop();
    } else if (
      text.startsWith(name, i) &&
      /^\s*:/.test(text.slice(i + name.length, i + name.length + 40)) &&
      !/[\w$.]/.test(text[i - 1] ?? "")
    ) {
      out.push({ at: i, owner: owners[owners.length - 1] });
    }
  }
  return out;
}

/**
 * The string literals of the test `include:` list in a runner configuration's text, which is read
 * and never run, with a leading `./` removed as Vitest does. No test `include:` means Vitest's
 * default; an `include:` of `coverage` and the like is skipped; anything else than one list of plain
 * string literals in `test: { ... }` throws, since the pattern cannot then be known.
 */
export function includeOf(text: string, name: string): string[] {
  const fail = () => new Error(`the base's ${name}: include must be one list of string literals`);
  const keys = keysNamed(text).filter((k) => !OTHER_INCLUDES.has(k.owner ?? ""));
  if (keys.length === 0) return VITEST_DEFAULT_INCLUDE;
  const [key] = keys;
  if (keys.length > 1 || key === undefined || key.owner !== "test") throw fail();
  return literalsAt(text, key.at, fail, false).values;
}

/**
 * The string literals of the value of the key at `at`: one non-empty list of them, or with `single`
 * also one string literal or an empty list; a leading `./` is removed as Vitest does. Anything else
 * throws `fail()`. `end` is the index just after the value.
 */
export function literalsAt(
  text: string,
  at: number,
  fail: () => Error,
  single: boolean,
): { values: string[]; end: number } {
  let i = text.indexOf(":", at) + 1;
  const skip = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const literal = () => {
    const quote = text[i];
    if (quote !== '"' && quote !== "'") throw fail();
    const end = text.indexOf(quote, i + 1);
    const value = text.slice(i + 1, end);
    if (end < 0 || /[\\\n]/.test(value) || value === "") throw fail();
    i = end + 1;
    return value.replace(/^(\.\/)+/, "");
  };
  skip();
  if (single && text[i] !== "[") return { values: [literal()], end: i };
  if (text[i] !== "[") throw fail();
  i++;
  const out: string[] = [];
  for (;;) {
    skip();
    if (text[i] === "]" && (out.length > 0 || single)) return { values: out, end: i + 1 };
    out.push(literal());
    skip();
    if (text[i] === ",") i++;
    else if (text[i] !== "]") throw fail();
  }
}

/** The `include` patterns of the runner configuration at `rev`, relative to the project. */
export function runnerPatterns(git: Git, prefix: string, rev: string): string[] {
  for (const name of RUNNER_CONFIGS) {
    const path = `${prefix}${name}`;
    const entry = git.lines("ls-tree", "-z", rev, "--", path)[0];
    if (entry === undefined) continue;
    if (!/^100(644|755) blob /.test(entry)) {
      throw new Error(`the base's ${name} is not a regular file`);
    }
    return includeOf(git.run(["show", `${rev}:${path}`]), name);
  }
  return VITEST_DEFAULT_INCLUDE;
}

function fileResults(text: string): FileResult[] {
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch (err) {
    throw new Error(`the report is not JSON: ${(err as Error).message.split("\n")[0]}`);
  }
  const results: unknown = Object(report).testResults;
  if (!Array.isArray(results)) throw new Error("the report has no testResults list");
  const isString = (v: unknown) => typeof v === "string";
  return results.map((r: unknown, index) => {
    const file = Object(r);
    const tests: unknown = file.assertionResults;
    const fine =
      isString(file.name) &&
      isString(file.status) &&
      Array.isArray(tests) &&
      tests.every(
        (t: unknown) =>
          isString(Object(t).title) &&
          isString(Object(t).status) &&
          (Object(t).ancestorTitles === undefined ||
            (Array.isArray(Object(t).ancestorTitles) && Object(t).ancestorTitles.every(isString))),
      );
    if (!fine) throw new Error(`the report's testResults[${index}] is not a Vitest file result`);
    return {
      name: file.name,
      status: file.status,
      assertionResults: (tests as Assertion[]).map((t) => ({
        title: t.title,
        status: t.status,
        ancestorTitles: t.ancestorTitles ?? [],
      })),
    };
  });
}

const realpath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/** Checks the report at `reportPath` against the locked test files of the project at `dir`. */
export function checkLockedTests(
  dir: string,
  reportPath: string,
  baseRev: string,
  headRev = "HEAD",
): TestsVerdict {
  if (typeof matchesGlob !== "function") throw new Error("Node 22.5 or later is needed");
  const root = resolve(dir);
  const [top = "", prefix = "", shallow] = new Git(root)
    .run(["rev-parse", "--show-toplevel", "--show-prefix", "--is-shallow-repository"])
    .split("\n");
  if (shallow !== "false") throw new Error("shallow clone: check out with full history");
  const git = new Git(top);
  let base: string;
  try {
    base = git.run(["rev-parse", "--verify", "--quiet", "--end-of-options", `${baseRev}^{commit}`]);
  } catch {
    throw new Error(`the base commit ${JSON.stringify(baseRev)} is not in this clone`);
  }
  base = base.trim();
  // The pull request head by its sha when given, so that code that moves HEAD changes nothing.
  let head: string;
  try {
    head = git.run(["rev-parse", "--verify", "--quiet", "--end-of-options", `${headRev}^{commit}`]);
  } catch {
    throw new Error(`the head commit ${JSON.stringify(headRev)} is not in this clone`);
  }
  head = head.trim();
  const results = fileResults(readFileSync(reportPath, "utf8"));

  const folders = oracleFolders(readConfig(git, prefix, base, head).patterns, prefix);
  const patterns = runnerPatterns(git, prefix, base);
  const lockedAt = (rev: string) =>
    git
      .lines("ls-tree", "-r", "-z", "--name-only", rev, "--", ...folders)
      .map((path) => path.slice(prefix.length))
      .filter((path) => patterns.some((p) => matchesGlob(path, p)))
      .sort();
  const locked = lockedAt(head);
  // S-054 AC3: when the head locks fewer files than the merge base under the base's `include`,
  // each file that the merge base locks and the head does not.
  const before = lockedAt(git.run(["merge-base", base, head]).trim());
  const dropped = before.length > locked.length ? before.filter((p) => !locked.includes(p)) : [];

  const roots = [...new Set([root, realpath(root) ?? root])];
  const keyOf = (name: string): string | undefined => {
    const full = isAbsolute(name) ? name : resolve(root, name);
    for (const candidate of [full, realpath(full)]) {
      for (const r of roots) {
        const rel = candidate === undefined ? ".." : relative(r, candidate);
        if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel))
          return rel.split(sep).join("/");
      }
    }
    return undefined;
  };
  const byFile = new Map<string, FileResult[]>();
  for (const result of results) {
    const key = keyOf(result.name);
    if (key !== undefined) byFile.set(key, [...(byFile.get(key) ?? []), result]);
  }

  const problems = dropped.map(
    (path) => `${JSON.stringify(path)}: locked at the merge base, not at the head`,
  );
  let passed = 0;
  for (const path of locked) {
    const shown = JSON.stringify(path);
    const entries = byFile.get(path) ?? [];
    if (entries.length === 0) {
      problems.push(`${shown}: missing from the report`);
      continue;
    }
    for (const e of entries) {
      if (e.status !== "passed") problems.push(`${shown}: status ${e.status}`);
    }
    if (entries.every((e) => e.assertionResults.length === 0)) {
      problems.push(`${shown}: no tests`);
    }
    const passedTitles = new Map<string, number>();
    for (const t of entries.flatMap((e) => e.assertionResults)) {
      if (t.status === "passed") {
        passed++;
        passedTitles.set(t.title, (passedTitles.get(t.title) ?? 0) + 1);
      } else {
        const title = [...t.ancestorTitles, t.title].map((s) => JSON.stringify(s)).join(" > ");
        problems.push(`${shown} > ${title}: ${t.status}`);
      }
    }
    // S-046 AC5: each literal title of the file, read from the head commit, passed as often as
    // the file writes it.
    const wanted = new Map<string, number>();
    for (const title of literalTitles(git.run(["show", `${head}:${prefix}${path}`]))) {
      wanted.set(title, (wanted.get(title) ?? 0) + 1);
    }
    for (const [title, count] of wanted) {
      const got = passedTitles.get(title) ?? 0;
      if (got < count) {
        problems.push(
          `${shown} > ${JSON.stringify(title)}: written ${count} time(s), passed ${got} time(s) in the report`,
        );
      }
    }
  }
  if (problems.length > 0) {
    return {
      ok: false,
      details: [
        `locked tests that did not all run and pass (${locked.length} locked files):`,
        ...problems,
      ],
    };
  }
  if (locked.length === 0) return { ok: true, details: ["no locked test file at HEAD"] };
  return {
    ok: true,
    details: [`every test of the ${locked.length} locked test files passed (${passed} tests)`],
  };
}
