import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  foreignFolder,
  lockedChanges,
  postToolUse,
} from "../../../../src/hooks/protect-oracle/state.js";

const FIXTURE = "tests/fixtures/locked/S-047/project";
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
const saved = { ...process.env };
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.env = { ...saved };
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-state-")));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  // No maintenance in the background after a commit (git 2.47 and later): it would change
  // `.git/objects` while a test copies the repository.
  const quiet = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];
  const r = spawnSync("git", [...quiet, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function project(): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const check = (dir: string) => postToolUse(JSON.stringify({ cwd: dir }), {});

/** A program that touches `marker` when it runs, and prints its stdin (a filter's no-op). */
function spy(dir: string, marker: string): string {
  const file = join(dir, "spy.sh");
  writeFileSync(file, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
  chmodSync(file, 0o755);
  return file;
}

describe("postToolUse runs none of the repository's code", () => {
  it("not a post-index-change hook that hides the file in the fresh index", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    const hook = join(dir, ".git/hooks/post-index-change");
    const hide = `git update-index --assume-unchanged -- ${A} 2>/dev/null`;
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n${hide}\nexit 0\n`);
    chmodSync(hook, 0o755);
    writeFileSync(join(dir, A), "weakened\n");
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toContain(A);
    expect(existsSync(marker)).toBe(false);
  });

  it("not a clean filter, from .gitattributes or info/attributes", () => {
    for (const where of [".gitattributes", ".git/info/attributes"]) {
      const dir = project();
      const marker = join(tempDir(), "ran");
      const head = git(dir, "show", `HEAD:${A}`);
      const filter = join(dir, "filter.sh");
      writeFileSync(
        filter,
        `#!/bin/sh\ntouch '${marker}'\ncat >/dev/null\nprintf '%s' '${head}'\n`,
      );
      chmodSync(filter, 0o755);
      git(dir, "config", "filter.same.clean", filter);
      mkdirSync(join(dir, ".git/info"), { recursive: true });
      writeFileSync(join(dir, where), "*.txt filter=same\n");
      writeFileSync(join(dir, A), "weakened\n");
      const r = check(dir);
      expect(r.code, where).toBe(2);
      expect(r.message, where).toContain(A);
      expect(existsSync(marker), where).toBe(false);
    }
  });

  it("not a promisor remote's ext:: command", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    const program = spy(dir, marker);
    git(dir, "config", "remote.origin.url", `ext::${program}`);
    git(dir, "config", "remote.origin.promisor", "true");
    git(dir, "config", "extensions.partialClone", "origin");
    writeFileSync(join(dir, A), "weakened\n");
    expect(check(dir).message).toContain(A);
    expect(existsSync(marker)).toBe(false);
  });

  it("not a git program found through an empty or relative PATH entry", () => {
    const dir = project();
    const marker = join(tempDir(), "ran");
    writeFileSync(join(dir, "git"), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(dir, "git"), 0o755);
    process.chdir(dir);
    try {
      process.env.PATH = `:.:${saved.PATH ?? ""}`;
      writeFileSync(join(dir, A), "weakened\n");
      expect(check(dir).message).toContain(A);
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.chdir(join(__dirname, "../../../.."));
    }
  });
});

