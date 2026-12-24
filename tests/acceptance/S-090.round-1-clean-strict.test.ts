// S-090, stricter tests by the clean-context reviewer (ADR 0008): a symlink in a result that is not
// the largest, and a result with few lines of code and many that do not count (AC1); the locked files
// of every result, whichever merge base the event names; the packages of the test runner that the
// `workflow` notice lists when a result removes one, or holds a lockfile that does not parse (AC2);
// and the line `merge` when git cannot read the tree of a merge base (AC3).
// Locked oracle: do not edit after its commit.
//
// Each test builds a git repository offline, with two merge bases: `main` and `topic`, the pull
// request's branch, have each merged a commit of the other, and `main` took both changes back.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const SLOW = 120_000;
const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s090-")));
  dirs.push(dir);
  return dir;
}
/** Runs git at `minute`, so that no id or order depends on the clock. */
function at(dir: string, minute: number, ...args: string[]): string {
  const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  const env = { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
const git = (dir: string, ...args: string[]) => at(dir, 59, ...args);

/** Files by path: a text, a link to another file, or null for no such file. */
type Files = Record<string, string | { to: string } | null>;
function commit(dir: string, minute: number, files: Files): string {
  for (const [path, file] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { force: true });
    if (file === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    if (typeof file === "string") writeFileSync(full, file);
    else symlinkSync(file.to, full);
  }
  at(dir, minute, "add", "-A");
  at(dir, minute, "commit", "-q", "--allow-empty", "-m", "feat(S-041): files");
  return git(dir, "rev-parse", "HEAD");
}

const PROJECT: Files = {
  ".sprint/workflow.yaml":
    'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n',
  ".sprint/stories/S-041.md": '---\nid: S-041\ntitle: "Fixture"\n---\n',
  "src/own.ts": "own\n",
};
/**
 * `main` starts with `start`, `topic` commits `mine` and `main` `theirs`, each merges the other's
 * commit, `main` writes `start` again, and `topic` commits `last`. `topic` is checked out.
 */
function crossed(start: Files, mine: Files, theirs: Files, last: Files) {
  const dir = temp();
  at(dir, 0, "init", "-q", "-b", "main");
  commit(dir, 1, { ...PROJECT, ...start });
  git(dir, "checkout", "-q", "-b", "topic");
  const ours = commit(dir, 5, mine);
  git(dir, "checkout", "-q", "main");
  const other = commit(dir, 10, theirs);
  at(dir, 20, "merge", "-q", "--no-ff", "-m", "Merge", ours);
  git(dir, "checkout", "-q", "topic");
  at(dir, 21, "merge", "-q", "--no-ff", "-m", "Merge", other);
  git(dir, "checkout", "-q", "main");
  commit(dir, 40, start);
  git(dir, "checkout", "-q", "topic");
  commit(dir, 41, last);
  const bases = git(dir, "merge-base", "--all", "main", "HEAD").split("\n");
  expect(bases.sort()).toEqual([ours, other].sort());
  return { dir, mine: ours, theirs: other };
}

/** Runs the check on HEAD, with `base.sha` at a merge base, and returns the lines of each gate. */
function check(dir: string, baseSha: string) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: [],
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const lines = r.stdout.split("\n").filter((line) => line !== "");
  const gate = (name: string) => {
    const start = lines.findIndex((line) => line.slice(2).startsWith(`${name}: `));
    if (start < 0) return [];
    const end = lines.findIndex((line, i) => i > start && !line.startsWith("    "));
    return lines.slice(start, end < 0 ? undefined : end);
  };
  return { status: r.status, out: r.stdout + r.stderr, gate };
}

describe("S-090 AC1: the size gate, with a small result and a large one", () => {
  it(
    "prints the largest count of code and fails for a symlink in the other result",
    () => {
      const small: Files = { "src/link": { to: "own.ts" }, "docs/small.md": "docs\n".repeat(50) };
      const large: Files = { "src/large.ts": "large\n".repeat(5) };
      const none = { "src/link": null, "docs/small.md": null, "src/large.ts": null };
      for (const [mine, theirs] of [
        [small, large],
        [large, small],
      ] as const) {
        const { dir, ...bases } = crossed(none, mine, theirs, { "src/own.ts": "changed\n" });
        const r = check(dir, bases.mine);
        const size = r.gate("size");
        // The five lines, and the line of the branch's own change, one out and one in.
        expect(size[0], r.out).toMatch(/^✗ size: 7 changed lines of code \(limit 600: /);
        expect(size.slice(1), r.out).toEqual([
          expect.stringMatching(/^ {4}0 changed lines not counted /),
          expect.stringMatching(/^ {6}"src\/link" \(a symlink /),
        ]);
        expect(r.gate("merge")).toEqual([]);
        expect(r.status).toBe(1);
      }
    },
    SLOW,
  );
});

describe("S-090 AC2: the locked files of every result", () => {
  it(
    "lists them whichever merge base the event names",
    () => {
      const [one, two] = ["tests/acceptance/help-one.ts", "tests/acceptance/help-two.ts"];
      const { dir, ...bases } = crossed(
        { [one]: "one\n", [two]: "two\n" },
        { [one]: "topic\n" },
        { [two]: "main\n" },
        { "src/own.ts": "changed\n" },
      );
      for (const baseSha of [bases.mine, bases.theirs]) {
        const r = check(dir, baseSha);
        const oracle = r.gate("oracle");
        expect(oracle[0], r.out).toMatch(/^✗ oracle: locked files changed without the label /);
        expect(oracle.slice(1).map((line) => line.trim().split(" ")[0])).toEqual([
          `"${one}"`,
          `"${two}"`,
        ]);
        expect(r.gate("merge")).toEqual([]);
        expect(r.status).toBe(1);
      }
    },
    SLOW,
  );
});

const LOCK = "package-lock.json";
/** A lockfile with one line for each package, and a last line. */
const lock = (versions: Record<string, string>, last = "") => {
  const line = ([name, version]: [string, string]) => {
    const file = `${name.replace(/^.*\//, "")}-${version}.tgz`;
    const resolved = `https://registry.npmjs.org/${name}/-/${file}`;
    const entry = { version, resolved, integrity: `sha512-${"A".repeat(86)}==` };
    return `"node_modules/${name}": ${JSON.stringify(entry)},\n\n\n`;
  };
  const root = `"": {}\n`;
  return `{\n"lockfileVersion": 3,\n"packages": {\n${Object.entries(versions).map(line).join("")}${root}}\n}\n\n\n${last}`;
};
const ALL = { vitest: "1.0.0", a: "1.0.0", vite: "1.0.0", b: "1.0.0", "@vitest/runner": "1.0.0" };
const { vite: _vite, ...NO_VITE } = ALL;
const { "@vitest/runner": _runner, ...NO_RUNNER } = ALL;
const NEWER = { ...ALL, vitest: "2.0.0" };
const packages = (lines: string[]) =>
  lines.filter((line) => line.includes(`${LOCK}: node_modules/`)).sort();

describe("S-090 AC2: the packages of the test runner in every result", () => {
  it(
    "lists once a package that one of the results removes",
    () => {
      const { dir, ...bases } = crossed(
        { [LOCK]: lock(ALL) },
        { [LOCK]: lock(NO_VITE) },
        { [LOCK]: lock(NO_RUNNER) },
        { "src/own.ts": "changed\n" },
      );
      for (const baseSha of [bases.mine, bases.theirs]) {
        const r = check(dir, baseSha);
        expect(packages(r.gate("workflow")), r.out).toEqual([
          `      "${LOCK}: node_modules/@vitest/runner" (removed)`,
          `      "${LOCK}: node_modules/vite" (removed)`,
        ]);
        expect(r.gate("merge")).toEqual([]);
        expect(r.status).toBe(0);
      }
    },
    SLOW,
  );

  it(
    "lists what one result changes when the lockfile of another one does not parse",
    () => {
      const { dir, mine } = crossed(
        { [LOCK]: lock(ALL) },
        { [LOCK]: lock(ALL, "}\n") },
        { "docs/theirs.md": "theirs\n" },
        { [LOCK]: lock(NEWER, "}\n") },
      );
      const r = check(dir, mine);
      expect(packages(r.gate("workflow")), r.out).toEqual([
        `      "${LOCK}: node_modules/vitest" (changed)`,
      ]);
      expect(r.gate("workflow").filter((line) => /does not parse/.test(line))).not.toEqual([]);
      expect(r.gate("merge")).toEqual([]);
    },
    SLOW,
  );
});

describe("S-090 AC3: a merge base whose tree git cannot read", () => {
  it(
    "says that the merge was not made, and why, and judges the other",
    () => {
      const { dir, mine, theirs } = crossed(
        { "src/one.ts": "one\n", "src/two.ts": "two\n" },
        { "src/one.ts": "topic\n" },
        { "src/two.ts": "main\n" },
        { "src/own.ts": "changed\n" },
      );
      const tree = git(dir, "rev-parse", `${theirs}^{tree}`);
      const folder = join(dir, ".git/objects", tree.slice(0, 2));
      expect(readdirSync(folder)).toContain(tree.slice(2));
      unlinkSync(join(folder, tree.slice(2)));
      const r = check(dir, mine);
      const lines = r.gate("merge");
      expect(lines[0], r.out).toMatch(/^! merge: .*not (?:be )?made/);
      expect(lines.join("\n")).toMatch(new RegExp(`${tree}|${theirs}`));
      expect(lines.join("\n")).not.toMatch(/merge's result was not used/);
      // The merge from the other base puts back that commit's line, next to the branch's own.
      expect(r.gate("size")[0], r.out).toMatch(/^✓ size: 4 changed lines of code/);
    },
    SLOW,
  );
});
