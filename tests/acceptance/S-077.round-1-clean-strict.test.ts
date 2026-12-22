// S-077 AC2 and AC3, strengthened in review round 1 (ADR 0008). AC3: a `:(glob)` operand that git matches with
// an unprotected file is denied, also when its text, read as a plain name, looks locked. Git reads
// `[ab]` as one character and `\x` as `x`. AC2: a staged name's byte that is not UTF-8 is one `?`
// too. No network.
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

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** A project that protects `????.txt` too, with `file`, which no pattern protects, committed. */
function project(file: string): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const own = '    - "data/golden/**"\n';
  const text = readFileSync(workflow, "utf8");
  expect(text).toContain(own);
  writeFileSync(workflow, text.replace(own, `${own}    - "????.txt"\n`));
  writeFileSync(join(dir, file), "original\n");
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

describe("S-077 AC2: a byte that is not UTF-8 in a staged name", () => {
  it.each(["in the work tree too", "in the index only"])("is one ? in the command: %s", (where) => {
    const dir = project("a.txt");
    const file = Buffer.concat([
      Buffer.from(`${dir}/abc`),
      Buffer.from([0xff]),
      Buffer.from(".txt"),
    ]);
    writeFileSync(file, "new\n");
    git(dir, ["add", "-A"]);
    if (where === "in the index only") rmSync(file);
    const r = post(dir);
    expect(r.status).toBe(2);
    const printed = r.stderr.split("\n").filter((l) => /^ *git (restore|clean) /.test(l));
    expect(printed).toHaveLength(1);
    const command = (printed[0] ?? "").trim();
    expect(command).toMatch(/^git restore .* -- ':\(glob\)abc\?\.txt'$/);
    const run = spawnSync("sh", ["-c", command], { cwd: dir, encoding: "utf8", env: GIT_ENV });
    expect(run.status, run.stderr).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(post(dir).status).toBe(0);
  });
});

describe("S-077 AC3: a :(glob) operand is judged by what git matches", () => {
  it.each([
    { operand: ":(glob)[ab].txt", file: "a.txt" },
    { operand: ":(glob)specs/accept\\-old.txt", file: "specs/accept-old.txt" },
  ])("denies $operand, which reaches the unprotected $file", ({ operand, file }) => {
    const dir = project(file);
    expect(git(dir, ["ls-files", "--", operand]).trim()).toBe(file);
    for (const start of ["git restore --source=HEAD --", "git clean -f --"]) {
      const command = `${start} '${operand}'`;
      expect(pre(dir, command), command).toBe(2);
    }
    // the hook is at work: a locked name is accepted, the unprotected one is not
    expect(pre(dir, "git clean -f -- ':(glob)abcd.txt'")).toBe(0);
    expect(pre(dir, `git clean -f -- ':(glob)${file}'`)).toBe(2);
  });
});