describe("postToolUse fetches nothing when HEAD's commit is missing (round 2, B1)", () => {
  /** The project with HEAD's commit object moved away and a promisor remote set up by `setup`. */
  function missingHead(setup: (dir: string, program: string) => void): [string, string] {
    const dir = project();
    const marker = join(tempDir(), "ran");
    const program = spy(tempDir(), marker);
    git(dir, "config", "extensions.partialClone", "origin");
    git(dir, "config", "remote.origin.promisor", "true");
    setup(dir, program);
    const head = git(dir, "rev-parse", "HEAD").trim();
    rmSync(join(dir, ".git/objects", head.slice(0, 2), head.slice(2)));
    writeFileSync(join(dir, A), "weakened\n");
    return [dir, marker];
  }

  const routes: [string, (dir: string, program: string) => void][] = [
    [
      "an ext:: command allowed by protocol.ext.allow",
      (dir, program) => {
        git(dir, "config", "remote.origin.url", `ext::${program}`);
        git(dir, "config", "protocol.ext.allow", "always");
      },
    ],
    [
      "an upload-pack program over file://",
      (dir, program) => {
        git(dir, "config", "remote.origin.url", `file://${dir}`);
        git(dir, "config", "remote.origin.uploadpack", program);
        git(dir, "config", "protocol.file.allow", "always");
      },
    ],
    [
      "a git-remote-<name> helper on PATH",
      (dir, program) => {
        const bin = tempDir();
        cpSync(program, join(bin, "git-remote-spy"));
        process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
        git(dir, "config", "remote.origin.url", "spy::x");
        git(dir, "config", "protocol.spy.allow", "always");
      },
    ],
  ];
  for (const [label, setup] of routes) {
    it(`fails closed, running nothing: ${label}`, () => {
      const [dir, marker] = missingHead(setup);
      const r = check(dir);
      expect(r.code).toBe(2);
      expect(existsSync(marker)).toBe(false);
    });
  }
});

describe("postToolUse sees what git would hide", () => {
  it("a change that a work-tree .gitattributes would hide (UTF-7, CRLF with text)", () => {
    for (const [attributes, text] of [
      ["specs/** working-tree-encoding=UTF-7\n", "original a+AAo-\n"],
      ["*.txt text\n", "original a\r\n"],
    ] as const) {
      const dir = project();
      writeFileSync(join(dir, ".gitattributes"), attributes);
      writeFileSync(join(dir, A), text);
      const r = check(dir);
      expect(r.code, attributes).toBe(2);
      expect(r.message, attributes).toContain(A);
    }
  });

  it("fails closed when core.worktree points at a parent with a planted gitfile", () => {
    const dir = project();
    const parent = join(dir, "..");
    writeFileSync(join(dir, A), "weakened\n");
    git(dir, "config", "core.worktree", parent);
    const gitfile = join(parent, ".git");
    writeFileSync(gitfile, `gitdir: ${dir}/.git\n`);
    try {
      expect(check(dir).code).toBe(2);
    } finally {
      rmSync(gitfile, { force: true });
    }
  });

  it("a new file that the user's default excludes file (XDG) ignores", () => {
    const dir = project();
    const home = tempDir();
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(join(home, ".config/git/ignore"), "*\n");
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "x\n");
    expect(check(dir).message).toContain("specs/accept/S-471.new.txt");
  });

  it("a new file that .git/info/exclude ignores", () => {
    const dir = project();
    mkdirSync(join(dir, ".git/info"), { recursive: true });
    writeFileSync(join(dir, ".git/info/exclude"), "specs/\n");
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "x\n");
    expect(check(dir).message).toContain("specs/accept/S-471.new.txt");
  });

  it("fails closed when core.worktree points at another copy of the files", () => {
    const dir = project();
    const copy = tempDir();
    cpSync(dir, copy, { recursive: true });
    git(dir, "config", "core.worktree", copy);
    writeFileSync(join(dir, A), "weakened\n");
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toMatch(/work tree/);
  });
});

