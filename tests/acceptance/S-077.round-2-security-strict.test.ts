// S-077 AC1 and AC3, strengthened in review round 2 (ADR 0008). AC1: a `\` anywhere in a name is a
// character of that name, also under a pattern whose wildcard stays within one folder. AC3: a `?` in
// an operand also names a file with a `?` there. No network.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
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
const GIT = "/usr/bin:/bin";
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  PATH: GIT,
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s077-strict-")));
  dirs.push(dir);
  return dir;
}

function git(dir: string, args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function write(dir: string, name: string, text: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
}

/** A repository that protects `pattern` too, with the `tracked` files committed. */
function project(pattern: string, tracked: string[]): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const own = '    - "data/golden/**"\n';
  const text = readFileSync(workflow, "utf8");
  expect(text).toContain(own);
  writeFileSync(workflow, text.replace(own, `${own}    - ${JSON.stringify(pattern)}\n`));
  for (const name of tracked) write(dir, name, "original\n");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "chore: all"]);
  return dir;
}

function hook(cwd: string, args: string[], input: object) {
  return spawnSync(process.execPath, args, {
    cwd,
    input: JSON.stringify({ session_id: "s", cwd, tool_name: "Bash", ...input }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), GIT].join(delimiter), HOME: tempDir() },
  });
}
const pre = (cwd: string, command: string) =>
  hook(cwd, [PRE_HOOK], { hook_event_name: "PreToolUse", tool_input: { command } }).status;
const post = (cwd: string) =>
  hook(cwd, [CLI, "hook", "post-tool-use"], {
    hook_event_name: "PostToolUse",
    tool_input: {},
    tool_response: {},
  });

describe("S-077 AC1: a name that holds a backslash", () => {
  it.each([
    { pattern: "*.golden", name: "a\\b.golden", operand: "a?b.golden" },
    { pattern: "data/flat/*.json", name: "data/flat/a\\b.json", operand: "data/flat/a?b.json" },
  ])(
    "$name is restored or removed by the printed command",
    ({ pattern, name, operand }) => {
      const other = "sub/other.golden";
      for (const kind of ["changed", "new"]) {
        const dir = project(pattern, kind === "new" ? [other] : [other, name]);
        write(dir, other, "unprotected work\n");
        write(dir, name, "changed\n");
        const r = post(dir);
        expect(r.status, kind).toBe(2);
        const printed = r.stderr.split("\n").filter((l) => /^ *git (restore|clean) /.test(l));
        expect(printed, kind).toHaveLength(1);
        const command = (printed[0] ?? "").trim();
        expect(command.endsWith(` -- ':(glob)${operand}'`), command).toBe(true);
        expect(pre(dir, command), command).toBe(0);
        const run = spawnSync("sh", ["-c", command], { cwd: dir, encoding: "utf8", env: GIT_ENV });
        expect(run.status, run.stderr).toBe(0);
        if (kind === "new") expect(existsSync(join(dir, name))).toBe(false);
        else expect(readFileSync(join(dir, name), "utf8")).toBe("original\n");
        expect(readFileSync(join(dir, other), "utf8")).toBe("unprotected work\n");
        expect(post(dir).status, kind).toBe(0);
      }
    },
    60_000,
  );
});

describe("S-077 AC3: a ? in a :(glob) operand", () => {
  it("is also a ? itself: denied where that name is not protected", () => {
    const dir = project("a[!?]b.txt", ["a?b.txt"]);
    for (const start of ["git restore --source=HEAD --", "git clean -f --"]) {
      expect(pre(dir, `${start} ':(glob)a?b.txt'`), start).toBe(2);
      // the hook is at work: a name that the pattern protects is accepted
      expect(pre(dir, `${start} ':(glob)axb.txt'`), start).toBe(0);
    }
  }, 30_000);
});
