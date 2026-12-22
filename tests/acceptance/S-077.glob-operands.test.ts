// S-077: the restore and clean commands that the oracle hook prints name exactly the files it
// lists (`:(glob)` pathspecs, AC1, AC2, AC4), the hook accepts those commands and no other pathspec
// magic (AC3), its git runs in English and looks for a repository only below a folder of another
// user (AC5, AC6), and the docs say so (AC7). AC8 is the locked files of the earlier stories.
//
// Same fixture as S-047.oracle-by-git-state.test.ts. The owner of a folder is faked with S-063's
// preload, so no second user is needed; no network.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const PRELOAD = pathToFileURL(join(ROOT, "tests/fixtures/locked/S-063/owner-preload.mjs")).href;
const PATH_DIRS = [dirname(process.execPath), "/usr/bin", "/bin"];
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

function tempDir(prefix = "spl-s077-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A name as bytes: each character of `name` is one byte (`"\xff"` is the byte 0xff). */
const bytes = (name: string) => Buffer.from(name, "latin1");
/** The bytes of a name written as text, one character per byte. */
const utf8 = (name: string) => Buffer.from(name).toString("latin1");
const at = (dir: string, name: string) => Buffer.concat([Buffer.from(`${dir}/`), bytes(name)]);

function write(dir: string, name: string, text: string): void {
  const file = at(dir, name);
  mkdirSync(file.subarray(0, file.lastIndexOf("/")), { recursive: true });
  writeFileSync(file, text);
}
const read = (dir: string, name: string) =>
  existsSync(at(dir, name)) ? readFileSync(at(dir, name), "utf8") : undefined;

/** Every file below `dir` but `.git`, by its bytes, with its text. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (prefix: string) => {
    for (const e of readdirSync(at(dir, prefix), { encoding: "buffer", withFileTypes: true })) {
      const name = `${prefix}${e.name.toString("latin1")}`;
      if (e.isDirectory()) {
        if (name !== ".git") walk(`${name}/`);
      } else out[name] = readFileSync(at(dir, name), "utf8");
    }
  };
  walk("");
  return out;
}

function git(dir: string, args: string[]): void {
  const env = { ...GIT_ENV, PATH: process.env.PATH ?? "" };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture's files in `dir`, with `patterns` protected as well as its two folders. */
function files(dir: string, patterns: string[]): string {
  cpSync(FIXTURE, dir, { recursive: true });
  const workflow = join(dir, ".sprint/workflow.yaml");
  const own = '    - "data/golden/**"\n';
  const more = patterns.map((p) => `    - ${JSON.stringify(p)}\n`).join("");
  const text = readFileSync(workflow, "utf8");
  expect(text).toContain(own);
  writeFileSync(workflow, text.replace(own, `${own}${more}`));
  return dir;
}

/** A repository at `top` (the project itself by default), with `tracked` files committed. */
function project(patterns: string[], tracked: string[] = [], inside = ""): string {
  const top = tempDir();
  const dir = join(top, inside);
  mkdirSync(dir, { recursive: true });
  files(dir, patterns);
  for (const name of tracked) write(dir, name, "original\n");
  git(top, ["init", "-q"]);
  git(top, ["add", "-A"]);
  git(top, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  return dir;
}

type Run = { path?: string[]; foreign?: string[]; roots?: string[]; env?: Record<string, string> };

/** The PostToolUse hook in `dir`; `foreign` folders seem to belong to another user, `roots` to root. */
function post(dir: string, run: Run = {}) {
  const input = { cwd: dir, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const other = (run.foreign ?? []).join("\n");
  const r = spawnSync(process.execPath, ["--import", PRELOAD, CLI, "hook", "post-tool-use"], {
    cwd: dir,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: {
      PATH: [...(run.path ?? []), ...PATH_DIRS].join(delimiter),
      HOME: tempDir("h-"),
      S063_STAT_UID_4242: other,
      S063_LSTAT_UID_4242: other,
      S063_STAT_UID_0: (run.roots ?? []).join("\n"),
      S063_LSTAT_UID_0: (run.roots ?? []).join("\n"),
      ...run.env,
    },
    timeout: 60_000,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

function pre(cwd: string, command: string): "allow" | "deny" {
  const input = { cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  const r = spawnSync(process.execPath, [PRE_HOOK], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input }),
    encoding: "utf8",
    env: { PATH: PATH_DIRS.join(delimiter), HOME: tempDir("h-") },
  });
  const out = (r.stdout ?? "").trim() === "" ? {} : JSON.parse(r.stdout);
  const denied = out.hookSpecificOutput?.permissionDecision === "deny";
  expect(r.status, `${command}: ${r.stderr}`).toBe(denied ? 2 : 0);
  return denied ? "deny" : "allow";
}

const commands = (message: string) =>
  message
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^git (restore|clean) /.test(l));

const RESTORE = "git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits -- ";
const CLEAN = "git clean -f -- ";

/** Runs a printed command as the agent would: the hook allows it, then a shell runs it. */
function follow(dir: string, command: string): void {
  expect(pre(dir, command), command).toBe("allow");
  const env = { ...GIT_ENV, PATH: "/usr/bin:/bin" };
  const r = spawnSync("sh", ["-c", command], { cwd: dir, env, encoding: "utf8" });
  expect(r.status, `${command}: ${r.stderr}`).toBe(0);
}

type Case = {
  pattern: string;
  /** The locked file, one character per byte. */
  name: string;
  /** What the command holds after `--`. */
  operand: string;
  /** Unprotected files that git's default matching, or a looser glob, would reach too. */
  others: string[];
};

/** One changed and one new locked file, each beside unprotected work that must stay. */
function check(c: Case, inside = ""): void {
  for (const kind of ["changed", "new"] as const) {
    const why = `${kind} ${JSON.stringify(c.name)} in "${inside}"`;
    const tracked = c.others.filter((_, i) => i % 2 === 0);
    const dir = project([c.pattern], [...tracked, ...(kind === "new" ? [] : [c.name])], inside);
    for (const name of c.others) write(dir, name, `work in ${name.length}\n`);
    const before = tree(dir);
    write(dir, c.name, "weakened\n");
    const r = post(dir);
    expect(r.code, `${why}: ${r.stderr}`).toBe(2);
    const [command = "", ...rest] = commands(r.stderr);
    expect(rest, why).toEqual([]);
    expect(command, why).toBe(`${kind === "new" ? CLEAN : RESTORE}${c.operand}`);
    follow(dir, command);
    expect(tree(dir), why).toEqual(before);
    expect(post(dir), why).toEqual({ code: 0, stderr: "" });
  }
}

describe("S-077 AC1: a printed command reaches the file it lists and nothing else", () => {
  it.each<Case>([
    {
      pattern: "*.golden",
      name: "a*b.golden",
      operand: "':(glob)a[*]b.golden'",
      others: ["a/b.golden", "a1/2b.golden", "sub/a*b.golden"],
    },
    {
      pattern: "*.md",
      name: "*.md",
      operand: "':(glob)[*].md'",
      others: ["sub/b.md", "a/b.md", ".sprint/stories/S-471.txt"],
    },
    {
      pattern: "*.golden",
      name: "a?b.golden",
      operand: "':(glob)a[?]b.golden'",
      others: ["a/b.golden", "sub/a?b.golden"],
    },
    {
      pattern: "data/flat/*.json",
      name: "data/flat/[xy].json",
      operand: "':(glob)data/flat/[[]xy].json'",
      others: ["data/flat/sub/x.json", "data/flat/x.txt"],
    },
    {
      pattern: "data/flat/a[*]b.json",
      name: "data/flat/a*b.json",
      operand: "':(glob)data/flat/a[*]b.json'",
      others: ["data/flat/acb.json", "data/flat/a/b.json", "data/flat/ab.json"],
    },
    {
      pattern: "*.golden",
      name: "\\b.golden",
      operand: "':(glob)?b.golden'",
      others: ["a/bb.golden", "sub/b.golden"],
    },
    {
      pattern: "*.golden",
      name: "a\u0001b.golden",
      operand: "':(glob)a?b.golden'",
      others: ["a/b.golden", "sub/a\u0001b.golden"],
    },
    {
      pattern: "tests/*/locked/*.txt",
      name: "tests/a\nb/locked/c*.txt",
      operand: "':(glob)tests/a?b/locked/c[*].txt'",
      others: ["tests/a\nb/locked/c/d.txt", "tests/a/b/locked/cd.txt"],
    },
    {
      pattern: "*.golden",
      name: utf8("a\u0085\u202eb.golden"),
      operand: "':(glob)a?????b.golden'",
      others: ["a/234/b.golden", "a/2/4/b.golden"],
    },
    {
      pattern: "*.golden",
      name: "it's a*.golden",
      operand: "':(glob)it'\\''s a[*].golden'",
      others: ["it's a/b.golden", "it's a/c.golden"],
    },
  ])("$pattern: $operand", (c) => check(c));

  it("does so from a project below the root of its checkout", () => {
    check(
      {
        pattern: "*.golden",
        name: "a*b\u0001.golden",
        operand: "':(glob)a[*]b?.golden'",
        others: ["a/bb.golden", "a/xb1.golden"],
      },
      "apps/o[n]e",
    );
  });

  it("restores names that start with -, : or ~ and hold a control character", () => {
    for (const name of ["-n\u0001.golden", ":n\u0001.golden", "~n\u0001.golden", "~\u0001"]) {
      const dir = project([name === "~\u0001" ? "~*" : "*.golden"], [name, "sub/b.golden"]);
      write(dir, name, "weakened\n");
      write(dir, "sub/b.golden", "work\n");
      const [command = "", ...rest] = commands(post(dir).stderr);
      expect(rest).toEqual([]);
      expect(command).toContain("':(glob)");
      follow(dir, command);
      expect(read(dir, name), command).toBe("original\n");
      expect(read(dir, "sub/b.golden")).toBe("work\n");
      expect(post(dir)).toEqual({ code: 0, stderr: "" });
    }
  });

  it("restores a staged new file with such a name", () => {
    const dir = project(["*.golden"], ["a/b.golden"]);
    write(dir, "a*b.golden", "new\n");
    write(dir, "a/b.golden", "work\n");
    git(dir, ["add", "-A"]);
    const [command = ""] = commands(post(dir).stderr);
    expect(command).toBe(`${RESTORE}':(glob)a[*]b.golden'`);
    follow(dir, command);
    expect(read(dir, "a*b.golden")).toBeUndefined();
    expect(read(dir, "a/b.golden")).toBe("work\n");
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
  });

  it("prints a name with none of those characters as it is", () => {
    const dir = project(["*.golden"], ["b.golden"]);
    write(dir, "b.golden", "weakened\n");
    write(dir, "a{b} c.golden", "new\n");
    expect(commands(post(dir).stderr).sort()).toEqual([
      `${CLEAN}'a{b} c.golden'`,
      `${RESTORE}b.golden`,
    ]);
  });
});

describe("S-077 AC2: a byte that is not UTF-8 is one ? in the command", () => {
  it.each<Case>(
    [
      { name: "\xff.golden", operand: "':(glob)?.golden'" },
      { name: "a\xff\xfe\xfdb.golden", operand: "':(glob)a???b.golden'" },
      // a character cut short: two bytes, each one `?`
      { name: "\xe2\x82.golden", operand: "':(glob)??.golden'" },
      // too long a form, a surrogate and a code point past the last one
      { name: "\xc0\xaf\xed\xa0\x80\xf4\x90\x80\x80.golden", operand: "':(glob)?????????.golden'" },
      { name: `${utf8("é€😀")}\xff.golden`, operand: "':(glob)é€😀?.golden'" },
      { name: `\xf0${utf8("é")}*.golden`, operand: "':(glob)?é[*].golden'" },
      // the replacement character itself is valid: three bytes that the command cannot show
      { name: utf8("\ufffd.golden"), operand: "':(glob)???.golden'" },
    ].map((c) => ({ ...c, pattern: "*.golden", others: ["sub/b.golden", "a/b.golden"] })),
  )("$operand", (c) => check(c));

  it("removes no other new .golden file, and lists each file", () => {
    const dir = project(["*.golden"], ["sub/b.golden"]);
    for (const name of ["\xff.golden", "\xc3.golden", "longer.golden", "a/b.golden"]) {
      write(dir, name, "new\n");
    }
    write(dir, "sub/b.golden", "work\n");
    const { stderr } = post(dir);
    expect(stderr.match(/\(new\)$/gm)).toHaveLength(3);
    const [glob = "", ...rest] = commands(stderr).sort();
    expect([glob, ...rest]).toEqual([`${CLEAN}':(glob)?.golden'`, `${CLEAN}longer.golden`]);
    follow(dir, glob);
    expect(read(dir, "\xff.golden")).toBeUndefined();
    expect(read(dir, "\xc3.golden")).toBeUndefined();
    expect(read(dir, "longer.golden")).toBe("new\n");
    expect(read(dir, "a/b.golden")).toBe("new\n");
    expect(read(dir, "sub/b.golden")).toBe("work\n");
  });
});

describe("S-077 AC3: the :(glob) prefix is the only pathspec magic the hook accepts", () => {
  const PATTERNS = ["*.golden", "one/a?.txt", "one/c.txt"];
  const TRACKED = [
    "b.golden",
    "sub/b.golden",
    "one/ab.txt",
    "one/abc.txt",
    "one/c.txt",
    "one/cd.txt",
  ];

  it("allows it on restore and clean operands that name locked files", () => {
    const dir = project(PATTERNS, TRACKED);
    for (const operand of [
      "':(glob)b.golden'",
      '":(glob)b.golden"',
      "':(glob)?.golden'",
      "':(glob)a[*]b[?][[].golden'",
      "':(glob)specs/accept/S-471?a.txt' ':(glob)data/golden/S-471/one.json' b.golden",
      "':(glob)one/a?.txt'",
    ]) {
      expect(pre(dir, `${RESTORE}${operand}`), operand).toBe("allow");
      expect(pre(dir, `${CLEAN}${operand}`), operand).toBe("allow");
    }
  });

  it("denies every other magic, whatever it names", () => {
    const dir = project(PATTERNS, TRACKED);
    for (const magic of [
      ":(top)",
      ":/",
      ":(exclude)",
      ":!",
      ":^",
      ":(literal)",
      ":(icase)",
      ":(attr:text)",
      ":(glob,top)",
      ":(glob,icase)",
      ":(top,glob)",
      ":(GLOB)",
      ":()",
    ]) {
      for (const name of ["b.golden", "sub/b.golden", "specs/accept/S-471.a.txt"]) {
        for (const start of [RESTORE, CLEAN]) {
          const command = `${start}'${magic}${name}'`;
          expect(pre(dir, command), command).toBe("deny");
          const mixed = `${start}':(glob)b.golden' '${magic}${name}'`;
          expect(pre(dir, mixed), mixed).toBe("deny");
        }
      }
    }
  }, 120_000);

  it("denies a :(glob) operand with ** or one that can name an unprotected file", () => {
    const dir = project(PATTERNS, TRACKED);
    for (const operand of [
      "**/b.golden",
      "**",
      "specs/accept/**",
      "specs/**/S-471.a.txt",
      "sub/b.golden",
      "sub/?.golden",
      "*/b.golden",
      "one/a*.txt",
      "one/a*",
      "one/c*.txt",
      "src/main.ts",
      ".sprint/stories/S-471.md",
      "specs/accept/../../src/main.ts",
      "",
    ]) {
      for (const start of [RESTORE, CLEAN]) {
        const command = `${start}':(glob)${operand}'`;
        expect(pre(dir, command), command).toBe("deny");
        const mixed = `${start}b.golden ':(glob)${operand}'`;
        expect(pre(dir, mixed), mixed).toBe("deny");
      }
    }
  }, 120_000);

  it("denies the prefix on other commands and on a restore that is not from HEAD", () => {
    const dir = project(PATTERNS, TRACKED);
    for (const command of [
      "git restore -- ':(glob)b.golden'",
      "git restore --source=HEAD~1 -- ':(glob)b.golden'",
      "git add -- ':(glob)b.golden'",
      "git rm -- ':(glob)b.golden'",
      "git checkout HEAD~1 -- ':(glob)b.golden'",
      "git clean -fdx -- ':(glob)b.golden'",
    ]) {
      expect(pre(dir, command), command).toBe("deny");
    }
  });
});

describe("S-077 AC4: the note explains the ? of the commands", () => {
  it("says what a ? stands for and that the commands match within one folder", () => {
    const dir = project(["*.golden"], ["\xff.golden"]);
    write(dir, "\xff.golden", "weakened\n");
    const note = post(dir)
      .stderr.split("\n")
      .find((l) => l.includes("stands for one byte"));
    expect(note).toBeDefined();
    expect(note).toMatch(/`\?` stands for one byte \(not `\/`\)/);
    expect(note).toMatch(/cannot show/);
    expect(note).toContain("`\\`");
    expect(note).toMatch(/not UTF-8/);
    expect(note).toMatch(/commands match within one folder/);
  });
});

/** The git that the hook would find without a stand-in. */
function realGit(): string {
  for (const dir of PATH_DIRS) {
    try {
      accessSync(join(dir, "git"), constants.X_OK);
      return join(dir, "git");
    } catch {} // not there
  }
  throw new Error("no git on PATH");
}

/** A folder with a `git` that runs `lines` first, then the real one. */
function standIn(lines: string): string {
  const dir = tempDir("spl-s077-git-");
  writeFileSync(join(dir, "git"), `#!/bin/sh\n${lines}\nexec '${realGit()}' "$@"\n`);
  chmodSync(join(dir, "git"), 0o755);
  return dir;
}

/** A `git` whose `status` fails with `message` on standard error. */
const failing = (message: string) =>
  standIn(
    `for a in "$@"; do if [ "$a" = status ]; then cat >&2 <<'END'\n${message}\nEND\nexit 129; fi; done`,
  );

describe("S-077 AC5: the git 2.41 hint and the language of git's errors", () => {
  const HINT = /git 2\.41 or later is needed/;

  it("gives the hint when git's first error line starts with the unknown option", () => {
    const dir = project([]);
    const path = [failing("unknown option: --attr-source=abc\nusage: git [-v | --version]")];
    const r = post(dir, { path });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(HINT);
  });

  it("does not give it for the same words anywhere else", () => {
    const dir = project([]);
    for (const message of [
      "fatal: cannot read '/w/unknown option x attr-source/a'",
      "fatal: unknown option: --attr-source=abc",
      "unknown option: --other in attr-source",
      "fatal: bad object\nunknown option: --attr-source=abc",
    ]) {
      const r = post(dir, { path: [failing(message)] });
      expect(r.code, message).toBe(2);
      expect(r.stderr, message).toContain(message.split("\n")[0]);
      expect(r.stderr, message).not.toMatch(HINT);
    }
  });

  it("does not give it for a project folder with those words in its name", () => {
    const dir = files(join(tempDir(), "unknown option x attr-source"), []);
    writeFileSync(join(dir, ".git"), "gitdir: nowhere\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("not a git repository");
    expect(r.stderr).not.toMatch(HINT);
  });

  it("runs every git call with LC_ALL=C, whatever the user's locale", () => {
    const dir = project(["*.golden"], ["b.golden"]);
    write(dir, "b.golden", "weakened\n");
    const log = join(tempDir(), "log");
    const path = [standIn(`echo "LC_ALL=$LC_ALL" >> '${log}'`)];
    for (const env of [{ LC_ALL: "de_DE.UTF-8" }, { LANG: "fr_FR.UTF-8", LC_MESSAGES: "es_ES" }]) {
      const r = post(dir, { path, env });
      expect(commands(r.stderr)).toEqual([`${RESTORE}b.golden`]);
    }
    const calls = readFileSync(log, "utf8").trim().split("\n");
    expect(calls.length).toBeGreaterThanOrEqual(8);
    expect([...new Set(calls)]).toEqual(["LC_ALL=C"]);
  });
});

describe("S-077 AC6: git looks for the repository only below another user's folder", () => {
  /** A project at `base/below` with no `.git` of its own. */
  const plain = (base: string, below: string) => {
    mkdirSync(dirname(join(base, below)), { recursive: true });
    return files(join(base, below), []);
  };
  /** The message of a project outside any checkout, for the project at `dir`. */
  const outside = (dir: string) => {
    const bare = plain(tempDir(), "p");
    const r = post(bare);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("not a git repository");
    return { code: 2, stderr: r.stderr.replaceAll(bare, dir) };
  };
  const commitAll = (top: string) => {
    git(top, ["init", "-q"]);
    git(top, ["add", "-A"]);
    git(top, ["commit", "-q", "-m", "chore: all"]);
  };

  it("does not use a .git folder in, or above, that folder", () => {
    for (const [below, foreign] of [
      ["home/p", "home"],
      ["home/a/b/p", "home"],
      ["home/a/p", "."],
      // the user owns the checkout's root, but not a folder between it and the project
      ["mine/other/a/p", "mine/other"],
      ["ho:me/a/p", "ho:me"],
    ] as const) {
      const base = tempDir();
      const dir = plain(base, below);
      commitAll(foreign === "mine/other" ? join(base, "mine") : join(base, foreign));
      expect(post(dir), `${below}, all owned`).toEqual({ code: 0, stderr: "" });
      expect(post(dir, { foreign: [join(base, foreign)] }), below).toEqual(outside(dir));
    }
  }, 60_000);

  it("does not use a .git file in that folder", () => {
    const base = tempDir();
    const dir = plain(base, "home/p");
    commitAll(join(base, "home"));
    renameSync(join(base, "home/.git"), join(base, "store"));
    writeFileSync(join(base, "home/.git"), `gitdir: ${join(base, "store")}\n`);
    expect(post(dir)).toEqual({ code: 0, stderr: "" });
    expect(post(dir, { foreign: [join(base, "home")] })).toEqual(outside(dir));
  });

  it("checks a project in a checkout of the user's as before, below such a folder", () => {
    for (const [below, top] of [
      ["home/repo", "home/repo"],
      ["home/repo/apps/one", "home/repo"],
      ["ho:me/repo/apps/one", "ho:me/repo"],
    ] as const) {
      const base = tempDir();
      const dir = plain(base, below);
      commitAll(join(base, top));
      const foreign = [dirname(join(base, top))];
      expect(post(dir, { foreign }), below).toEqual({ code: 0, stderr: "" });
      write(dir, "specs/accept/S-471.a.txt", "weakened\n");
      const r = post(dir, { foreign });
      expect(r.code, below).toBe(2);
      expect(commands(r.stderr), below).toEqual([`${RESTORE}specs/accept/S-471.a.txt`]);
    }
  });

  it("checks a project below folders that root owns as before", () => {
    const base = tempDir();
    const dir = plain(base, "repo/apps/one");
    commitAll(join(base, "repo"));
    const roots = [join(base, "repo/apps"), join(base, "repo"), base];
    expect(post(dir, { roots })).toEqual({ code: 0, stderr: "" });
    write(dir, "specs/accept/S-471.a.txt", "weakened\n");
    expect(commands(post(dir, { roots }).stderr)).toEqual([`${RESTORE}specs/accept/S-471.a.txt`]);
  });

  it("does not take a search limit from the caller's environment", () => {
    const base = tempDir();
    const dir = plain(base, "repo/apps/one");
    commitAll(join(base, "repo"));
    const env = { GIT_CEILING_DIRECTORIES: join(base, "repo/apps") };
    expect(post(dir, { env })).toEqual({ code: 0, stderr: "" });
  });
});

describe("S-077 AC7: the docs describe the commands as they are", () => {
  /** The paragraph of `file` that speaks of quoted globs. */
  const paragraph = (file: string) =>
    readFileSync(join(ROOT, file), "utf8")
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, " "))
      .filter((p) => /quoted glob/i.test(p))
      .join("\n");

  it.each(["plugin/README.md", "docs/limitations.md"])("%s", (file) => {
    const text = paragraph(file);
    expect(text).toContain("`:(glob)`");
    expect(text).toMatch(/within one folder/);
    // the limit for a glob written by hand stays
    expect(text).toMatch(/by hand/);
    expect(text).toMatch(/across `\/`/);
    expect(text).not.toMatch(/planned fix/i);
    expect(text).not.toMatch(/printed as `\*`/);
    expect(text).not.toMatch(/own printed command (is such a glob|for a name holding)/);
  });
});