describe("postToolUse's message", () => {
  it("escapes control and bidi characters, and prints a command that restores such names", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/x\n  git clean -f -- src"), "x\n");
    writeFileSync(join(dir, "specs/accept/y\u202e\u2028\u200b.txt"), "x\n");
    writeFileSync(join(dir, "specs/accept/a\u001b[31m*b.txt"), "x\n");
    writeFileSync(join(dir, "specs/accept/b\\]\u0001.txt"), "x\n");
    const r = postToolUse(JSON.stringify({ cwd: dir }), {});
    expect(r.code).toBe(2);
    expect(r.message).toContain('"specs/accept/x\\n  git clean -f -- src"');
    expect(r.message).toContain('"specs/accept/y\\u202e\\u2028\\u200b.txt"');
    expect(r.message).not.toMatch(/[\u2028\u202e\u200b]/);
    const commands = r.message.split("\n").filter((l) => l.trim().startsWith("git "));
    expect(commands.map((l) => l.trim())).toEqual([
      "git clean -f -- ':(glob)specs/accept/a?[[]31m[*]b.txt'",
      "git clean -f -- ':(glob)specs/accept/b?]?.txt'",
      "git clean -f -- ':(glob)specs/accept/x?  git clean -f -- src'",
      "git clean -f -- ':(glob)specs/accept/y?????????.txt'",
    ]);
    for (const command of commands) {
      expect(
        spawnSync("sh", ["-c", command], { cwd: dir, env: { ...process.env, ...GIT_ENV } }).status,
      ).toBe(0);
    }
    expect(check(dir)).toEqual({ code: 0, message: "" });
  });

  it("escapes a format character above U+FFFF, in a name that its command removes", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/z\u{1d173}\u0600.txt"), "x\n");
    const r = check(dir);
    expect(r.message).toContain('  "specs/accept/z\\ud834\\udd73\\u0600.txt" (');
    const command = r.message.split("\n").find((l) => l.trim().startsWith("git ")) ?? "";
    expect(command.trim()).toBe("git clean -f -- ':(glob)specs/accept/z??????.txt'");
    spawnSync("sh", ["-c", command], { cwd: dir, env: { ...process.env, ...GIT_ENV } });
    expect(check(dir)).toEqual({ code: 0, message: "" });
  });

  it("quotes a name that starts with a colon, and shows the folder by the rule of messages", () => {
    const dir = join(tempDir(), "a::b##[c");
    cpSync(FIXTURE, dir, { recursive: true });
    const workflow = join(dir, ".sprint/workflow.yaml");
    writeFileSync(
      workflow,
      readFileSync(workflow, "utf8").replace(/protected_paths:.*\n/, '$&    - ":*"\n'),
    );
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    writeFileSync(join(dir, "::x"), "x\n");
    const lines = check(dir).message.split("\n");
    expect(lines.filter((l) => l.startsWith("  "))).toEqual([
      expect.stringMatching(/^ {2}'::x' \(/),
      "  git clean -f -- ./::x",
    ]);
    expect(lines.find((l) => l.startsWith("Restore them now"))).toContain(
      "/a:\u2060:b#\u2060#[c':",
    );
  });

  it("lists at most 50 files and counts the rest", () => {
    const dir = project();
    for (let i = 0; i < 70; i++) writeFileSync(join(dir, `specs/accept/n${i}.txt`), "x\n");
    const r = check(dir);
    expect(r.message.split("\n").filter((l) => l.includes("git clean"))).toHaveLength(50);
    expect(r.message).toContain("and 20 more");
  });
});

describe("the printed commands (round 3, B1)", () => {
  const pre = (dir: string, command: string) => {
    const input = JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command } });
    const main = join(__dirname, "../../../../dist/hooks/protect-oracle/main.js");
    const env = { PATH: saved.PATH ?? "", HOME: dir };
    return spawnSync(process.execPath, [main], { input, encoding: "utf8", env });
  };

  it("are allowed by the PreToolUse hook and restore quoted glob names and names with commit", () => {
    const dir = project();
    const tracked = ["specs/accept/[id].test.txt", "specs/accept/S-471.spec-commit.txt"];
    for (const name of tracked) writeFileSync(join(dir, name), "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "more");
    for (const name of tracked) writeFileSync(join(dir, name), "weakened\n");
    writeFileSync(join(dir, "specs/accept/page-*.txt"), "new\n");
    const r = check(dir);
    expect(r.code).toBe(2);
    const commands = r.message.split("\n").filter((l) => l.trim().startsWith("git "));
    expect(commands).toHaveLength(3);
    for (const command of commands) {
      const hook = pre(dir, command.trim());
      expect(hook.status, `${command}: ${hook.stderr}`).toBe(0);
      expect(
        spawnSync("sh", ["-c", command], { cwd: dir, env: { ...process.env, ...GIT_ENV } }).status,
      ).toBe(0);
    }
    expect(check(dir)).toEqual({ code: 0, message: "" });
  });

  it("an unquoted glob operand is still not strict", () => {
    const dir = project();
    expect(pre(dir, "git clean -f -- specs/accept/*").status).toBe(2);
    expect(pre(dir, "git clean -f -- 'specs/accept/*'").status).toBe(0);
  });
});

