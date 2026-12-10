// Reviewer-written acceptance tests for S-047 (ADR 0008), round 5 clean-context review: round 4's
// fixes that the locked tests and the earlier strict files let a mutant undo. Locked oracle: do not
// edit while S-047 is in progress.
//
// - AC2: the git version check (or the lookup of git) done before the hook knows that a story is
//   in progress, or run in the input cwd, blocks every call of an idle project on old git, with no
//   git, or in a folder the call deleted (round 4's B1). AC2 requires silence there.
// - AC6: a here-document, a carriage return or a backslash-newline read differently from bash
//   hides a `python3 -c` that writes a locked file from the strict check.
// - AC1, AC5: the printed command for a locked file replaced by a link, or for a root-level name
//   starting with `-` or `:`, is denied or does not restore it.
// - AC1: without `--attr-source` on the command line, a git that names 2.40 but ignores
//   `GIT_ATTR_SOURCE` lets a `.gitattributes` the call writes hide a weakened locked file.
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
  mkdirSync,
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

function git(dir: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture in a new folder, all committed (S-471 and S-473 in progress); `extra` patterns are
 * added to `oracle.protected_paths`. */
function project(extra: string[] = []): string {
  const dir = tempDir("spl-s047r5-");
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const lines = extra.map((p) => `    - "${p}"\n`).join("");
  const text = readFileSync(workflow, "utf8");
  writeFileSync(
    workflow,
    text.replace('    - "data/golden/**"\n', `    - "data/golden/**"\n${lines}`),
  );
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  return dir;
}

/** The same project with no story in progress (committed, so nothing differs from HEAD). */
function idleProject(): string {
  const dir = project();
  const stories = join(dir, ".sprint/stories");
  for (const name of readdirSync(stories)) {
    const file = join(stories, name);
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replace(/^status: in_progress$/m, "status: specified"));
  }
  git(dir, ["commit", "-q", "-a", "-m", "chore: no story in progress"]);
  return dir;
}

/** A folder holding a `git` that runs `script` (shell lines) and then the real git. */
function standIn(script: string[]): string {
  const dir = tempDir("spl-s047r5-git-");
  writeFileSync(
    join(dir, "git"),
    ["#!/bin/sh", ...script, `exec '${realGit()}' "$@"`, ""].join("\n"),
  );
  chmodSync(join(dir, "git"), 0o755);
  return dir;
}
const OLD_GIT = [
  `for a in "$@"; do [ "$a" = version ] && { echo 'git version 2.39.5 (Apple Git-154)'; exit 0; }; done`,
];

/** PostToolUse with `cwd` as the input's folder; the process itself runs in a new home folder. */
function post(cwd: string, path: string[] = PATH_DIRS) {
  const home = tempDir("h-");
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd: home,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: path.join(delimiter), HOME: home },
    timeout: 60_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const SILENT = { code: 0, stdout: "", stderr: "" };

function pre(cwd: string, command: string): "allow" | "deny" {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") },
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  return out.hookSpecificOutput?.permissionDecision === "deny" ? "deny" : "allow";
}

/** Sends each printed command through PreToolUse, then runs it with sh from the project root. */
function follow(dir: string, message: string): void {
  const lines = message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(pre(dir, line), line).toBe("allow");
    const run = spawnSync("sh", ["-c", line], {
      cwd: dir,
      env: { ...GIT_ENV, PATH: "/usr/bin:/bin" },
    });
    expect(run.status, line).toBe(0);
  }
}

describe("S-047 AC2 (strict): no story in progress is silent whatever git the session has", () => {
  it("exits 0 and prints nothing on a git older than 2.40", () => {
    const dir = idleProject();
    expect(post(dir, [standIn(OLD_GIT), ...PATH_DIRS])).toEqual(SILENT);
    expect(post(join(dir, "specs/accept"), [standIn(OLD_GIT), ...PATH_DIRS])).toEqual(SILENT);
  });

  it("exits 0 and prints nothing with no git on PATH", () => {
    const dir = idleProject();
    const empty = tempDir("spl-s047r5-path-");
    expect(post(dir, [empty])).toEqual(SILENT);
    // Not a Sprintloop project at all.
    const plain = tempDir("spl-s047r5-plain-");
    mkdirSync(join(plain, "sub"));
    expect(post(join(plain, "sub"), [empty])).toEqual(SILENT);
  });

  it("exits 0 and prints nothing when the call deleted its own folder", () => {
    const dir = idleProject();
    mkdirSync(join(dir, "src/tmp"));
    rmSync(join(dir, "src/tmp"), { recursive: true });
    expect(post(join(dir, "src/tmp"))).toEqual(SILENT);
    const plain = tempDir("spl-s047r5-plain-");
    expect(post(join(plain, "gone"))).toEqual(SILENT);
  });
});

