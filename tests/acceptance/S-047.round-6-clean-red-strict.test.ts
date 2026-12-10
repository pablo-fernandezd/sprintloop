// Reviewer-written acceptance tests for S-047 (ADR 0008), round 6 clean-context review. FAILS at
// head 23ffe2f: commit it only together with the fix. Locked oracle: do not edit while S-047 is in
// progress.
//
// - AC6: bash joins a backslash-newline before it reads `((`, so `(\<newline>( #))` is arithmetic,
//   where `#` starts no comment; the strict-check reader sees two `(` and a comment that hides the
//   rest of the line. A `python3 -c` that writes a locked file, or a `sed -i` of a story's status,
//   placed there must still be denied.
// - AC6: bash also joins a backslash-newline inside a protected name (`spe\<newline>cs/...`) before it
//   runs the command; the text check of a call that is not strict must read the name the same way,
//   in a `python3 -c` program and after a bare here-document whose body holds an odd quote.
// - AC1, AC6: the command printed for a name that holds a backslash and a control character must be
//   allowed by PreToolUse and restore the file. `[\]` is an unterminated git bracket expression
//   (it matches nothing), and at the project root the strict check reads the `\` as a folder.
//
// Same fixture as S-047.oracle-by-git-state.test.ts; Linux file names; no network.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const NODE_DIR = dirname(process.execPath);
const PATH_DIRS = [NODE_DIR, "/usr/bin", "/bin"];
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

function git(dir: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture in a new folder (S-471 and S-473 in progress), with `extra` protected patterns and
 * the `files` (name bytes under the project, then content) committed. */
function project(extra: string[], files: [Buffer, string][]): string {
  const dir = tempDir("spl-s047r6red-");
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const lines = extra.map((p) => `    - "${p}"\n`).join("");
  const text = readFileSync(workflow, "utf8");
  writeFileSync(
    workflow,
    text.replace('    - "data/golden/**"\n', `    - "data/golden/**"\n${lines}`),
  );
  for (const [name, content] of files) writeFileSync(at(dir, name), content);
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  return dir;
}

/** A file name as bytes, below the project folder. */
const at = (dir: string, name: Buffer): Buffer => Buffer.concat([Buffer.from(`${dir}/`), name]);
const bytes = (...parts: (string | number[])[]): Buffer =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p))));

/** PostToolUse with `cwd` as the input's folder; the process itself runs in a new home folder. */
function post(cwd: string) {
  const home = tempDir("h-");
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd: home,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: home },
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

/** Changes the tracked files, adds the new ones, then follows the hook's message to HEAD again. */
function restoresAll(dir: string, tracked: Buffer[], added: Buffer[]): void {
  for (const name of tracked) writeFileSync(at(dir, name), "weakened\n");
  for (const name of added) writeFileSync(at(dir, name), "new\n");
  const r = post(dir);
  expect(r.code).toBe(2);
  follow(dir, r.stderr);
  for (const name of tracked) expect(readFileSync(at(dir, name), "utf8")).toBe("original\n");
  for (const name of added) expect(existsSync(at(dir, name)), name.toString()).toBe(false);
  expect(post(dir)).toEqual(SILENT);
}

const A = "specs/accept/S-471.a.txt";

describe("S-047 AC6 (strict): a joined `((` does not hide a write from the strict check", () => {
  it("denies python3 -c writing a locked file and sed -i of a story status after it", () => {
    const dir = project([], []);
    const write = `python3 -c "open('${A}','w')"`;
    const status = "sed -i 's/^status: in_progress/status: verified/' .sprint/stories/S-471.md";
    for (const after of [write, status]) {
      for (const command of [
        `(\\\n( #)); ${after}`,
        `true;(\\\n( #)) || ${after}`,
        `(\\\n\\\n(#)) ; ${after}`,
      ]) {
        expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
      }
    }
    // The hook's own restore form stays allowed.
    const restore = `git restore --source=HEAD --staged --worktree -- ${A}`;
    expect(pre(dir, restore)).toBe("allow");
  });
});

describe("S-047 AC6 (strict): a backslash-newline inside a locked name does not hide it", () => {
  it("denies python3 -c writing a locked file, and a story status change, named that way", () => {
    const dir = project([], []);
    const split = A.replace("specs", "spe\\\ncs");
    const story = ".spr\\\nint/stories/S-471.md";
    for (const command of [
      `python3 -c "open('${split}','w')"`,
      `(( #)); python3 -c "open('${split}','w')"`,
      `<<'EOF'\necho '\nEOF\npython3 -c "open('${split}','w')"\n# '`,
      `<<'EOF'\necho '\nEOF\nsed -i 's/^status: in_progress/status: verified/' ${story}\n# '`,
    ]) {
      expect(pre(dir, command), JSON.stringify(command)).toBe("deny");
    }
  });
});

describe("S-047 AC1, AC6 (strict): the printed commands for names with a backslash", () => {
  it("restore such names in a locked folder", () => {
    const tracked = [bytes("specs/accept/a\\b", [0x01], ".txt")];
    const dir = project(
      [],
      tracked.map((n) => [n, "original\n"]),
    );
    restoresAll(dir, tracked, [bytes("specs/accept/", [0x01], "\\.txt")]);
  });

  it("restore such names at the project root", () => {
    const tracked = [bytes("\\", [0x01], ".golden")];
    const dir = project(
      ["*.golden"],
      tracked.map((n) => [n, "original\n"]),
    );
    restoresAll(dir, tracked, [bytes("\\", [0x02], "x.golden")]);
  });
});