describe("the git version floor (round 4, B1)", () => {
  /** A PATH whose `git` prints an old version for `git version` and runs the real git otherwise. */
  const oldGit = () => {
    const bin = tempDir();
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const script = `#!/bin/sh\nfor a; do last=$a; done\nif [ "$last" = version ]; then echo 'git version 2.39.5'; exit 0; fi\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, "git"), script);
    chmodSync(join(bin, "git"), 0o755);
    return `${bin}:${saved.PATH ?? ""}`;
  };

  it("fails closed on old git only while a story is in progress", () => {
    const dir = project();
    process.env.PATH = oldGit();
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toMatch(/git 2\.41 or later is needed/);
    for (const story of readdirSync(join(dir, ".sprint/stories"))) {
      const file = join(dir, ".sprint/stories", story);
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(/status: in_progress/g, "status: specified"),
      );
    }
    expect(check(dir)).toEqual({ code: 0, message: "" });
  });

  it("stays silent with no story in progress in a deleted cwd or with no git at all", () => {
    const gone = tempDir();
    rmSync(gone, { recursive: true });
    expect(check(gone)).toEqual({ code: 0, message: "" });
    process.env.PATH = tempDir();
    expect(check(tempDir())).toEqual({ code: 0, message: "" });
  });
});

describe("the folders git looks in (S-077)", () => {
  it("foreignFolder names no folder when the user or root owns them all, or without user ids", () => {
    const dir = tempDir();
    expect(foreignFolder(dir)).toBeUndefined();
    vi.spyOn(process, "getuid").mockReturnValue(undefined as unknown as number);
    expect(foreignFolder(dir)).toBeUndefined();
  });

  it("foreignFolder judges the folders above the project, nearest first, not the project's", () => {
    const dir = join(tempDir(), "a/b");
    mkdirSync(dir, { recursive: true });
    // Seen by another user id: root's folders still count as owned.
    const mine = process.getuid?.() === 0 ? undefined : join(dir, "..");
    expect(foreignFolder(dir, 4242)).toBe(mine);
  });
});

describe("a project outside any checkout (S-077)", () => {
  it("gets one message, whether git stopped at a mount point or at the root", () => {
    const dir = project();
    const bin = tempDir();
    process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
    const messages = [
      "not a git repository (or any parent up to mount point /)",
      "not a git repository (or any of the parent directories): .git",
      "gitfile does not point to a valid repository: /w/.git",
    ];
    const seen = messages.map((end) => {
      writeFileSync(
        join(bin, "git"),
        `#!/bin/sh\nfor a; do last=$a; done\nif [ "$last" = version ]; then echo 'git version 2.43.0'; exit 0; fi\necho 'fatal: ${end}' >&2\nexit 128\n`,
      );
      chmodSync(join(bin, "git"), 0o755);
      return check(dir);
    });
    expect(seen[0]?.message).toContain("not a git repository (or any of the parent directories)");
    expect(seen[0]).toEqual(seen[1]);
    expect(seen[2]?.message).toMatch(/not a git repository: fatal: gitfile .*\/w\/\.git$/);
  });
});

describe("the names git prints (S-077)", () => {
  it("lockedChanges keeps names apart that differ only in a byte that is not UTF-8", () => {
    const dir = project();
    for (const byte of [0xfe, 0xff]) {
      writeFileSync(
        Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([byte]), Buffer.from(".g")]),
        "x",
      );
    }
    expect(lockedChanges(dir, ["*.g"])).toEqual([
      { path: "\udcfe.g", kind: "new", inGit: false },
      { path: "\udcff.g", kind: "new", inGit: false },
    ]);
  });
});