describe("S-047 AC2 (strict): a story in progress with nothing changed is silent in a deleted cwd", () => {
  it("exits 0 and prints nothing when the cwd inside the project no longer exists", () => {
    const dir = project();
    mkdirSync(join(dir, "src/build"));
    rmSync(join(dir, "src/build"), { recursive: true });
    expect(post(join(dir, "src/build"))).toEqual(SILENT);
    // The check still runs there: a weakened locked file is reported (AC1).
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(join(dir, "src/build"));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });
});

describe("S-047 AC6 (strict): a crafted call does not hide `python3 -c` writing a locked file", () => {
  it("denies the write after a here-document, a carriage return or a joined line", () => {
    const dir = project();
    const write = `python3 -c "open('${A}','w')"`;
    const quiet = `python3 -c "open(\\"${A}\\",\\"w\\")"`;
    for (const command of [
      // Bash skips the here-document's body, so its odd quote opens nothing.
      `cat <<'EOF'\necho '\nEOF\n${quiet}\n# '`,
      `cat <<-EOF\necho '\nEOF\n${quiet}\n# '`,
      // A carriage return is part of the word `x\r#`, so no comment starts there.
      `echo x\r#; ${write}`,
      // A backslash-newline joins the lines: `#` starts a comment, and its quote is no quote.
      `echo \\\n#'\n${quiet}\n#'`,
    ]) {
      expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
    }
  });
});

describe("S-047 AC1, AC5 (strict): the printed commands for links and root-level names", () => {
  it("restores a locked file that a call replaced with a link to a weakened copy", () => {
    const dir = project();
    const weak = join(tempDir("spl-s047r5-weak-"), "weak.txt");
    writeFileSync(weak, "weakened\n");
    rmSync(join(dir, A));
    symlinkSync(weak, join(dir, A));
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
    follow(dir, r.stderr);
    expect(lstatSync(join(dir, A)).isSymbolicLink()).toBe(false);
    expect(readFileSync(weak, "utf8")).toBe("weakened\n");
    expect(post(dir)).toEqual(SILENT);
  });

  it("restores root-level locked files whose names start with - or :", () => {
    const dir = project(["*.golden"]);
    writeFileSync(join(dir, "-x.golden"), "original\n");
    git(dir, ["add", "--", "./-x.golden"]);
    git(dir, ["commit", "-q", "-m", "test(S-471): one more"]);
    writeFileSync(join(dir, "-x.golden"), "weakened\n");
    writeFileSync(join(dir, ":y.golden"), "new\n");
    writeFileSync(join(dir, "-n.golden"), "new\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    follow(dir, r.stderr);
    expect(readFileSync(join(dir, "-x.golden"), "utf8")).toBe("original\n");
    expect(existsSync(join(dir, ":y.golden"))).toBe(false);
    expect(existsSync(join(dir, "-n.golden"))).toBe(false);
    expect(post(dir)).toEqual(SILENT);
  });
});

describe("S-047 AC1 (strict): a git without --attr-source cannot let attributes hide a change", () => {
  it("does not exit 0 on a git that names 2.40 but knows neither GIT_ATTR_SOURCE nor --attr-source", () => {
    const bin = standIn([
      "unset GIT_ATTR_SOURCE",
      'for a in "$@"; do case "$a" in',
      "  version) echo 'git version 2.40.1'; exit 0 ;;",
      '  --attr-source=*) echo "unknown option: $a" >&2; exit 129 ;;',
      "esac; done",
    ]);
    for (const [attributes, text] of [
      ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
      ["specs/** text eol=lf\n", "original a\r\n"],
    ] as const) {
      const dir = project();
      writeFileSync(join(dir, ".gitattributes"), attributes);
      writeFileSync(join(dir, A), text);
      const r = post(dir, [bin, ...PATH_DIRS]);
      expect(r.code, attributes).toBe(2);
      expect(r.stderr, attributes).not.toBe("");
    }
  });
});
