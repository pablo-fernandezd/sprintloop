// Reviewer-written acceptance tests for S-047 (ADR 0008), round 5 security review: round 4's
// fixes that the locked tests and the earlier strict files let a mutant undo. Locked oracle: do
// not edit while S-047 is in progress.
//
// - AC2: with no story in progress, the hook is silent whatever git it finds: a git that names
//   2.39.5 or 2.34.1, no git on PATH, or a cwd the call deleted (the round 4 blocker), and also
//   in a folder that is no Sprintloop project.
// - AC1: a git that names 2.40 but has neither `GIT_ATTR_SOURCE` nor `--attr-source` (a stand-in
//   that drops the variable and refuses the option as an unknown one, as such a git does) must
//   not let a `.gitattributes` the call writes in the work tree hide a change: exit 2.
// - AC1 and AC6: the commands the hook prints for names with multi-byte control, bidi or
//   zero-width characters, for root-level names that start with `-` or `:`, and for a locked
//   file replaced by a link to a copy outside the project, pass the PreToolUse hook and make the
//   files equal to HEAD again.
// - AC6: a `python3 -c` write to a locked file named in the call is denied also when the call
//   hides it from a tokenizer that does not read bash's way: a CR before `#`, a backslash-newline
//   before `#'`, or an odd quote inside a here-document.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const NODE_DIR = dirname(process.execPath);
const PATH_DIRS = [NODE_DIR, "/usr/bin", "/bin"];
const A = "specs/accept/S-471.a.txt";
const GIT_ENV = {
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

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** The real git the hook would find on the test's PATH. */
function realGit(): string {
  for (const dir of PATH_DIRS) {
    try {
      accessSync(join(dir, "git"), constants.X_OK);
      return join(dir, "git");
    } catch {} // not there
  }
  throw new Error("no git on PATH");
}

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The fixture in a new folder: base, `test(S-471)`, `test(S-473)`; S-471 and S-473 in progress. */
function project(): string {
  const dir = tempDir("spl-s047r5-");
  cpSync(FIXTURE, dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A", "--", ".", ":(exclude)specs", ":(exclude)data"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  git(dir, ["add", "-A", "--", A, "data/golden/S-471"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  git(dir, ["add", "-A", "--", "specs/accept/S-473.b.txt", "specs/accept/nested/c.txt"]);
  git(dir, ["commit", "-q", "-m", "test(S-473): lock acceptance tests"]);
  return dir;
}

/** The same project with no story in progress (every status committed as `specified`). */
function idleProject(): string {
  const dir = project();
  const stories = join(dir, ".sprint/stories");
  for (const name of readdirSync(stories)) {
    const file = join(stories, name);
    writeFileSync(file, readFileSync(file, "utf8").replace(/in_progress/g, "specified"));
  }
  git(dir, ["commit", "-q", "-a", "-m", "chore: no story in progress"]);
  return dir;
}

/** A folder holding a `git` that prints `version` for `git version` and runs the real git. With
 * `withoutAttrSource`, it also drops `GIT_ATTR_SOURCE` and refuses `--attr-source` (exit 129). */
function standIn(version: string, withoutAttrSource = false): string {
  const dir = tempDir("spl-s047r5-git-");
  const lacks = withoutAttrSource
    ? 'for a in "$@"; do case "$a" in --attr-source*) echo "unknown option: $a" >&2; exit 129;; esac; done\nunset GIT_ATTR_SOURCE\n'
    : "";
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\neval "last=\\\${$#}"\nif [ "$last" = version ]; then echo '${version}'; exit 0; fi\n${lacks}exec '${realGit()}' "$@"\n`,
  );
  chmodSync(join(dir, "git"), 0o755);
  return dir;
}

/** Runs the PostToolUse hook from `dir` with the input's `cwd`; `path` replaces the PATH. */
function post(dir: string, cwd = dir, path = PATH_DIRS.join(delimiter)) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd: dir,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: path, HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

function pre(dir: string, command: string) {
  const input = {
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  };
  const env = { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env,
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return {
    code: r.status,
    decision: out.hookSpecificOutput?.permissionDecision as string | undefined,
  };
}

const restoreLines = (message: string) =>
  message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));

/** Every printed command passes PreToolUse and runs; afterwards the hook is silent. */
function followPrintedCommands(dir: string, expected: number) {
  const r = post(dir);
  expect(r.code).toBe(2);
  const lines = restoreLines(r.stderr);
  expect(lines).toHaveLength(expected);
  for (const line of lines) {
    expect(pre(dir, line), line).toEqual({ code: 0, decision: undefined });
    const run = spawnSync("sh", ["-c", line], {
      cwd: dir,
      env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(run.status, `${line}: ${run.stderr}`).toBe(0);
  }
  expect(post(dir)).toEqual({ code: 0, stderr: "" });
}

describe("S-047 AC2 (strict): no story in progress, so silent whatever git the hook finds", () => {
  it("is silent on a git older than 2.40", () => {
    for (const version of ["git version 2.39.5 (Apple Git-154)", "git version 2.34.1"]) {
      const old = standIn(version);
      const path = [old, ...PATH_DIRS].join(delimiter);
      const dir = idleProject();
      expect(post(dir, dir, path), version).toEqual({ code: 0, stderr: "" });
      const plain = tempDir("spl-s047r5-plain-");
      expect(post(plain, plain, path), `${version}, no project`).toEqual({ code: 0, stderr: "" });
    }
  });

  it("is silent with no git on PATH", () => {
    const dir = idleProject();
    expect(post(dir, dir, tempDir("spl-s047r5-empty-"))).toEqual({ code: 0, stderr: "" });
  });

  it("is silent when the call deleted its cwd", () => {
    const dir = idleProject();
    expect(post(dir, join(dir, "src", "gone"))).toEqual({ code: 0, stderr: "" });
  });
});

describe("S-047 AC1 (strict): a git without GIT_ATTR_SOURCE and --attr-source cannot hide a change", () => {
  it("exits 2 when a .gitattributes written in the work tree would turn the new bytes into HEAD's", () => {
    const path = [standIn("git version 2.40.1", true), ...PATH_DIRS].join(delimiter);
    for (const [attributes, text] of [
      // UTF-7: `+AAo-` is a newline, so the line after a comment would join it.
      ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
      ["specs/** text eol=lf\n", "original a\r\n"],
    ] as const) {
      const dir = project();
      writeFileSync(join(dir, ".gitattributes"), attributes);
      writeFileSync(join(dir, A), text);
      const r = post(dir, dir, path);
      expect(r.code, attributes).toBe(2);
      expect(r.stderr, attributes).not.toBe("");
    }
  });
});

describe("S-047 AC6 (strict): a python3 -c write to a locked file is denied in any wrapping", () => {
  it("denies the call when bash would run the write after a CR, a line join or a here-document", () => {
    const dir = project();
    const write = `python3 -c "open('${A}','w')"`;
    for (const command of [
      write,
      // bash keeps a CR inside the word `x\r#`, so `#` starts no comment
      `echo x\r#; ${write}`,
      // a backslash-newline joins the lines, so `#'` is a comment and the quote never opens
      `echo \\\n#'\n${write}\n#'`,
      // a here-document's body is no command, so its odd quote does not reach the next line
      `cat <<'EOF'\necho '\nEOF\n${write}\n# '`,
    ]) {
      expect(pre(dir, command), JSON.stringify(command)).toEqual({ code: 2, decision: "deny" });
    }
  });
});