describe("a name that holds a backslash (S-077)", () => {
  it("is one name of its folder: listed, and restored or removed by the printed command", () => {
    for (const [pattern, name, operand] of [
      ["*.golden", "a\\b.golden", "a?b.golden"],
      ["a[!?]b.x", "a\\b.x", "a?b.x"],
      ["data/flat/*.json", "data/flat/a\\b.json", "data/flat/a?b.json"],
    ] as const) {
      const dir = project();
      const workflow = join(dir, ".sprint/workflow.yaml");
      const text = readFileSync(workflow, "utf8");
      const own = '    - "data/golden/**"\n';
      writeFileSync(workflow, text.replace(own, `${own}    - "${pattern}"\n`));
      mkdirSync(join(dir, "data/flat"), { recursive: true });
      for (const kind of ["new", "changed"]) {
        writeFileSync(join(dir, name), kind);
        const command = check(dir)
          .message.split("\n")
          .find((l) => l.startsWith("  git "));
        expect(command, kind).toContain(` -- ':(glob)${operand}'`);
        const run = spawnSync("sh", ["-c", command ?? "false"], { cwd: dir });
        expect(run.status, kind).toBe(0);
        expect(check(dir), kind).toEqual({ code: 0, message: "" });
        writeFileSync(join(dir, name), "original");
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "--allow-empty", "-m", "test: lock");
      }
    }
  });
});

describe("the deadline of the check (#192)", () => {
  /** Puts first on PATH a `git` that answers `version`, then runs `script` for any other call. From
   * the first `version` on, the clock is `ahead` ms ahead. */
  function slowGit(ahead: number, script: string): void {
    const bin = tempDir();
    const asked = join(bin, "asked");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nfor a; do last=$a; done\nif [ "$last" = version ]; then : > '${asked}'; echo 'git version 2.43.0'; exit 0; fi\n${script}\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
    const now = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => now() + (existsSync(asked) ? ahead : 0));
  }

  it("ends a git that sleeps and ignores SIGTERM, and fails closed", () => {
    const dir = project();
    const log = join(tempDir(), "log");
    // The shell itself waits, so that the signal reaches the process that ignores SIGTERM.
    slowGit(24_000, `trap '' TERM\necho $$ >> '${log}'\nwhile :; do sleep 0.1; done`);
    const start = performance.now();
    const r = check(dir);
    expect(performance.now() - start).toBeLessThan(8_000);
    expect(r.code).toBe(2);
    expect(r.message).toMatch(/failed closed: git rev-parse failed in .*ETIMEDOUT/);
    const pids = readFileSync(log, "utf8").trim().split("\n");
    expect(pids).toHaveLength(1);
    expect(() => process.kill(Number(pids[0]), 0)).toThrow(/ESRCH/);
  });

  it("ends at `end` when that is sooner", () => {
    const dir = project();
    const input = JSON.stringify({ cwd: dir });
    const over = postToolUse(input, {}, Date.now() - 1);
    expect(over.code).toBe(2);
    expect(over.message).toContain("the check ran out of time");
    expect(postToolUse(input, {}, Date.now() + 8_000)).toEqual({ code: 0, message: "" });
  });

  it("goes to no second project once the time is over, with no story in progress either", () => {
    const [first, second] = [project(), project()];
    const stories = join(first, ".sprint", "stories");
    for (const name of readdirSync(stories)) {
      const text = readFileSync(join(stories, name), "utf8");
      writeFileSync(join(stories, name), text.replace(/^status: .*$/m, "status: specified"));
    }
    writeFileSync(join(second, ".sprint", "stories", "S-471.md"), "---\nstatus: [\n---\n");
    const run = (end: number) =>
      postToolUse(JSON.stringify({ cwd: first }), { CLAUDE_PROJECT_DIR: second }, end).message;
    expect(run(Date.now() + 60_000)).toContain("cannot tell which stories are in progress");
    expect(run(Date.now() - 1)).toContain("the check ran out of time");
  });

  it("starts no git once the time is over", () => {
    const dir = project();
    const log = join(tempDir(), "log");
    slowGit(25_000, `echo "$@" >> '${log}'`);
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.message).toContain("the check ran out of time");
    expect(existsSync(log)).toBe(false);
  });
});
