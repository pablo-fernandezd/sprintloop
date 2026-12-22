// Stricter acceptance tests for S-078, written by the pull request's security reviewer (ADR 8).
//
// They assert only what the story's criteria ask for: a `(` inside a pattern (AC2), a link whose
// name is a backslash (AC4, AC5), a file reached through a linked folder when it is itself a link
// (AC5), a link named before the folder that holds it (AC5), and long everyday commands (AC7).
// Every call goes to the built hook as JSON on stdin; no command runs. No network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = join(resolve("."), "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(resolve("."), "tests/fixtures/locked/S-047/project");
let dir = "";

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-strict-")));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const d of ["plain", "src/lib", "src/real", "docs"]) {
    mkdirSync(join(dir, d), { recursive: true });
  }
  for (let i = 0; i < 40; i++) mkdirSync(join(dir, `plain/d${i}`));
  const links: [string, string][] = [
    ["specs/accept/S-471.a.txt", "\\"],
    ["../specs/accept", "src/to-folder"],
    ["../specs", "src/to-parent"],
    ["../../src/not-yet.ts", "specs/accept/pending"],
    ["../../data/golden/S-471/one.json", "src/lib/to-golden"],
    ["../src/real", "docs/deep"],
    ["../../data/golden/S-471/one.json", "src/real/inner"],
    ["../.sprint/stories/S-471.md", "docs/to-story"],
  ];
  for (const [target, name] of links) symlinkSync(target, join(dir, name));
});
afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

function bash(command: string, folder = "") {
  const cwd = join(dir, folder);
  const r = spawnSync(process.execPath, [HOOK], {
    cwd,
    input: JSON.stringify({
      session_id: "s",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: dir },
  });
  return { status: r.status, reason: r.stderr };
}
function expectDenied(command: string, folder = "") {
  const r = bash(command, folder);
  expect(r.status, command).toBe(2);
  expect(r.reason, command).toMatch(/S-471/);
  expect(r.reason, command).not.toMatch(/fail closed/);
}

describe("S-078 AC2 (strict): text after a `(` that follows a word character", () => {
  // The name is quoted in the middle, so only a reader that sees the whole command finds it.
  const write = `rm ../sp"ec"s/acc'ep't/S-471.a.txt`;

  it.each(["@", "?", "*", "+", "!"])("reads past a `#` after a nested pair in `%s(`", (c) => {
    for (const command of [
      `echo ${c}((x)|#y); ${write}`,
      `echo ${c}(x|((y))|#z); ${write}`,
      `echo ${c}(a$((1))|#y); ${write}`,
    ]) {
      expectDenied(command, "plain");
    }
  });

  it("reads the commands that follow a text or a sum that holds such a `(`", () => {
    for (const command of [
      `cat > a.js <<'EOF'\nwow!(\nEOF\nls # it's done\n${write}`,
      `cat > a.js <<'EOF'\nconst a = 2*(3\nEOF\nls # it's done\n${write}`,
      `echo $((2*($(cat n # it's\n)+1))); ${write}`,
    ]) {
      expectDenied(command, "plain");
    }
  });
});

describe("S-078 AC5 (strict): the file reached", () => {
  it("follows a link whose name is made only of backslashes", () => {
    for (const command of ["echo x > '\\'", "echo x > \\\\", "cat notes.md > '\\'"]) {
      expectDenied(command);
    }
  });

  it("denies a change of a protected name that is itself a link to a file not made yet", () => {
    for (const command of [
      "rm src/to-folder/pending",
      "mv src/main.ts src/to-folder/pending",
      "ln -sfn x src/to-folder/pending",
      "cp -a docs/deep specs/accept/pending",
      "rm specs//accept/pending",
    ]) {
      expectDenied(command);
    }
  });

  it("judges a linked folder with everything below it", () => {
    for (const command of [
      "cd src && chmod -R a-w to-parent",
      "cd src && mv to-parent/ /tmp/x",
      "cd docs/deep && echo x > inner",
    ]) {
      expectDenied(command);
    }
  });

  it("follows a link from every folder that the command enters", () => {
    for (const command of [
      "echo to-golden; cd src/lib && echo x > to-golden",
      "rm -f to-golden; cd src/lib; echo x > to-golden",
      "cd docs/deep/.. && echo x > to-story",
      "cd src && sed -i s/a/b/ to-folder/*",
      "cd src && touch to-folder/$name",
    ]) {
      expectDenied(command);
    }
  });
});

describe("S-078 AC7 (strict): a long everyday command", () => {
  it("allows a list of 4,000 names and 40 folders written to a file outside", () => {
    const names = Array.from({ length: 4000 }, (_, i) => `item-${i}`);
    const folders = Array.from({ length: 40 }, (_, i) => `plain/d${i}`);
    const list = [...folders, ...names].join("\n");
    const r = bash(`cat > /tmp/list.txt <<'EOF'\n${list}\nEOF`);
    expect(r.status, r.reason).toBe(0);
  });
});