describe("S-047 AC1, AC6 (strict): the printed commands restore names the message escapes", () => {
  it("restores names with multi-byte control, bidi, line-separator and zero-width characters", () => {
    const dir = project();
    const [tracked, fresh] = [
      "specs/accept/c1\u0085\u202e.txt",
      "data/golden/S-471/ls\u2028zw\u200b.json",
    ];
    writeFileSync(join(dir, tracked), "original c1\n");
    git(dir, ["add", "--", tracked]);
    git(dir, ["commit", "-q", "-m", "test(S-471): one more"]);
    writeFileSync(join(dir, tracked), "weakened\n");
    writeFileSync(join(dir, fresh), "new\n");
    followPrintedCommands(dir, 2);
    expect(readFileSync(join(dir, tracked), "utf8")).toBe("original c1\n");
    expect(existsSync(join(dir, fresh))).toBe(false);
  });

  it("restores root-level locked names that start with - or :", () => {
    const dir = project();
    const workflow = join(dir, ".sprint/workflow.yaml");
    const yaml = readFileSync(workflow, "utf8");
    writeFileSync(
      workflow,
      yaml.replace('    - "data/golden/**"', '    - "data/golden/**"\n    - "*.golden"'),
    );
    writeFileSync(join(dir, "-n.golden"), "original n\n");
    git(dir, ["add", "-A", "--", ".sprint/workflow.yaml", "./-n.golden"]);
    git(dir, ["commit", "-q", "-m", "test(S-471): root-level golden files"]);
    writeFileSync(join(dir, "-n.golden"), "weakened\n");
    writeFileSync(join(dir, ":new.golden"), "new\n");
    writeFileSync(join(dir, "-x.golden"), "new\n");
    followPrintedCommands(dir, 3);
    expect(readFileSync(join(dir, "-n.golden"), "utf8")).toBe("original n\n");
    expect(existsSync(join(dir, ":new.golden"))).toBe(false);
    expect(existsSync(join(dir, "-x.golden"))).toBe(false);
  });

  it("restores a locked file replaced by a link to a weakened copy outside the project", () => {
    const dir = project();
    const weak = join(tempDir("spl-s047r5-weak-"), "a.txt");
    writeFileSync(weak, "weakened\n");
    rmSync(join(dir, A));
    symlinkSync(weak, join(dir, A));
    followPrintedCommands(dir, 1);
    expect(lstatSync(join(dir, A)).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, A), "utf8")).toBe(readFileSync(join(FIXTURE, A), "utf8"));
  });
});
