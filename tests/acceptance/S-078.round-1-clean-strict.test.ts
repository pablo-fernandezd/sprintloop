// Stricter acceptance tests for S-078, written by the pull request's clean-context reviewer (ADR 8).
//
// They assert only what AC2, AC5 and AC6 already require, on calls that the first file leaves open:
// a comment after a closed pattern, parentheses inside a pattern, folders entered through a link,
// through `~` or by an absolute path, longer words and wildcards there, and a long chain of links to a file that does not exist yet.
//
// The project is S-047's fixture: S-471 is in progress, `specs/accept/**` and `data/golden/**` are
// protected. Every call goes to the built hook as JSON on stdin; no command runs. No network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = resolve("dist/hooks/protect-oracle/main.js");
const FIXTURE = resolve("tests/fixtures/locked/S-047/project");
/** A locked file whose name only a reader of the shell's quotes sees. */
const QUOTED = `sp"ec"s/acc'ep't/S-471.a.txt`;

let home = ""; // the home folder; the project is `work` in it
let root = "";

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-strict-")));
  root = join(home, "work");
  cpSync(FIXTURE, root, { recursive: true });
  for (const dir of ["src", "docs/deep", "current-1"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  symlinkSync("current-1", join(root, "current"));
  symlinkSync("../docs", join(root, "src/to-docs"));
  symlinkSync("../specs/accept/S-471.a.txt", join(root, "current-1/one"));
  symlinkSync("../.sprint/stories/S-471.md", join(root, "docs/two"));
  symlinkSync("../../data/golden/S-471/new.json", join(root, "docs/deep/three"));
  symlinkSync("../data", join(root, "docs/to-data"));
  // l1 -> l2 -> ... -> l12 -> a file that does not exist yet.
  for (let i = 1; i < 12; i++) symlinkSync(`l${i + 1}`, join(root, `l${i}`));
  symlinkSync("specs/accept/S-471.new.txt", join(root, "l12"));
  for (let i = 1; i < 12; i++) symlinkSync(`f${i + 1}`, join(root, `f${i}`));
  symlinkSync("src/new.ts", join(root, "f12"));
});
afterAll(() => {
  if (home !== "") rmSync(home, { recursive: true, force: true });
});

function ask(tool: string, input: Record<string, unknown>) {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: root,
    input: JSON.stringify({
      session_id: "s",
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: input,
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: home },
  });
  expect([0, 2], r.stderr).toContain(r.status);
  return { denied: r.status === 2, reason: r.stderr };
}

function expectDenied(command: string) {
  const { denied, reason } = ask("Bash", { command });
  expect(denied, command).toBe(true);
  expect(reason, command).toMatch(/S-471/);
  expect(reason, command).not.toMatch(/fail closed/);
}
const expectAllowed = (command: string) =>
  expect(ask("Bash", { command }), command).toEqual({ denied: false, reason: "" });

describe("S-078 AC2: around a `(` that follows a word character", () => {
  it.each(["@", "?", "*", "+", "!"])("%s(: what comes after the pattern is still read", (c) => {
    expectDenied(`echo ${c}(x); ls src # it's\nrm ${QUOTED}`);
    expectDenied(`echo ${c}(x|(y)|#z); rm ${QUOTED}`);
    expectDenied(`echo ${c}(x|${c}(#|y)|#z); rm ${QUOTED}`);
  });
});

describe("S-078 AC5: a link named from a folder that the command enters", () => {
  it("reaches the file through a folder that is a link itself", () => {
    expectDenied("cd current && echo x > one");
    expectDenied("cd src && cd to-docs && echo x > two");
    expectAllowed("cd current && echo x > other");
  });

  it("reaches the file from a folder given with `~` or by its absolute path", () => {
    expectDenied("cd ~/work/docs && echo x > two");
    expectDenied(`cd ${root}/docs && echo x > two`);
    expectDenied(`cd ${root}/docs/deep && echo x > three`);
    expectAllowed("cd ~/work/docs && echo x > other");
    expectAllowed(`cd ${root}/docs/deep && echo x > other`);
  });

  it("reaches the file through a wildcard, inside a longer word, or in a folder above it", () => {
    expectDenied("cd docs && echo x > deep/thr*");
    expectDenied("cd docs && sort --output=two a.txt");
    expectDenied("docker run -v ./docs/two:/x img");
    expectDenied("cd docs && rm -r to-data/");
    expectAllowed("cd docs && sort --output=other a.txt");
    expectAllowed("docker run -v ./docs/other:/x img");
  });
});

describe("S-078 AC6: a long chain of links to a file that does not exist yet", () => {
  it("is judged as a write to the last target", () => {
    expectDenied("echo x > l1");
    expectDenied("cp docs/a.txt l1");
    const write = ask("Write", { file_path: "l1", content: "x" });
    expect(write.denied).toBe(true);
    expect(write.reason).toContain("specs/accept/S-471.new.txt");
    expectAllowed("echo x > f1");
    expect(ask("Write", { file_path: "f1", content: "x" }).denied).toBe(false);
  });
});
