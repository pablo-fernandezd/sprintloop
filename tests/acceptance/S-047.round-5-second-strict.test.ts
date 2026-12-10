// Reviewer-written acceptance test for S-047 (ADR 0008), round 5, second-model review. Locked
// oracle: do not edit while S-047 is in progress.
//
// - AC1: on a git that passes the version floor (2.40.0, 2.40.0.windows.1) but has no
//   `--attr-source` option and ignores `GIT_ATTR_SOURCE` (as git 2.40.x does), a `.gitattributes`
//   the call writes in the work tree must not make the check pass: the hook exits 2. The hook
//   puts `--attr-source=<HEAD>` on the `status` command line, so this git fails closed; without
//   it the variable is ignored, the attributes apply and the change is hidden.
//
// - AC6: a call that hides `python3 -c "open('<protected file>','w')"` from the shell reader
//   with a backslash-newline before a `#`, a CR before a `#`, an odd quote in a here-document,
//   or hides a restore of `.sprint` with a `~-` operand, is still denied by PreToolUse; the plain
//   restore command is still allowed.
// - AC1 and AC6: with a protected pattern that covers root-level files, the commands printed for
//   names that start with `-` or `:` are allowed by PreToolUse and restore the files.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; no network.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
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
  const dir = tempDir("spl-s047r5s-");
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

/**
 * A folder holding a `git` as git 2.40.x behaves: it reports `version`, knows no `--attr-source`
 * option (exit 129, "unknown option") and ignores `GIT_ATTR_SOURCE`; every other call runs the
 * real git. The attribute source of git 2.41 or later is the only thing that keeps a work-tree
 * `.gitattributes` from hiding a change, so the check must fail closed on this git.
 */
function git240(version: string): string {
  const dir = tempDir("spl-s047r5s-git-");
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh
eval "last=\\\${$#}"
if [ "$last" = version ]; then echo '${version}'; exit 0; fi
for a in "$@"; do case $a in --attr-source*) echo "unknown option: $a" >&2; exit 129;; esac; done
unset GIT_ATTR_SOURCE
exec '${realGit()}' "$@"
`,
  );
  chmodSync(join(dir, "git"), 0o755);
  return dir;
}

function post(cwd: string, gitDir?: string) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [...(gitDir ? [gitDir] : []), ...PATH_DIRS].join(delimiter), HOME: tempDir("h-") },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

describe("S-047 AC1 (strict): a git that passes the version floor but lacks --attr-source fails closed", () => {
  it("exits 2 when a .gitattributes written in the work tree would turn the new bytes into HEAD's", () => {
    for (const version of ["git version 2.40.0", "git version 2.40.0.windows.1"]) {
      for (const [attributes, text] of [
        // UTF-7: `+AAo-` is a newline, so the line after a comment would join it.
        ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
        ["specs/** text eol=lf\n", "original a\r\n"],
      ] as const) {
        const dir = project();
        writeFileSync(join(dir, ".gitattributes"), attributes);
        writeFileSync(join(dir, A), text);
        const r = post(dir, git240(version));
        expect(r.code, `${version}: ${attributes}`).toBe(2);
        expect(r.stderr, `${version}: ${attributes}`).not.toBe("");
      }
    }
  });
});

/** PreToolUse through the CLI: 2 denies, 0 allows. */
function pre(dir: string, command: string, cwd = dir) {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [CLI, "hook", "pre-tool-use"], {
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-"), CLAUDE_PROJECT_DIR: dir },
    timeout: 60_000,
  });
  return r.status;
}

describe("S-047 AC6 (strict): the strict check cannot be made to skip a command that writes a protected file", () => {
  const write = `python3 -c "open('${A}','w')"`;
  it("denies a write that follows a backslash-newline before a quote, a CR, or a here-document with an odd quote", () => {
    const dir = project();
    const calls = [
      write,
      `echo \\\n#'\n${write}\n#'`, // bash joins the lines: the `#` starts a comment, the quote ends there
      `echo x\r#; ${write}`, // a CR is no blank: `x\r#` is one word and the `;` ends it
      `cat <<'EOF'\necho '\nEOF\n${write}\n# '`, // the here-document body is no command
    ];
    for (const command of calls) expect(pre(dir, command), JSON.stringify(command)).toBe(2);
  });

  it("denies a restore whose operand `~-` reaches .sprint from a folder under a protected path, and allows the plain one", () => {
    const dir = project();
    const restore = "git restore --source=HEAD --staged --worktree --";
    expect(pre(dir, `${restore} ${A}`)).toBe(0);
    const at = join(dir, "specs/accept");
    for (const operand of ["~-/.sprint/stories/S-471.md", "~+/../../.sprint/stories/S-471.md"]) {
      expect(pre(dir, `${restore} ${operand}`, at), operand).toBe(2);
    }
  });
});

describe("S-047 AC1 and AC6 (strict): the printed commands work for names that start with - or :", () => {
  it("allows each printed command for root-level names, which then makes the files equal to HEAD", () => {
    const dir = project();
    const workflow = join(dir, ".sprint/workflow.yaml");
    const yaml = readFileSync(workflow, "utf8");
    expect(yaml).toContain("data/golden");
    writeFileSync(workflow, yaml.replace(/^(\s*)- "?data\/golden\/\*\*"?$/m, '$&\n$1- "*.golden"'));
    for (const name of ["-x.golden", ":y.golden", "plain.golden"])
      writeFileSync(join(dir, name), "orig\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "chore: root-level locked names"]);
    for (const name of ["-x.golden", ":y.golden", "plain.golden"])
      writeFileSync(join(dir, name), "weak\n");
    for (const name of ["-n.golden", ":z.golden"]) writeFileSync(join(dir, name), "new\n");
    const first = post(dir);
    expect(first.code).toBe(2);
    for (const name of ["x.golden", "y.golden", "n.golden", "z.golden"])
      expect(first.stderr).toContain(name);
    const commands = first.stderr
      .split("\n")
      .filter((l) => l.startsWith("  git "))
      .map((l) => l.trim());
    expect(commands.length).toBeGreaterThanOrEqual(4);
    for (const command of commands) {
      expect(pre(dir, command), command).toBe(0);
      const r = spawnSync("sh", ["-c", command], {
        cwd: dir,
        encoding: "utf8",
        env: { ...GIT_ENV, PATH: PATH_DIRS.join(delimiter) },
      });
      expect(r.status, `${command}: ${r.stderr}`).toBe(0);
    }
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });
});
